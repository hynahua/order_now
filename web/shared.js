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

// ---------- 部署信息（config.json 部署时生成） ----------
let configPromise;
export function getConfig() {
  configPromise ??= fetch('/config.json').then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
  return configPromise;
}

/**
 * 连上 WebSocket 收推送。断了会自动重连（等 1、2、4…最多 30 秒），
 * 每次连上都调用 onOpen：页面在这里重新拉一遍数据，补上断开期间漏掉的变化。
 * 每 5 分钟发一次 ping，避免 API Gateway 空闲 10 分钟断开。
 */
export function connectRealtime(params, { onMessage, onOpen, onStatus } = {}) {
  let ws;
  let retry = 0;
  let pingTimer;
  let stopped = false;

  async function open() {
    const { wsUrl } = await getConfig();
    if (!wsUrl || stopped) return;
    const p = typeof params === 'function' ? await params() : params;
    ws = new WebSocket(`${wsUrl}?${new URLSearchParams(p)}`);
    ws.onopen = () => {
      retry = 0;
      onStatus?.('live');
      onOpen?.();
      pingTimer = setInterval(() => ws.readyState === 1 && ws.send('{"action":"ping"}'), 5 * 60 * 1000);
    };
    ws.onmessage = (e) => {
      try {
        onMessage?.(JSON.parse(e.data));
      } catch (err) {
        console.warn('bad message', err);
      }
    };
    ws.onclose = () => {
      clearInterval(pingTimer);
      if (stopped) return;
      onStatus?.('reconnecting');
      const delay = Math.min(30000, 1000 * 2 ** retry++);
      setTimeout(open, delay);
    };
  }
  open();
  // 手机锁屏再打开时，连接常常已经断了：马上重连。
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && ws && ws.readyState > 1) {
      retry = 0;
      open();
    }
  });
  return { close: () => ((stopped = true), ws?.close()) };
}

// 手机键盘弹出时，浏览器不会把「屏幕底部」往上挪，贴底的弹窗会被键盘挡住。
// visualViewport 告诉我们真正还看得见的那一块有多高，把键盘高度存进 CSS 变量 --kb，
// 弹窗用它往上抬、并把最大高度减掉这一截。
if (typeof window !== 'undefined' && window.visualViewport) {
  const vv = window.visualViewport;
  const sync = () => {
    const kb = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
    document.documentElement.style.setProperty('--kb', `${kb}px`);
  };
  vv.addEventListener('resize', sync);
  vv.addEventListener('scroll', sync);
  sync();
}
