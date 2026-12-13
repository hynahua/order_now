// 后厨页面：/kitchen.html
// 登录用 Cognito（直接调 Cognito 的接口，不需要额外的库）；新单和状态变化通过 WebSocket 推过来。
import { $, escapeHtml, formatPrice, getConfig, connectRealtime, STATUS_LABELS } from './shared.js';

const NEXT = { PAID: ['PREPARING', 'Start'], PREPARING: ['READY', 'Ready'] };
const COLUMNS = [
  ['PAID', 'New'],
  ['PREPARING', 'Preparing'],
  ['READY', 'Ready'],
];
const READY_SHOWN = 8;

let orders = new Map();
let menuItems = [];
let menuCategories = [];
let optionGroups = []; // 选项库：Size、Milk…（后台从现有菜品里汇总）
let tab = 'orders';
let realtime;
const freshIds = new Set();

// ---------- 登录（Cognito） ----------
async function cognito(target, body) {
  const { region } = await getConfig();
  const res = await fetch(`https://cognito-idp.${region}.amazonaws.com/`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-amz-json-1.1',
      'x-amz-target': `AWSCognitoIdentityProviderService.${target}`,
    },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message ?? 'Login failed');
  return data;
}

function saveSession(result, refreshToken) {
  const s = {
    idToken: result.IdToken,
    refreshToken: result.RefreshToken ?? refreshToken,
    expiresAt: Date.now() + (result.ExpiresIn - 60) * 1000,
  };
  localStorage.setItem('kitchenSession', JSON.stringify(s));
  return s;
}

async function login(email, password) {
  const { userPoolClientId } = await getConfig();
  const data = await cognito('InitiateAuth', {
    AuthFlow: 'USER_PASSWORD_AUTH',
    ClientId: userPoolClientId,
    AuthParameters: { USERNAME: email, PASSWORD: password },
  });
  if (!data.AuthenticationResult) throw new Error('This account needs a new password. Run npm run kitchen:add-user again.');
  saveSession(data.AuthenticationResult);
}

/** 拿一个有效的登录令牌；快过期时用 refresh token 换新的。 */
async function idToken() {
  const s = JSON.parse(localStorage.getItem('kitchenSession') ?? 'null');
  if (!s) return null;
  if (Date.now() < s.expiresAt) return s.idToken;
  try {
    const { userPoolClientId } = await getConfig();
    const data = await cognito('InitiateAuth', {
      AuthFlow: 'REFRESH_TOKEN_AUTH',
      ClientId: userPoolClientId,
      AuthParameters: { REFRESH_TOKEN: s.refreshToken },
    });
    return saveSession(data.AuthenticationResult, s.refreshToken).idToken;
  } catch {
    localStorage.removeItem('kitchenSession');
    return null;
  }
}

async function kitchenApi(path, init = {}) {
  const token = await idToken();
  if (!token) {
    showLogin();
    throw new Error('Not logged in');
  }
  const res = await fetch(path, {
    ...init,
    headers: { 'content-type': 'application/json', 'x-auth-token': token },
  });
  const body = await res.json().catch(() => ({}));
  if (res.status === 401) {
    localStorage.removeItem('kitchenSession');
    showLogin();
  }
  if (!res.ok) throw new Error(body.error ?? body.message ?? `HTTP ${res.status}`);
  return body;
}

// ---------- 提示音 ----------
let audio;
function enableSound() {
  audio ??= new AudioContext();
  audio.resume();
  $('#sound-banner').hidden = true;
}
function beep() {
  if (!audio || audio.state !== 'running') return;
  for (const [i, freq] of [880, 1320].entries()) {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.2, audio.currentTime + i * 0.18);
    gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + i * 0.18 + 0.16);
    osc.connect(gain).connect(audio.destination);
    osc.start(audio.currentTime + i * 0.18);
    osc.stop(audio.currentTime + i * 0.18 + 0.17);
  }
}

// ---------- 页面 ----------
function showLogin() {
  realtime?.close();
  $('#tabs').hidden = $('#logout').hidden = $('#live').hidden = true;
  $('#app').innerHTML = `
    <form class="login">
      <h2>Staff login</h2>
      <input name="email" type="email" placeholder="Email" autocomplete="username" required>
      <input name="password" type="password" placeholder="Password" autocomplete="current-password" required>
      <button class="primary">Log in</button>
      <p class="error" id="login-error" hidden></p>
    </form>`;
  $('.login').onsubmit = async (e) => {
    e.preventDefault();
    enableSound(); // 点登录这一下就是「用户手势」，浏览器允许之后播放声音
    const f = e.target;
    try {
      await login(f.email.value.trim(), f.password.value);
      start();
    } catch (err) {
      $('#login-error').textContent = err.message;
      $('#login-error').hidden = false;
    }
  };
}

const timeAgo = (iso) => {
  const mins = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return mins < 1 ? 'just now' : `${mins} min ago`;
};

function ticket(o) {
  const next = NEXT[o.status];
  return `<div class="ticket ${o.status}${freshIds.has(o.orderId) ? ' fresh' : ''}">
    <div class="ticket-head"><strong>Table ${escapeHtml(o.tableNumber)}</strong><span class="muted">#${escapeHtml(o.code)} · ${timeAgo(o.createdAt)}</span></div>
    <ul>${o.lines
      .map(
        (l) => `<li><strong>${l.quantity} × ${escapeHtml(l.name)}</strong>
          ${l.options.length ? `<div class="muted small">${escapeHtml(l.options.map((x) => x.choice).join(', '))}</div>` : ''}
          ${l.note ? `<div class="note small">“${escapeHtml(l.note)}”</div>` : ''}</li>`,
      )
      .join('')}</ul>
    <div class="muted small">${formatPrice(o.totalCents)} · ${escapeHtml(STATUS_LABELS[o.status])}</div>
    ${next ? `<button class="primary" data-advance="${o.orderId}" data-to="${next[0]}">${next[1]}</button>` : ''}
  </div>`;
}

function renderOrders() {
  const all = [...orders.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  $('#app').innerHTML = `<div class="board">${COLUMNS.map(([status, title]) => {
    let list = all.filter((o) => o.status === status);
    if (status === 'READY') list = list.reverse().slice(0, READY_SHOWN);
    return `<section class="column"><h2>${title} <span class="muted">${list.length}</span></h2>${list.map(ticket).join('') || '<p class="muted small">Nothing here</p>'}</section>`;
  }).join('')}</div>`;
  for (const b of document.querySelectorAll('[data-advance]')) {
    b.onclick = async () => {
      b.disabled = true;
      try {
        const updated = await kitchenApi(`/api/kitchen/orders/${b.dataset.advance}/status`, {
          method: 'POST',
          body: JSON.stringify({ status: b.dataset.to }),
        });
        upsertOrder(updated, false);
      } catch (err) {
        alertInline(err.message);
        await loadOrders();
      }
    };
  }
}

function renderMenuAdmin() {
  $('#app').innerHTML = `<div class="menu-admin">
    <div class="admin-head">
      <p class="muted small">Tap Available / Sold out to switch. Customers see it straight away. Edit to change the name, price or photo.</p>
      <div class="admin-buttons">
        <button class="secondary" id="import-menu">Import from photo</button>
        <button class="primary" id="add-item">+ Add item</button>
      </div>
    </div>
    ${menuItems
      .map(
        (i) => `<div class="menu-row">
          ${i.imageUrl ? `<img class="thumb" src="${escapeHtml(i.imageUrl)}" alt="" width="48" height="48">` : '<div class="thumb empty"></div>'}
          <div class="grow"><strong>${escapeHtml(i.name)}</strong><div class="muted small">${escapeHtml(i.category)} · ${formatPrice(i.priceCents)}</div></div>
          <button class="link" data-edit="${escapeHtml(i.itemId)}">Edit</button>
          <button class="toggle${i.soldOut ? ' on' : ''}" data-item="${escapeHtml(i.itemId)}">${i.soldOut ? 'Sold out' : 'Available'}</button>
        </div>`,
      )
      .join('')}
  </div>`;
  $('#add-item').onclick = () => openItemEditor();
  $('#import-menu').onclick = () => openMenuImport();
  for (const b of document.querySelectorAll('[data-edit]')) {
    b.onclick = () => openItemEditor(menuItems.find((i) => i.itemId === b.dataset.edit));
  }
  for (const b of document.querySelectorAll('[data-item]')) {
    b.onclick = async () => {
      const item = menuItems.find((i) => i.itemId === b.dataset.item);
      // 先算好目标值。实时推送往往比接口返回还快，推送已经把 soldOut 改好了，
      // 这里如果再「取反」一次，就会刚变红又变回去。
      const target = !item.soldOut;
      b.disabled = true;
      let error;
      try {
        await kitchenApi(`/api/kitchen/menu/${encodeURIComponent(item.itemId)}/sold-out`, {
          method: 'POST',
          body: JSON.stringify({ soldOut: target }),
        });
        item.soldOut = target;
      } catch (err) {
        error = err;
      }
      render();
      if (error) alertInline(error.message); // 放在 render 之后，不然提示会被马上冲掉
    };
  }
}

// ---------- 第 5 步：加菜、改菜、删菜、传照片 ----------
/** item 为空表示新建。 */
function openItemEditor(item) {
  const dialog = $('#edit-dialog');
  const isNew = !item;
  dialog.innerHTML = `
    <form class="sheet editor" method="dialog">
      <h2>${isNew ? 'Add item' : 'Edit item'}</h2>
      ${
        isNew
          ? `<label>Category<select name="category">${menuCategories.map((c) => `<option>${escapeHtml(c)}</option>`).join('')}</select></label>`
          : `<p class="muted small">${escapeHtml(item.category)}</p>`
      }
      <label>Name<input name="name" required maxlength="60" value="${escapeHtml(item?.name ?? '')}"></label>
      <label>Description<textarea name="description" maxlength="300" rows="3">${escapeHtml(item?.description ?? '')}</textarea></label>
      <label>Price (AUD, incl. GST)<input name="price" required inputmode="decimal" placeholder="5.20" value="${item ? (item.priceCents / 100).toFixed(2) : ''}"></label>
      ${
        optionGroups.length
          ? `<fieldset class="option-picks"><legend>Options customers can choose</legend>
              ${optionGroups
                .map((g) => {
                  const on = item?.options?.some((o) => o.name === g.name);
                  return `<label class="check"><input type="checkbox" name="optionGroups" value="${escapeHtml(g.name)}" ${on ? 'checked' : ''}>
                    <span><strong>${escapeHtml(g.name)}</strong>${g.required ? ' <span class="muted small">(must pick)</span>' : ''}
                    <span class="muted small">${escapeHtml(describeChoices(g))}</span></span></label>`;
                })
                .join('')}
            </fieldset>`
          : ''
      }
      ${
        isNew
          ? '<p class="muted small">You can add a photo after saving.</p>'
          : `<label>Photo
              ${item.imageUrl ? `<img class="preview" src="${escapeHtml(item.imageUrl)}" alt="">` : ''}
              <input type="file" name="photo" accept="image/*">
            </label>`
      }
      <p class="error" id="editor-error" hidden></p>
      <div class="editor-actions">
        ${isNew ? '' : '<button type="button" class="link danger" id="delete-item">Delete</button>'}
        <button type="button" class="secondary" id="cancel-edit">Cancel</button>
        <button type="submit" class="primary" id="save-item">Save</button>
      </div>
    </form>`;
  const form = dialog.querySelector('form');
  const showError = (msg) => {
    $('#editor-error').textContent = msg;
    $('#editor-error').hidden = false;
  };
  $('#cancel-edit').onclick = () => dialog.close();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const data = new FormData(form);
    const priceCents = Math.round(Number(String(data.get('price')).replace('$', '')) * 100);
    if (!Number.isFinite(priceCents)) return showError('Price must be a number, e.g. 5.20');
    const body = {
      name: data.get('name'),
      description: data.get('description'),
      priceCents,
      optionGroups: data.getAll('optionGroups'),
    };
    $('#save-item').disabled = true;
    try {
      let saved;
      if (isNew) {
        saved = await kitchenApi('/api/kitchen/menu', { method: 'POST', body: JSON.stringify({ ...body, category: data.get('category') }) });
      } else {
        saved = await kitchenApi(`/api/kitchen/menu/${encodeURIComponent(item.itemId)}`, { method: 'PUT', body: JSON.stringify(body) });
      }
      const photo = data.get('photo');
      if (photo && photo.size > 0) {
        $('#save-item').textContent = 'Uploading photo…';
        await uploadPhoto(saved.itemId, photo);
      }
      dialog.close();
      await loadMenu();
      if (photo && photo.size > 0) waitForPhoto(saved.itemId, item?.imageUrl);
    } catch (err) {
      showError(err.message);
      $('#save-item').disabled = false;
      $('#save-item').textContent = 'Save';
    }
  };
  $('#delete-item')?.addEventListener('click', async () => {
    if (!dialog.querySelector('#delete-item').dataset.confirm) {
      // 不用浏览器自带的确认框，点第二次才真的删。
      $('#delete-item').dataset.confirm = '1';
      $('#delete-item').textContent = 'Tap again to delete';
      return;
    }
    try {
      await kitchenApi(`/api/kitchen/menu/${encodeURIComponent(item.itemId)}`, { method: 'DELETE' });
      dialog.close();
      await loadMenu();
    } catch (err) {
      showError(err.message);
    }
  });
  dialog.showModal();
}

// ---------- 第 7 步：拍菜单照片，Claude 读成草稿 ----------
function openMenuImport() {
  const dialog = $('#edit-dialog');
  dialog.innerHTML = `
    <form class="sheet editor" method="dialog">
      <h2>Import menu from a photo</h2>
      <p class="muted small">Take or choose a clear photo of a paper menu. Claude reads it and suggests items. Nothing is added until you check them and tap Add.</p>
      <label>Menu photo<input type="file" name="menuPhoto" accept="image/*" required></label>
      <p class="error" id="import-error" hidden></p>
      <div class="editor-actions">
        <button type="button" class="secondary" id="cancel-import">Cancel</button>
        <button type="submit" class="primary" id="read-menu">Read menu</button>
      </div>
    </form>`;
  const form = dialog.querySelector('form');
  $('#cancel-import').onclick = () => dialog.close();
  const showError = (msg) => {
    $('#import-error').textContent = msg;
    $('#import-error').hidden = false;
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const file = new FormData(form).get('menuPhoto');
    if (!file || file.size === 0) return showError('Choose a photo first');
    const button = $('#read-menu');
    button.disabled = true;
    $('#import-error').hidden = true;
    try {
      button.textContent = 'Uploading…';
      // 菜单字小，留大一点（最长边 2000 像素）方便 Claude 看清。
      const jpeg = await toJpeg(file, 2000);
      const { importId, uploadUrl } = await kitchenApi('/api/kitchen/menu-import', { method: 'POST', body: '{}' });
      const res = await fetch(uploadUrl, { method: 'PUT', headers: { 'content-type': 'image/jpeg' }, body: jpeg });
      if (!res.ok) throw new Error(`Photo upload failed (${res.status})`);
      button.textContent = 'Claude is reading… (up to a minute)';
      const draft = await waitForDraft(importId);
      if (draft.status === 'FAILED') throw new Error(draft.message);
      if (draft.items.length === 0) throw new Error('No menu items found in this photo. Try a clearer photo.');
      showDraft(draft);
    } catch (err) {
      showError(err.message);
      button.disabled = false;
      button.textContent = 'Read menu';
    }
  };
  dialog.showModal();
}

/** Claude 在后台读，每 3 秒问一次，最多等 2 分钟。 */
async function waitForDraft(importId) {
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    const draft = await kitchenApi(`/api/kitchen/menu-import/${encodeURIComponent(importId)}`);
    if (draft.status !== 'PENDING') return draft;
  }
  throw new Error('Reading the menu took too long. Try again.');
}

/** 草稿：每一行都能改，取消勾选就不加。 */
function showDraft(draft) {
  const dialog = $('#edit-dialog');
  const existing = new Set(menuItems.map((i) => i.name.trim().toLowerCase()));
  dialog.innerHTML = `
    <form class="sheet editor draft" method="dialog">
      <h2>Check the items</h2>
      <p class="muted small">Claude found ${draft.items.length} item${draft.items.length === 1 ? '' : 's'}${
        draft.skipped ? ` (skipped ${draft.skipped} it couldn't read a price for)` : ''
      }. Fix anything that's wrong, untick what you don't want, then tap Add.</p>
      ${draft.items
        .map((it, n) => {
          const dup = existing.has(it.name.trim().toLowerCase());
          return `<fieldset class="draft-row" data-row="${n}">
            <label class="check"><input type="checkbox" name="pick" ${dup ? '' : 'checked'}>
              <span>${dup ? '<span class="muted small">Already on the menu</span>' : 'Add this item'}</span></label>
            <label>Name<input name="name" maxlength="60" value="${escapeHtml(it.name)}"></label>
            <div class="draft-two">
              <label>Price<input name="price" inputmode="decimal" value="${(it.priceCents / 100).toFixed(2)}"></label>
              <label>Category<select name="category">${menuCategories
                .map((c) => `<option ${c === it.category ? 'selected' : ''}>${escapeHtml(c)}</option>`)
                .join('')}</select></label>
            </div>
            <label>Description<textarea name="description" maxlength="300" rows="2">${escapeHtml(it.description)}</textarea></label>
          </fieldset>`;
        })
        .join('')}
      <p class="error" id="draft-error" hidden></p>
      <div class="editor-actions">
        <button type="button" class="secondary" id="cancel-draft">Cancel</button>
        <button type="submit" class="primary" id="add-draft">Add selected</button>
      </div>
    </form>`;
  const form = dialog.querySelector('form');
  $('#cancel-draft').onclick = () => dialog.close();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const rows = [...form.querySelectorAll('.draft-row')].filter((r) => r.querySelector('[name=pick]').checked);
    if (rows.length === 0) return dialog.close();
    const button = $('#add-draft');
    button.disabled = true;
    let added = 0;
    try {
      // 一道一道加，用的就是 + Add item 同一个接口，规则（价格范围、名字长度）完全一样。
      for (const row of rows) {
        const get = (name) => row.querySelector(`[name=${name}]`).value;
        const priceCents = Math.round(Number(get('price').replace('$', '')) * 100);
        button.textContent = `Adding ${added + 1} of ${rows.length}…`;
        await kitchenApi('/api/kitchen/menu', {
          method: 'POST',
          body: JSON.stringify({ category: get('category'), name: get('name'), description: get('description'), priceCents }),
        });
        added++;
        row.querySelector('[name=pick]').checked = false; // 出错重试时不会重复加
      }
      dialog.close();
      await loadMenu();
      alertInline(`Added ${added} item${added === 1 ? '' : 's'}.`, 'muted');
    } catch (err) {
      $('#draft-error').textContent = `Added ${added}, then: ${err.message}`;
      $('#draft-error').hidden = false;
      button.disabled = false;
      button.textContent = 'Add selected';
      await loadMenu();
    }
  };
}

/** "Full cream, Skim, Oat +$0.80, Almond +$0.80" */
function describeChoices(group) {
  return group.choices
    .map((c) => (c.priceDeltaCents ? `${c.name} +${formatPrice(c.priceDeltaCents)}` : c.name))
    .join(', ');
}

/** 照片不经过我们的服务器：先要一个 S3 的上传链接，再把照片直接传给 S3。 */
async function uploadPhoto(itemId, file) {
  const jpeg = await toJpeg(file);
  if (jpeg.size > 10 * 1024 * 1024) throw new Error('Photo is larger than 10 MB');
  const { uploadUrl } = await kitchenApi(`/api/kitchen/menu/${encodeURIComponent(itemId)}/photo`, {
    method: 'POST',
    body: JSON.stringify({ contentType: 'image/jpeg' }),
  });
  const res = await fetch(uploadUrl, { method: 'PUT', headers: { 'content-type': 'image/jpeg' }, body: jpeg });
  if (!res.ok) throw new Error(`Photo upload failed (${res.status})`);
}

/**
 * 上传前在浏览器里把照片统一转成 JPEG（最长边 1600 像素）。
 * 浏览器认识的格式多（WebP、iPhone 的 HEIC…），后台缩图工具只认 JPEG/PNG；
 * 顺便把十几 MB 的原图变小，上传更快。
 */
async function toJpeg(file, MAX = 1600) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error('This file is not a photo the browser can open. Try a JPEG or PNG.');
  }
  const scale = Math.min(1, MAX / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; // 透明的 PNG 底色变白，不变黑
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not prepare the photo'))), 'image/jpeg', 0.9),
  );
}

/** 缩图在后台进行，通常几秒。每 2 秒看一次，最多等 30 秒。 */
async function waitForPhoto(itemId, oldUrl) {
  alertInline('Photo uploaded. Resizing…', 'muted');
  for (let i = 0; i < 15; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    await loadMenu();
    const item = menuItems.find((x) => x.itemId === itemId);
    if (item?.imageUrl && item.imageUrl.split('?')[0] !== oldUrl?.split('?')[0]) return;
  }
  alertInline('The photo is taking a while. Refresh in a minute.');
}

function alertInline(message, kind = 'error') {
  const p = document.createElement('p');
  p.className = `${kind} center`;
  p.textContent = message;
  $('#app').prepend(p);
  setTimeout(() => p.remove(), 4000);
}

const render = () => (tab === 'orders' ? renderOrders() : renderMenuAdmin());

function upsertOrder(order, fromPush) {
  const before = orders.get(order.orderId);
  if (before && before.updatedAt > order.updatedAt) return; // 旧消息晚到，忽略
  if (!['PAID', 'PREPARING', 'READY'].includes(order.status)) return;
  orders.set(order.orderId, order);
  if (fromPush && !before && order.status === 'PAID') {
    freshIds.add(order.orderId);
    setTimeout(() => freshIds.delete(order.orderId), 4000);
    beep();
  }
  if (tab === 'orders') renderOrders();
}

async function loadOrders() {
  const data = await kitchenApi('/api/kitchen/orders');
  orders = new Map(data.orders.map((o) => [o.orderId, o]));
  if (tab === 'orders') renderOrders();
}

async function loadMenu() {
  const data = await kitchenApi('/api/kitchen/menu');
  menuItems = data.items;
  menuCategories = data.categories ?? [...new Set(menuItems.map((i) => i.category))];
  optionGroups = data.optionGroups ?? [];
  if (tab === 'menu') renderMenuAdmin();
}

function setLive(state) {
  const el = $('#live');
  el.hidden = false;
  el.className = state === 'live' ? 'live' : 'live off';
  el.textContent = state === 'live' ? '● Live' : '● Reconnecting…';
}

async function start() {
  $('#tabs').hidden = $('#logout').hidden = false;
  if (!audio || audio.state !== 'running') $('#sound-banner').hidden = false;
  await Promise.all([loadOrders(), loadMenu()]);
  realtime = connectRealtime(async () => ({ role: 'kitchen', token: await idToken() }), {
    onStatus: setLive,
    // 每次（重新）连上都补拉一次，断线期间的新单不会漏
    onOpen: () => loadOrders().catch(console.error),
    onMessage: (msg) => {
      if (msg.type === 'order') upsertOrder(msg.order, true);
      if (msg.type === 'menu') {
        const item = menuItems.find((i) => i.itemId === msg.itemId);
        if (item) item.soldOut = msg.soldOut;
        if (tab === 'menu') renderMenuAdmin();
      }
    },
  });
  // 「x 分钟前」每分钟刷新一次
  setInterval(() => tab === 'orders' && renderOrders(), 60000);
}

// ---------- 启动 ----------
for (const b of document.querySelectorAll('#tabs button')) {
  b.onclick = () => {
    tab = b.dataset.tab;
    for (const x of document.querySelectorAll('#tabs button')) x.classList.toggle('active', x === b);
    render();
  };
}
$('#logout').onclick = () => {
  localStorage.removeItem('kitchenSession');
  showLogin();
};
$('#sound-banner').onclick = enableSound;

if (await idToken()) {
  document.addEventListener('click', enableSound, { once: true });
  start().catch((err) => alertInline(err.message));
} else {
  showLogin();
}
