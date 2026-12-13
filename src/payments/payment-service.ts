import type { OrderRecord } from '../shared/types.ts';
import type { CheckoutSession, StripeConfig, StripeEvent } from './stripe.ts';
import { verifyStripeSignature } from './stripe.ts';

export interface PaymentRepository {
  getOrder(orderId: string): Promise<OrderRecord | undefined>;
  saveCheckoutSession(orderId: string, sessionId: string): Promise<void>;
  /** 等付款的单改成已付款；已经是已付款（或之后的状态）就原样返回，不报错。 */
  markPaid(orderId: string, paymentIntentId: string | undefined, now: Date): Promise<OrderRecord | undefined>;
  /** 这个 Stripe 事件处理过没有（webhook 可能重复送达）。 */
  hasProcessedEvent(eventId: string): Promise<boolean>;
  recordProcessedEvent(eventId: string, now: Date): Promise<void>;
}

export interface StripeGateway {
  createCheckoutSession(params: Record<string, unknown>, idempotencyKey: string): Promise<CheckoutSession>;
  getCheckoutSession(sessionId: string): Promise<CheckoutSession>;
}

export type PayResult =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly status: 400 | 404 | 409 | 503; readonly message: string };

/** Checkout 付款页最短 30 分钟过期（Stripe 的下限）。 */
const CHECKOUT_TTL_SECONDS = 30 * 60 + 60;

/**
 * 顾客点「付款」：给这张单开一个 Stripe 付款页（Checkout），返回付款页网址。
 * 卡号在 Stripe 的页面上填，完全不经过我们的服务器。金额用服务器存的总价。
 */
export async function startCheckout(
  repo: PaymentRepository,
  stripe: StripeGateway | undefined,
  orderId: string,
  siteUrl: string,
  now = new Date(),
): Promise<PayResult> {
  if (!stripe) return { ok: false, status: 503, message: 'Payments are not set up yet' };
  if (!/^[a-f0-9-]{36}$/.test(orderId)) return { ok: false, status: 400, message: 'Invalid order id' };
  const order = await repo.getOrder(orderId);
  if (!order) return { ok: false, status: 404, message: 'Order not found' };
  if (order.status !== 'PENDING_PAYMENT' && order.status !== 'PAYMENT_FAILED') {
    return { ok: false, status: 409, message: 'This order is already paid' };
  }

  // 已经开过付款页且还能用（比如顾客点了返回又点付款）：用回同一个。
  if (order.checkoutSessionId) {
    const existing = await stripe.getCheckoutSession(order.checkoutSessionId);
    if (existing.status === 'open' && existing.url) return { ok: true, url: existing.url };
    if (existing.status === 'complete') return { ok: false, status: 409, message: 'Payment is being confirmed' };
  }

  const back = `${siteUrl}/order.html?id=${encodeURIComponent(order.orderId)}`;
  const session = await stripe.createCheckoutSession(
    {
      mode: 'payment',
      currency: 'aud',
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: 'aud',
            unit_amount: order.totalCents,
            product_data: {
              name: `Order ${order.code} · Table ${order.tableNumber}`,
              description: order.lines.map((l) => `${l.quantity} × ${l.name}`).join(', ').slice(0, 500),
            },
          },
        },
      ],
      metadata: { orderId: order.orderId },
      payment_intent_data: { metadata: { orderId: order.orderId } },
      client_reference_id: order.orderId,
      success_url: `${back}&paid=1`,
      cancel_url: back,
      expires_at: Math.floor(now.getTime() / 1000) + CHECKOUT_TTL_SECONDS,
    },
    // 同一张单同一分钟内重复点，Stripe 返回同一个付款页
    `checkout-${order.orderId}-${Math.floor(now.getTime() / 60000)}`,
  );
  if (!session.url) throw new Error('Stripe did not return a checkout URL');
  await repo.saveCheckoutSession(order.orderId, session.id);
  return { ok: true, url: session.url };
}

export type WebhookResult =
  | { readonly status: 200; readonly paidOrder?: OrderRecord; readonly note: string }
  | { readonly status: 400; readonly note: string };

/**
 * 处理 Stripe 的付款通知。订单是否已付款只以这里为准（不信前端跳回来的 ?paid=1）。
 * - 签名不对：400，什么都不做
 * - 同一个事件来第二次：直接 200（Stripe 收到 200 就不再重发）
 * - checkout.session.completed 且已付款：订单改成已付款，返回订单给调用方去发「已付款」事件
 */
export async function handleStripeWebhook(
  repo: PaymentRepository,
  config: StripeConfig,
  rawBody: string,
  signatureHeader: string | undefined,
  now = new Date(),
): Promise<WebhookResult> {
  if (!verifyStripeSignature(rawBody, signatureHeader, config.webhookSecret, Math.floor(now.getTime() / 1000))) {
    return { status: 400, note: 'bad signature' };
  }
  const event = JSON.parse(rawBody) as StripeEvent;
  if (await repo.hasProcessedEvent(event.id)) return { status: 200, note: 'duplicate' };

  let paidOrder: OrderRecord | undefined;
  if (event.type === 'checkout.session.completed') {
    const session = event.data.object as unknown as CheckoutSession & { amount_total?: number };
    const orderId = session.metadata?.['orderId'];
    if (orderId && session.payment_status === 'paid') {
      const order = await repo.getOrder(orderId);
      if (!order) return { status: 200, note: 'unknown order' };
      if (session.amount_total !== undefined && session.amount_total !== order.totalCents) {
        // 金额对不上：不标记已付款，留给人工查。
        console.error('amount mismatch', { orderId, paid: session.amount_total, expected: order.totalCents });
        await repo.recordProcessedEvent(event.id, now);
        return { status: 200, note: 'amount mismatch' };
      }
      paidOrder = await repo.markPaid(orderId, session.payment_intent ?? undefined, now);
    }
  }

  // 先处理、后记账：万一上面出错，Stripe 会重发，我们还能再处理一次。
  await repo.recordProcessedEvent(event.id, now);
  return paidOrder ? { status: 200, paidOrder, note: 'paid' } : { status: 200, note: `ignored ${event.type}` };
}
