import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { handleStripeWebhook, startCheckout } from '../../src/payments/payment-service.ts';
import type { PaymentRepository, StripeGateway } from '../../src/payments/payment-service.ts';
import { signForTest } from '../../src/payments/stripe.ts';
import type { CheckoutSession } from '../../src/payments/stripe.ts';
import type { OrderRecord, OrderStatus } from '../../src/shared/types.ts';

const ORDER_ID = '00000000-0000-4000-8000-000000000001';
const NOW = new Date('2026-12-14T01:00:00Z');
const CONFIG = { secretKey: 'sk_test_x', webhookSecret: 'whsec_x' };

function order(status: OrderStatus, over: Partial<OrderRecord> = {}): OrderRecord {
  return {
    orderId: ORDER_ID,
    code: '0001',
    restaurantId: 'demo',
    tableNumber: '2',
    lines: [{ itemId: 'lamington', name: 'Lamington', quantity: 2, options: [], unitPriceCents: 650, lineTotalCents: 1300 }],
    subtotalCents: 1300,
    surchargeCents: 0,
    totalCents: 1300,
    gstCents: 118,
    status,
    businessDate: '2026-12-14',
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    ...over,
  };
}

function setup(initial: OrderRecord) {
  let current = initial;
  const events = new Set<string>();
  const created: Record<string, unknown>[] = [];
  const sessions = new Map<string, CheckoutSession>();
  const repo: PaymentRepository = {
    getOrder: async (id) => (id === current.orderId ? current : undefined),
    saveCheckoutSession: async (_id, sid) => void (current = { ...current, checkoutSessionId: sid }),
    markPaid: async (_id, pi, now) => {
      if (current.status === 'PENDING_PAYMENT' || current.status === 'PAYMENT_FAILED') {
        current = { ...current, status: 'PAID', updatedAt: now.toISOString(), ...(pi ? { paymentIntentId: pi } : {}) };
      }
      return current;
    },
    hasProcessedEvent: async (id) => events.has(id),
    recordProcessedEvent: async (id) => void events.add(id),
  };
  const stripe: StripeGateway = {
    createCheckoutSession: async (params) => {
      created.push(params);
      const s: CheckoutSession = { id: `cs_${created.length}`, url: `https://checkout.stripe.com/c/${created.length}`, status: 'open', payment_status: 'unpaid', payment_intent: null, metadata: {} };
      sessions.set(s.id, s);
      return s;
    },
    getCheckoutSession: async (id) => sessions.get(id)!,
  };
  return { repo, stripe, created, sessions, events, get order() { return current; } };
}

describe('startCheckout', () => {
  it('按服务器存的总价开澳元付款页，跳回订单页', async () => {
    const s = setup(order('PENDING_PAYMENT'));
    const r = await startCheckout(s.repo, s.stripe, ORDER_ID, 'https://site.example', NOW);
    assert.deepEqual(r, { ok: true, url: 'https://checkout.stripe.com/c/1' });
    const p = s.created[0] as { line_items: { price_data: { unit_amount: number; currency: string } }[]; success_url: string; metadata: { orderId: string } };
    assert.equal(p.line_items[0]!.price_data.unit_amount, 1300);
    assert.equal(p.line_items[0]!.price_data.currency, 'aud');
    assert.equal(p.metadata.orderId, ORDER_ID);
    assert.equal(p.success_url, `https://site.example/order.html?id=${ORDER_ID}&paid=1`);
    assert.equal(s.order.checkoutSessionId, 'cs_1');
  });

  it('再点一次付款，用回还没过期的同一个付款页', async () => {
    const s = setup(order('PENDING_PAYMENT'));
    await startCheckout(s.repo, s.stripe, ORDER_ID, 'https://site.example', NOW);
    const again = await startCheckout(s.repo, s.stripe, ORDER_ID, 'https://site.example', NOW);
    assert.deepEqual(again, { ok: true, url: 'https://checkout.stripe.com/c/1' });
    assert.equal(s.created.length, 1);
  });

  it('付款页过期了就开一个新的', async () => {
    const s = setup(order('PENDING_PAYMENT'));
    await startCheckout(s.repo, s.stripe, ORDER_ID, 'https://site.example', NOW);
    s.sessions.get('cs_1')!.status = 'expired';
    const again = await startCheckout(s.repo, s.stripe, ORDER_ID, 'https://site.example', NOW);
    assert.deepEqual(again, { ok: true, url: 'https://checkout.stripe.com/c/2' });
  });

  it('已经付过的单不能再付', async () => {
    const s = setup(order('PAID'));
    const r = await startCheckout(s.repo, s.stripe, ORDER_ID, 'https://site.example', NOW);
    assert.equal(!r.ok && r.status, 409);
  });

  it('没配置 Stripe 时返回 503', async () => {
    const s = setup(order('PENDING_PAYMENT'));
    const r = await startCheckout(s.repo, undefined, ORDER_ID, 'https://site.example', NOW);
    assert.equal(!r.ok && r.status, 503);
  });
});

function webhookEvent(id: string, type: string, object: Record<string, unknown>) {
  const body = JSON.stringify({ id, type, data: { object } });
  return { body, sig: signForTest(body, CONFIG.webhookSecret, Math.floor(NOW.getTime() / 1000)) };
}

const paidSession = (over = {}) => ({
  id: 'cs_1',
  payment_status: 'paid',
  payment_intent: 'pi_123',
  amount_total: 1300,
  metadata: { orderId: ORDER_ID },
  ...over,
});

describe('handleStripeWebhook', () => {
  it('付款成功：订单变成已付款，返回订单好发事件', async () => {
    const s = setup(order('PENDING_PAYMENT'));
    const { body, sig } = webhookEvent('evt_1', 'checkout.session.completed', paidSession());
    const r = await handleStripeWebhook(s.repo, CONFIG, body, sig, NOW);
    assert.equal(r.status, 200);
    assert.equal(r.status === 200 && r.paidOrder?.status, 'PAID');
    assert.equal(s.order.paymentIntentId, 'pi_123');
  });

  it('同一个事件来两次：第二次什么都不做', async () => {
    const s = setup(order('PENDING_PAYMENT'));
    const { body, sig } = webhookEvent('evt_1', 'checkout.session.completed', paidSession());
    await handleStripeWebhook(s.repo, CONFIG, body, sig, NOW);
    const second = await handleStripeWebhook(s.repo, CONFIG, body, sig, NOW);
    assert.deepEqual(second, { status: 200, note: 'duplicate' });
  });

  it('签名不对：400，订单不变', async () => {
    const s = setup(order('PENDING_PAYMENT'));
    const { body } = webhookEvent('evt_1', 'checkout.session.completed', paidSession());
    const r = await handleStripeWebhook(s.repo, CONFIG, body, 't=1,v1=00', NOW);
    assert.equal(r.status, 400);
    assert.equal(s.order.status, 'PENDING_PAYMENT');
  });

  it('金额和订单对不上：不标记已付款', async () => {
    const s = setup(order('PENDING_PAYMENT'));
    const { body, sig } = webhookEvent('evt_1', 'checkout.session.completed', paidSession({ amount_total: 1 }));
    const r = await handleStripeWebhook(s.repo, CONFIG, body, sig, NOW);
    assert.equal(r.status, 200);
    assert.equal(s.order.status, 'PENDING_PAYMENT');
  });

  it('还没付成（unpaid）或者付款页过期：订单不变', async () => {
    const s = setup(order('PENDING_PAYMENT'));
    const a = webhookEvent('evt_1', 'checkout.session.completed', paidSession({ payment_status: 'unpaid' }));
    const b = webhookEvent('evt_2', 'checkout.session.expired', paidSession({ payment_status: 'unpaid' }));
    await handleStripeWebhook(s.repo, CONFIG, a.body, a.sig, NOW);
    await handleStripeWebhook(s.repo, CONFIG, b.body, b.sig, NOW);
    assert.equal(s.order.status, 'PENDING_PAYMENT');
  });

  it('后厨已经开始做了又收到付款通知：状态不回退', async () => {
    const s = setup(order('PREPARING'));
    const { body, sig } = webhookEvent('evt_9', 'checkout.session.completed', paidSession());
    await handleStripeWebhook(s.repo, CONFIG, body, sig, NOW);
    assert.equal(s.order.status, 'PREPARING');
  });
});
