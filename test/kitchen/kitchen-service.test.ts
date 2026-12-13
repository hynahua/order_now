import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEMO_MENU, DEMO_RESTAURANT } from '../../infra/seed/demo-restaurant.ts';
import { advanceOrder, listKitchenOrders, setItemSoldOut } from '../../src/kitchen/kitchen-service.ts';
import type { KitchenRepository } from '../../src/kitchen/kitchen-service.ts';
import type { Notifier } from '../../src/shared/notify.ts';
import type { MenuItemRecord, OrderRecord, OrderStatus } from '../../src/shared/types.ts';

const NOW = new Date('2026-12-14T01:00:00Z'); // 墨尔本 2026-12-14

function order(id: string, status: OrderStatus, over: Partial<OrderRecord> = {}): OrderRecord {
  return {
    orderId: id,
    code: id.slice(-4).toUpperCase(),
    restaurantId: 'demo',
    tableNumber: '1',
    lines: [],
    subtotalCents: 100,
    surchargeCents: 0,
    totalCents: 100,
    gstCents: 9,
    status,
    businessDate: '2026-12-14',
    createdAt: `2026-12-14T00:0${id.slice(-1)}:00.000Z`,
    updatedAt: '2026-12-14T00:00:00.000Z',
    ...over,
  };
}

function setup(initial: OrderRecord[] = []) {
  const orders = new Map(initial.map((o) => [o.orderId, o]));
  const menu: MenuItemRecord[] = DEMO_MENU.map((m) => ({ ...m }));
  const pushed: string[] = [];
  const repo: KitchenRepository = {
    getRestaurant: async (id) => (id === 'demo' ? DEMO_RESTAURANT : undefined),
    listMenuItems: async () => menu,
    getOrder: async (id) => orders.get(id),
    listOrdersForDay: async (rid, day) => [...orders.values()].filter((o) => o.restaurantId === rid && o.businessDate === day),
    updateOrderStatus: async (o, from, to, now) => {
      const cur = orders.get(o.orderId);
      if (!cur || cur.status !== from) return undefined;
      const next = { ...cur, status: to, updatedAt: now.toISOString() };
      orders.set(o.orderId, next);
      return next;
    },
    setSoldOut: async (item, soldOut) => {
      const m = menu.find((x) => x.itemId === item.itemId)!;
      (m as { soldOut: boolean }).soldOut = soldOut;
    },
  };
  const notifier: Notifier = {
    orderChanged: async (o) => void pushed.push(`order:${o.orderId}:${o.status}`),
    menuItemChanged: async (_r, id, s) => void pushed.push(`menu:${id}:${s}`),
  };
  return { repo, notifier, orders, menu, pushed };
}

describe('listKitchenOrders', () => {
  it('只显示今天已付款之后的单，按下单时间排序', async () => {
    const { repo } = setup([
      order('o-3', 'PREPARING'),
      order('o-1', 'PAID'),
      order('o-2', 'PENDING_PAYMENT'),
      order('o-4', 'PAYMENT_FAILED'),
      order('o-5', 'PAID', { businessDate: '2026-12-13' }),
    ]);
    const r = await listKitchenOrders(repo, 'demo', NOW);
    assert.ok(r.ok);
    assert.deepEqual(r.value.map((o) => o.orderId), ['o-1', 'o-3']);
  });
});

describe('advanceOrder', () => {
  it('已付款 → 制作中 → 已出餐，每一步都推送', async () => {
    const { repo, notifier, pushed } = setup([order('o-1', 'PAID')]);
    const a = await advanceOrder(repo, notifier, 'demo', 'o-1', 'PREPARING', NOW);
    assert.ok(a.ok);
    const b = await advanceOrder(repo, notifier, 'demo', 'o-1', 'READY', NOW);
    assert.ok(b.ok);
    assert.deepEqual(pushed, ['order:o-1:PREPARING', 'order:o-1:READY']);
  });

  it('不能跳步，也不能退回', async () => {
    const { repo, notifier } = setup([order('o-1', 'PAID'), order('o-2', 'READY')]);
    assert.equal((await advanceOrder(repo, notifier, 'demo', 'o-1', 'READY', NOW)).ok, false);
    assert.equal((await advanceOrder(repo, notifier, 'demo', 'o-2', 'PREPARING', NOW)).ok, false);
  });

  it('没付款的单后厨不能开始做', async () => {
    const { repo, notifier } = setup([order('o-1', 'PENDING_PAYMENT')]);
    const r = await advanceOrder(repo, notifier, 'demo', 'o-1', 'PREPARING', NOW);
    assert.equal(!r.ok && r.status, 409);
  });

  it('别家餐厅的单当作不存在', async () => {
    const { repo, notifier } = setup([order('o-1', 'PAID', { restaurantId: 'other' })]);
    const r = await advanceOrder(repo, notifier, 'demo', 'o-1', 'PREPARING', NOW);
    assert.equal(!r.ok && r.status, 404);
  });

  it('两台平板同时点：第二个返回 409，不重复推送', async () => {
    const { repo, notifier, pushed } = setup([order('o-1', 'PAID')]);
    const stale = { ...repo, getOrder: async () => order('o-1', 'PAID') };
    await advanceOrder(repo, notifier, 'demo', 'o-1', 'PREPARING', NOW);
    const second = await advanceOrder(stale, notifier, 'demo', 'o-1', 'PREPARING', NOW);
    assert.equal(!second.ok && second.status, 409);
    assert.equal(pushed.length, 1);
  });
});

describe('setItemSoldOut', () => {
  it('标记卖完并推送给顾客', async () => {
    const { repo, notifier, menu, pushed } = setup();
    const r = await setItemSoldOut(repo, notifier, 'demo', 'lamington', true);
    assert.ok(r.ok);
    assert.equal(menu.find((m) => m.itemId === 'lamington')!.soldOut, true);
    assert.deepEqual(pushed, ['menu:lamington:true']);
  });

  it('soldOut 必须是 true/false', async () => {
    const { repo, notifier } = setup();
    const r = await setItemSoldOut(repo, notifier, 'demo', 'lamington', 'yes');
    assert.equal(!r.ok && r.status, 400);
  });

  it('不存在的菜 404', async () => {
    const { repo, notifier } = setup();
    const r = await setItemSoldOut(repo, notifier, 'demo', 'lobster', true);
    assert.equal(!r.ok && r.status, 404);
  });
});
