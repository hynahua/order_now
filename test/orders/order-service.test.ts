import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createOrder, getOrder, publicOrder } from '../../src/orders/order-service.ts';
import { TABLE_1, fakeOrderRepo } from '../helpers/fake-repo.ts';

const KEY = 'c0ffee00-1111-4222-8333-444455556666';
const NOW = new Date('2026-12-14T01:00:00Z');
let n = 0;
const newId = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;

const input = (over = {}) => ({
  tableToken: TABLE_1.qrToken,
  idempotencyKey: KEY,
  items: [{ itemId: 'lamington', quantity: 2 }],
  ...over,
});

describe('createOrder', () => {
  it('建单：带桌号、短单号、服务器算的总价，状态默认已收到', async () => {
    const { repo } = fakeOrderRepo();
    const r = await createOrder(repo, input(), { now: NOW, newId });
    assert.ok(r.ok);
    assert.equal(r.status, 201);
    assert.equal(r.value.tableNumber, '1');
    assert.equal(r.value.totalCents, 1300);
    assert.equal(r.value.status, 'PAID');
    assert.equal(r.value.businessDate, '2026-12-14');
    assert.match(r.value.code, /^[0-9A-F]{4}$/);
  });

  it('同一个幂等键连发两次，只生成一张单', async () => {
    const { repo, orders } = fakeOrderRepo();
    const first = await createOrder(repo, input(), { now: NOW, newId });
    const second = await createOrder(repo, input(), { now: NOW, newId });
    assert.ok(first.ok && second.ok);
    assert.equal(second.status, 200);
    assert.equal(second.value.orderId, first.value.orderId);
    assert.equal(orders.size, 1);
  });

  it('不同幂等键是两张单', async () => {
    const { repo, orders } = fakeOrderRepo();
    await createOrder(repo, input(), { now: NOW, newId });
    await createOrder(repo, input({ idempotencyKey: 'aaaaaaaa-1111-4222-8333-444455556666' }), { now: NOW, newId });
    assert.equal(orders.size, 2);
  });

  it('接上付款后，新单先等付款', async () => {
    const { repo } = fakeOrderRepo();
    const r = await createOrder(repo, input(), { now: NOW, newId, initialStatus: 'PENDING_PAYMENT' });
    assert.ok(r.ok);
    assert.equal(r.value.status, 'PENDING_PAYMENT');
  });

  it('卖完的菜返回 409，不建单', async () => {
    const { repo, orders } = fakeOrderRepo();
    const r = await createOrder(repo, input({ items: [{ itemId: 'acai-bowl', quantity: 1 }] }), { now: NOW, newId });
    assert.deepEqual(r, { ok: false, status: 409, message: 'Sorry, Açaí Bowl is sold out' });
    assert.equal(orders.size, 0);
  });

  it('桌码不存在返回 404', async () => {
    const { repo } = fakeOrderRepo();
    const r = await createOrder(repo, input({ tableToken: 'nope-nope-nope' }), { now: NOW, newId });
    assert.equal(r.ok, false);
    assert.equal(!r.ok && r.status, 404);
  });

  it('缺幂等键返回 400', async () => {
    const { repo } = fakeOrderRepo();
    const r = await createOrder(repo, input({ idempotencyKey: '' }), { now: NOW, newId });
    assert.equal(!r.ok && r.status, 400);
  });

  it('请求体不是对象返回 400', async () => {
    const { repo } = fakeOrderRepo();
    const r = await createOrder(repo, null as never, { now: NOW, newId });
    assert.equal(!r.ok && r.status, 400);
  });
});

describe('getOrder', () => {
  it('查得到刚建的单；顾客看不到 Stripe 付款单号', async () => {
    const { repo, orders } = fakeOrderRepo();
    const created = await createOrder(repo, input(), { now: NOW, newId });
    assert.ok(created.ok);
    orders.set(created.value.orderId, { ...created.value, paymentIntentId: 'pi_secret' });
    const r = await getOrder(repo, created.value.orderId);
    assert.ok(r.ok);
    assert.equal('paymentIntentId' in publicOrder(r.value), false);
  });

  it('ID 格式不对 400，不存在 404', async () => {
    const { repo } = fakeOrderRepo();
    assert.equal((await getOrder(repo, 'x')).status, 400);
    assert.equal((await getOrder(repo, '00000000-0000-4000-8000-999999999999')).status, 404);
  });
});
