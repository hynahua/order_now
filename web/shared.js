// 几个页面共用的小工具。
export const $ = (sel, root = document) => root.querySelector(sel);

export const formatPrice = (cents) => `$${(cents / 100).toFixed(2)}`;

export function escapeHtml(s) {
  return String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
}

export async function api(path, init) {
  const res = await fetch(path, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body.error ?? `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return body;
}

export const STATUS_LABELS = {
  PENDING_PAYMENT: 'Waiting for payment',
  PAYMENT_FAILED: 'Payment failed',
  PAID: 'Received',
  PREPARING: 'Preparing',
  READY: 'Ready',
};

export function optionSummary(options) {
  return options.map((o) => o.choice).join(', ');
}
