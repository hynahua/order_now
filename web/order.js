// 订单状态页：/order.html?id=<订单ID>
// 第 2 步用「轮询」：每隔几秒问一次服务器。第 3 步加了 WebSocket 推送，
// 状态一变马上更新；轮询保留但放慢，作为推送断开时的后备。
import { $, api, connectRealtime, escapeHtml, formatPrice, optionSummary, STATUS_LABELS } from './shared.js';

const params = new URLSearchParams(location.search);
const orderId = params.get('id');
// 从 Stripe 付款页跳回来时带着 ?paid=1。这只说明顾客付完了，订单状态仍以 Stripe 通知（webhook）为准。
const justPaid = params.get('paid') === '1';
const POLL_MS = 15000;
let current = null;
const STEPS = ['PAID', 'PREPARING', 'READY'];

export function renderOrder(order) {
  $('#table-label').textContent = `Table ${order.tableNumber}`;
  const stepIndex = STEPS.indexOf(order.status);
  const steps =
    stepIndex >= 0
      ? `<ol class="status-steps">${STEPS.map(
          (s, i) => `<li class="${i <= stepIndex ? 'done' : ''}">${STATUS_LABELS[s]}</li>`,
        ).join('')}</ol>`
      : '';

  $('#app').innerHTML = `
    <div class="card center">
      <div class="muted small">Order number</div>
      <div class="order-code">${escapeHtml(order.code)}</div>
      <div id="status-text"><strong>${escapeHtml(STATUS_LABELS[order.status] ?? order.status)}</strong></div>
      ${steps}
      ${order.status === 'READY' ? '<p>Your order is ready. Enjoy!</p>' : ''}
      ${payBlock(order)}
    </div>
    <div class="card">
      ${order.lines
        .map(
          (l) => `<div class="cart-line">
            <div>
              <strong>${l.quantity} × ${escapeHtml(l.name)}</strong>
              <div class="muted small">${escapeHtml(optionSummary(l.options))}</div>
              ${l.note ? `<div class="muted small">“${escapeHtml(l.note)}”</div>` : ''}
            </div>
            <div>${formatPrice(l.lineTotalCents)}</div>
          </div>`,
        )
        .join('')}
      <div class="cart-line"><span>Subtotal</span><span>${formatPrice(order.subtotalCents)}</span></div>
      ${
        order.surchargeCents
          ? `<div class="cart-line"><span>${escapeHtml(order.surchargeLabel ?? 'Surcharge')}</span><span>${formatPrice(order.surchargeCents)}</span></div>`
          : ''
      }
      <div class="cart-line total"><strong>Total</strong><strong>${formatPrice(order.totalCents)}</strong></div>
      <p class="muted small">Includes GST of ${formatPrice(order.gstCents)}</p>
    </div>
    <p class="center"><a class="secondary wide" href="/?browse=1">Back to menu · add more</a></p>`;
}

function payBlock(order) {
  if (order.status !== 'PENDING_PAYMENT' && order.status !== 'PAYMENT_FAILED') return '';
  if (justPaid) return '<p class="muted">Confirming your payment…</p>';
  return `<p class="muted small">Your order goes to the kitchen once it is paid.</p>
    <button class="primary wide" id="pay-btn">Pay ${formatPrice(order.totalCents)}</button>
    <p class="error" id="pay-error" hidden></p>`;
}

async function pay() {
  const btn = $('#pay-btn');
  btn.disabled = true;
  btn.textContent = 'Opening payment…';
  try {
    const { url } = await api(`/api/orders/${encodeURIComponent(orderId)}/pay`, { method: 'POST', body: '{}' });
    location.href = url; // 去 Stripe 的付款页，卡号在那里填
  } catch (err) {
    $('#pay-error').textContent = err.message;
    $('#pay-error').hidden = false;
    btn.disabled = false;
    btn.textContent = 'Try again';
  }
}

let timer;
async function refresh() {
  try {
    const order = await api(`/api/orders/${encodeURIComponent(orderId)}`);
    show(order);
    if (order.status === 'READY') return; // 出餐了，不用再问
  } catch (err) {
    if (err.status === 404 || err.status === 400) {
      $('#app').innerHTML = '<p class="center error">Order not found.</p>';
      return;
    }
    console.error(err);
  }
  timer = setTimeout(refresh, justPaid && current?.status === 'PENDING_PAYMENT' ? 3000 : POLL_MS);
}

function show(order) {
  if (current && current.updatedAt > order.updatedAt) return; // 旧消息晚到，忽略
  current = order;
  renderOrder(order);
  $('#pay-btn')?.addEventListener('click', pay);
}

if (!orderId) {
  $('#app').innerHTML = '<p class="center error">Order not found.</p>';
} else {
  refresh();
  connectRealtime(
    { orderId },
    {
      onMessage: (msg) => msg.type === 'order' && msg.order.orderId === orderId && show(msg.order),
      onOpen: () => {
        clearTimeout(timer);
        refresh();
      },
    },
  );
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    clearTimeout(timer);
    refresh();
  }
});
