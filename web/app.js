// 顾客菜单页。网址形如 https://xxx.cloudfront.net/?t=<桌码令牌>
// 接口和网页在同一个网址下（CloudFront 把 /api/* 转给接口），所以直接 fetch('/api/...')。
import { $, api, connectRealtime, escapeHtml, formatPrice, optionSummary, STATUS_LABELS } from './shared.js';

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');

let menu = null;
let token = null;
let cart = [];

// ---------- 桌码 & 购物车存储 ----------
// 都存在 localStorage（不是 sessionStorage）：顾客切去回个微信、手机把页面从后台清掉、
// 或者重新扫桌上的码打开新页面，购物车和订单都还在。购物车 3 小时没动就作废。
const CART_TTL_MS = 3 * 60 * 60 * 1000;

function getToken() {
  const fromUrl = new URLSearchParams(location.search).get('t');
  if (fromUrl) {
    localStorage.setItem('tableToken', fromUrl);
    return fromUrl;
  }
  return localStorage.getItem('tableToken');
}
const cartKey = () => `cart:${token}`;
const saveCart = () =>
  cart.length
    ? localStorage.setItem(cartKey(), JSON.stringify({ savedAt: Date.now(), lines: cart }))
    : localStorage.removeItem(cartKey());
function loadCart() {
  try {
    const saved = JSON.parse(localStorage.getItem(cartKey()) ?? 'null');
    cart = saved && Date.now() - saved.savedAt < CART_TTL_MS ? saved.lines : [];
  } catch {
    cart = [];
  }
}

// 同一次结算用同一个幂等键：手滑点两次「下单」，服务器也只建一张单。
function idempotencyKey() {
  let key = localStorage.getItem(`idem:${token}`);
  if (!key) {
    key = crypto.randomUUID();
    localStorage.setItem(`idem:${token}`, key);
  }
  return key;
}
const resetIdempotencyKey = () => localStorage.removeItem(`idem:${token}`);

const findItem = (id) => menu.categories.flatMap((c) => c.items).find((i) => i.id === id);

function unitPrice(item, options) {
  return item.priceCents + options.reduce((s, o) => s + o.priceDeltaCents, 0);
}

// ---------- 页面 ----------
function showMessage(title, text) {
  $('#restaurant-name').textContent = title;
  $('#category-nav').hidden = true;
  $('#app').innerHTML = `<p class="center muted">${escapeHtml(text)}</p>`;
}

function renderItem(item) {
  const badges = [
    ...(item.soldOut ? ['<span class="badge sold">Sold out</span>'] : []),
    ...item.allergens.map((a) => `<span class="badge">${escapeHtml(a)}</span>`),
  ].join('');
  return `
    <button class="item${item.soldOut ? ' sold-out' : ''}" data-item-id="${escapeHtml(item.id)}" ${item.soldOut ? 'disabled' : ''}>
      <div>
        <h3>${escapeHtml(item.name)}</h3>
        <p class="muted">${escapeHtml(item.description)}</p>
        <div>${badges}</div>
      </div>
      <div class="item-side">
        ${item.imageUrl ? `<img class="thumb" src="${escapeHtml(item.imageUrl)}" alt="" loading="lazy" width="72" height="72">` : ''}
        <div class="price">${formatPrice(item.priceCents)}</div>
      </div>
    </button>`;
}

export function renderMenu() {
  document.title = `${menu.restaurant.name} · Table ${menu.table.number}`;
  $('#restaurant-name').textContent = menu.restaurant.name;
  $('#table-label').textContent = `Table ${menu.table.number} · Prices in AUD incl. GST`;
  $('#category-nav').hidden = false;
  $('#category-nav').innerHTML = menu.categories
    .map((c) => `<a href="#cat-${slug(c.name)}">${escapeHtml(c.name)}</a>`)
    .join('');

  $('#app').innerHTML =
    menu.categories
      .map(
        (c) => `
      <section class="category" id="cat-${slug(c.name)}">
        <h2>${escapeHtml(c.name)}</h2>
        ${c.items.map(renderItem).join('')}
      </section>`,
      )
      .join('') + '<p class="footer-note muted center">Allergen info is a guide only. Please ask staff if unsure.</p>';

  for (const btn of document.querySelectorAll('.item[data-item-id]')) {
    btn.addEventListener('click', () => openItem(btn.dataset.itemId));
  }
  renderCartBar();
}

// ---------- 菜品弹窗：选项、数量、备注 ----------
function openItem(itemId) {
  const item = findItem(itemId);
  if (!item || item.soldOut) return;
  const dialog = $('#item-dialog');
  let quantity = 1;

  const groupsHtml = item.options
    .map((g, gi) => {
      const type = g.multiple ? 'checkbox' : 'radio';
      const hint = g.required ? 'Required' : g.multiple ? 'Optional · choose any' : 'Optional';
      return `<fieldset>
        <legend>${escapeHtml(g.name)} <span class="muted">${hint}</span></legend>
        ${g.choices
          .map(
            (c, ci) => `<label class="choice">
              <input type="${type}" name="g${gi}" value="${ci}" ${g.required && ci === 0 ? 'checked' : ''}>
              <span>${escapeHtml(c.name)}</span>
              <span class="muted">${c.priceDeltaCents ? '+' + formatPrice(c.priceDeltaCents) : ''}</span>
            </label>`,
          )
          .join('')}
      </fieldset>`;
    })
    .join('');

  dialog.innerHTML = `
    <form method="dialog" class="sheet">
      ${item.imageUrl ? `<img class="hero" src="${escapeHtml(item.imageUrl)}" alt="">` : ''}
      <h2>${escapeHtml(item.name)}</h2>
      <p class="muted">${escapeHtml(item.description)}</p>
      ${groupsHtml}
      <label class="note">Note for the kitchen
        <input name="note" maxlength="140" placeholder="e.g. no coriander">
      </label>
      <div class="qty">
        <button type="button" data-qty="-1" aria-label="Fewer">−</button>
        <span id="qty">1</span>
        <button type="button" data-qty="1" aria-label="More">+</button>
      </div>
      <div class="sheet-actions">
        <button type="button" class="secondary" value="cancel">Cancel</button>
        <button type="submit" class="primary" id="add-btn"></button>
      </div>
    </form>`;

  const form = $('form', dialog);
  const selected = () => {
    const picks = [];
    item.options.forEach((g, gi) => {
      for (const input of form.querySelectorAll(`input[name="g${gi}"]:checked`)) {
        const c = g.choices[Number(input.value)];
        picks.push({ group: g.name, choice: c.name, priceDeltaCents: c.priceDeltaCents });
      }
    });
    return picks;
  };
  const refresh = () => {
    $('#qty', dialog).textContent = quantity;
    $('#add-btn', dialog).textContent = `Add ${quantity} · ${formatPrice(unitPrice(item, selected()) * quantity)}`;
  };
  form.addEventListener('change', refresh);
  for (const b of form.querySelectorAll('[data-qty]')) {
    b.addEventListener('click', () => {
      quantity = Math.min(20, Math.max(1, quantity + Number(b.dataset.qty)));
      refresh();
    });
  }
  $('.secondary', form).addEventListener('click', () => dialog.close());
  form.addEventListener('submit', () => {
    const note = form.note.value.trim();
    cart.push({ itemId: item.id, quantity, options: selected(), ...(note ? { note } : {}) });
    saveCart();
    renderCartBar();
  });
  refresh();
  dialog.showModal();
}

// ---------- 购物车 ----------
function cartTotals() {
  let count = 0;
  let cents = 0;
  for (const line of cart) {
    const item = findItem(line.itemId);
    if (!item) continue;
    count += line.quantity;
    cents += unitPrice(item, line.options) * line.quantity;
  }
  return { count, cents };
}

function renderCartBar() {
  const bar = $('#cart-bar');
  const { count, cents } = cartTotals();
  bar.hidden = count === 0;
  bar.innerHTML = `<button class="primary wide">View cart · ${count} item${count === 1 ? '' : 's'} · ${formatPrice(cents)}</button>`;
  $('button', bar).onclick = openCart;
}

function openCart() {
  const dialog = $('#cart-dialog');
  const render = () => {
    const { cents } = cartTotals();
    dialog.innerHTML = `
      <div class="sheet">
        <h2>Your order · Table ${escapeHtml(menu.table.number)}</h2>
        ${cart
          .map((line, i) => {
            const item = findItem(line.itemId);
            if (!item) return '';
            return `<div class="cart-line">
              <div>
                <strong>${line.quantity} × ${escapeHtml(item.name)}</strong>
                <div class="muted small">${escapeHtml(optionSummary(line.options))}</div>
                ${line.note ? `<div class="muted small">“${escapeHtml(line.note)}”</div>` : ''}
              </div>
              <div class="right">
                <div>${formatPrice(unitPrice(item, line.options) * line.quantity)}</div>
                <button class="link" data-remove="${i}">Remove</button>
              </div>
            </div>`;
          })
          .join('')}
        <div class="cart-line total"><strong>Subtotal</strong><strong>${formatPrice(cents)}</strong></div>
        <p class="muted small">Any surcharge and payment are on the next screen. Prices include GST.</p>
        <p class="error" id="cart-error" hidden></p>
        <div class="sheet-actions">
          <button class="secondary" id="close-cart">Keep browsing</button>
          <button class="primary" id="place-order" ${cart.length ? '' : 'disabled'}>Place order</button>
        </div>
      </div>`;
    for (const b of dialog.querySelectorAll('[data-remove]')) {
      b.onclick = () => {
        cart.splice(Number(b.dataset.remove), 1);
        saveCart();
        resetIdempotencyKey(); // 购物车变了，算一次新的结算
        renderCartBar();
        if (cart.length) render();
        else dialog.close();
      };
    }
    $('#close-cart', dialog).onclick = () => dialog.close();
    $('#place-order', dialog).onclick = placeOrder;
  };
  render();
  dialog.showModal();
}

async function placeOrder() {
  const btn = $('#place-order');
  const errorEl = $('#cart-error');
  btn.disabled = true;
  btn.textContent = 'Placing order…';
  errorEl.hidden = true;
  try {
    const order = await api('/api/orders', {
      method: 'POST',
      body: JSON.stringify({
        tableToken: token,
        idempotencyKey: idempotencyKey(),
        items: cart.map(({ itemId, quantity, options, note }) => ({
          itemId,
          quantity,
          options: options.map(({ group, choice }) => ({ group, choice })),
          ...(note ? { note } : {}),
        })),
      }),
    });
    cart = [];
    saveCart();
    resetIdempotencyKey();
    rememberOrder(order.orderId);
    location.href = `/order.html?id=${encodeURIComponent(order.orderId)}`;
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.hidden = false;
    btn.disabled = false;
    btn.textContent = 'Place order';
    if (err.status === 409) resetIdempotencyKey(); // 菜单变了（比如卖完），改完购物车再下是新的一单
  }
}

function rememberOrder(orderId) {
  const list = JSON.parse(localStorage.getItem('myOrders') ?? '[]');
  localStorage.setItem('myOrders', JSON.stringify([orderId, ...list.filter((x) => x !== orderId)].slice(0, 10)));
}

// ---------- 「你的订单」入口 ----------
// 顾客下单后可能退回菜单、或者重新扫码，这时要能一键回到自己那张单。
// 本机 localStorage 记着最近下过的订单号；这里只显示 12 小时内、同一家店的单。
const RECENT_MS = 12 * 60 * 60 * 1000;

export function recentOrders(orders, restaurantId, now = Date.now()) {
  return orders.filter(
    (o) => o && o.restaurantId === restaurantId && now - Date.parse(o.createdAt) < RECENT_MS,
  );
}

/** 还在进行中的单（没出餐）。扫码进来时如果这桌有这样的单，先给顾客看订单。 */
// 只看 3 小时内的单：中午没付的单，晚上再来扫码不该还跳过去。
const ACTIVE_MS = 3 * 60 * 60 * 1000;
export function activeOrderForTable(orders, restaurantId, tableNumber, now = Date.now()) {
  return recentOrders(orders, restaurantId, now).find(
    (o) => o.tableNumber === tableNumber && o.status !== 'READY' && now - Date.parse(o.createdAt) < ACTIVE_MS,
  );
}

async function fetchMyOrders() {
  const ids = JSON.parse(localStorage.getItem('myOrders') ?? '[]').slice(0, 5);
  return Promise.all(ids.map((id) => api(`/api/orders/${encodeURIComponent(id)}`).catch(() => null)));
}

async function renderMyOrders(orders) {
  const box = $('#my-orders');
  if (!box || !menu) return;
  const list = recentOrders(orders ?? (await fetchMyOrders()), menu.restaurant.id);
  box.hidden = list.length === 0;
  box.innerHTML = `<h2>Your orders</h2>${list
    .map(
      (o) => `<a class="my-order" href="/order.html?id=${encodeURIComponent(o.orderId)}">
        <span>Order <strong>${escapeHtml(o.code)}</strong> · ${formatPrice(o.totalCents)}${
          o.tableNumber === menu.table.number ? '' : ` · Table ${escapeHtml(o.tableNumber)}`
        }</span>
        <span class="pill status-${escapeHtml(o.status.toLowerCase())}">${escapeHtml(STATUS_LABELS[o.status] ?? o.status)}</span>
      </a>`,
    )
    .join('')}`;
}

// ---------- 启动 ----------
async function loadMenu() {
  // 菜单和「我的订单」一起拉，省一次等待。
  const [m, orders] = await Promise.all([api(`/api/menu/${encodeURIComponent(token)}`), fetchMyOrders()]);
  menu = m;
  // 扫码 / 回到页面时：这桌有进行中的单 → 直接去订单页。
  // 订单页的「Back to menu」会带 ?browse=1 回来，那时就留在菜单继续加点。
  const browsing = new URLSearchParams(location.search).has('browse');
  const active = browsing ? undefined : activeOrderForTable(orders, menu.restaurant.id, menu.table.number);
  if (active) {
    location.replace(`/order.html?id=${encodeURIComponent(active.orderId)}`);
    return false;
  }
  // 购物车里如果有已经卖完或下架的菜，拿掉
  cart = cart.filter((l) => {
    const item = findItem(l.itemId);
    return item && !item.soldOut;
  });
  saveCart();
  renderMenu();
  renderMyOrders(orders).catch(console.error);
  return true;
}

async function main() {
  token = getToken();
  if (!token) {
    showMessage('Welcome', 'Scan the QR code on your table to see the menu.');
    return;
  }
  loadCart();
  try {
    if (!(await loadMenu())) return;
    // 第 3 步：后厨标记卖完时，菜单上马上变灰（不用刷新）。
    let first = true;
    connectRealtime(
      { t: token },
      {
        onOpen: () => (first ? (first = false) : loadMenu().catch(console.error)),
        onMessage: (msg) => {
          if (msg.type !== 'menu') return;
          const item = findItem(msg.itemId);
          if (!item) return;
          item.soldOut = msg.soldOut;
          if (msg.soldOut) {
            cart = cart.filter((l) => l.itemId !== msg.itemId);
            saveCart();
          }
          renderMenu();
        },
      },
    );
  } catch (err) {
    console.error(err);
    if (err.status === 404 || err.status === 400) {
      showMessage('Table not found', 'This QR code is not valid. Please ask staff for help.');
    } else {
      showMessage('Something went wrong', 'Could not load the menu. Please check your connection and try again.');
    }
  }
}

main();
// 手机切回这个页面时（比如去看了一眼微信），刷新一下订单状态。
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') renderMyOrders().catch(console.error);
});
