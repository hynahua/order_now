// 顾客菜单页。网址形如 https://xxx.cloudfront.net/?t=<桌码令牌>
// 接口和网页在同一个网址下（CloudFront 把 /api/* 转给接口），所以直接 fetch('/api/...')。

const $ = (sel) => document.querySelector(sel);

export const formatPrice = (cents) => `$${(cents / 100).toFixed(2)}`;

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');

function getToken() {
  const fromUrl = new URLSearchParams(location.search).get('t');
  if (fromUrl) {
    sessionStorage.setItem('tableToken', fromUrl);
    return fromUrl;
  }
  return sessionStorage.getItem('tableToken');
}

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
    <div class="item${item.soldOut ? ' sold-out' : ''}" data-item-id="${escapeHtml(item.id)}">
      <div>
        <h3>${escapeHtml(item.name)}</h3>
        <p class="muted">${escapeHtml(item.description)}</p>
        <div>${badges}</div>
      </div>
      <div class="price">${formatPrice(item.priceCents)}</div>
    </div>`;
}

export function renderMenu(menu) {
  document.title = `${menu.restaurant.name} · Table ${menu.table.number}`;
  $('#restaurant-name').textContent = menu.restaurant.name;
  $('#table-label').textContent = `Table ${menu.table.number} · Prices in AUD incl. GST`;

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
}

async function main() {
  const token = getToken();
  if (!token) {
    showMessage('Welcome', 'Scan the QR code on your table to see the menu.');
    return;
  }
  try {
    const res = await fetch(`/api/menu/${encodeURIComponent(token)}`);
    if (res.status === 404 || res.status === 400) {
      showMessage('Table not found', 'This QR code is not valid. Please ask staff for help.');
      return;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    renderMenu(await res.json());
  } catch (err) {
    console.error(err);
    showMessage('Something went wrong', 'Could not load the menu. Please check your connection and try again.');
  }
}

main();
