import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * 和 Stripe 打交道的最小工具集：不装 Stripe 的 SDK，直接用 fetch 调它的 HTTP 接口。
 * Stripe 接口收的是表单格式（a=1&b[c]=2），返回 JSON。
 */

export interface StripeConfig {
  readonly secretKey: string;
  readonly webhookSecret: string;
}

/** 把嵌套对象变成 Stripe 要的表单格式：{a:{b:1}, c:[x]} → a[b]=1&c[0]=x */
export function toForm(obj: Record<string, unknown>, prefix = ''): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) {
      v.forEach((item, i) => {
        if (item && typeof item === 'object') out.push(...toForm(item as Record<string, unknown>, `${key}[${i}]`));
        else out.push(`${encodeURIComponent(`${key}[${i}]`)}=${encodeURIComponent(String(item))}`);
      });
    } else if (typeof v === 'object') {
      out.push(...toForm(v as Record<string, unknown>, key));
    } else {
      out.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
    }
  }
  return out;
}

export class StripeError extends Error {
  override readonly name = 'StripeError';
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function stripeRequest<T>(
  secretKey: string,
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  params?: Record<string, unknown>,
  idempotencyKey?: string,
): Promise<T> {
  const body = params ? toForm(params).join('&') : undefined;
  const url = `https://api.stripe.com${path}${method === 'GET' && body ? `?${body}` : ''}`;
  const res = await fetch(url, {
    method,
    headers: {
      authorization: `Bearer ${secretKey}`,
      ...(method === 'POST' ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
      ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
    },
    ...(method === 'POST' && body ? { body } : {}),
  });
  const data = (await res.json()) as T & { error?: { message?: string } };
  if (!res.ok) throw new StripeError(data.error?.message ?? `Stripe HTTP ${res.status}`, res.status);
  return data;
}

export interface CheckoutSession {
  id: string;
  url: string | null;
  status: 'open' | 'complete' | 'expired';
  payment_status: 'paid' | 'unpaid' | 'no_payment_required';
  payment_intent: string | null;
  metadata: Record<string, string>;
}

export interface StripeEvent {
  id: string;
  type: string;
  data: { object: Record<string, unknown> };
}

/** 签名允许的最大时间差：超过 5 分钟的通知当作重放攻击，不收。 */
const TOLERANCE_SECONDS = 300;

/**
 * 验证 webhook 确实来自 Stripe：Stripe 用只有你我知道的 whsec_ 密钥，
 * 对「时间戳.原始请求体」算 HMAC-SHA256，放在 Stripe-Signature 头里。
 * 我们用同样的方法算一遍，对得上才信。
 */
export function verifyStripeSignature(
  rawBody: string,
  header: string | undefined,
  webhookSecret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if (!header) return false;
  const parts = header.split(',').map((p) => p.split('=') as [string, string]);
  const t = Number(parts.find(([k]) => k === 't')?.[1]);
  const signatures = parts.filter(([k]) => k === 'v1').map(([, v]) => v);
  if (!Number.isFinite(t) || signatures.length === 0) return false;
  if (Math.abs(nowSeconds - t) > TOLERANCE_SECONDS) return false;

  const expected = createHmac('sha256', webhookSecret).update(`${t}.${rawBody}`).digest();
  return signatures.some((sig) => {
    const given = Buffer.from(sig, 'hex');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

/** 测试用：按 Stripe 的规则给一个请求体签名。 */
export function signForTest(rawBody: string, webhookSecret: string, t: number): string {
  const sig = createHmac('sha256', webhookSecret).update(`${t}.${rawBody}`).digest('hex');
  return `t=${t},v1=${sig}`;
}
