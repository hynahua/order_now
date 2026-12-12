import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEMO_TABLES } from '../../infra/seed/demo-restaurant.ts';
import { decideConnection } from '../../src/realtime/connect.ts';
import type { ConnectDeps } from '../../src/realtime/connect.ts';
import type { OrderRecord } from '../../src/shared/types.ts';

const ORDER_ID = '00000000-0000-4000-8000-000000000001';
const deps: ConnectDeps = {
  verifyStaffToken: async (t) => (t === 'good' ? 'demo' : undefined),
  findTableByToken: async (t) => DEMO_TABLES.find((x) => x.qrToken === t),
  getOrder: async (id) => (id === ORDER_ID ? ({ orderId: id, restaurantId: 'demo' } as OrderRecord) : undefined),
};

describe('decideConnection', () => {
  it('后厨带有效令牌：连上，角色 kitchen', async () => {
    assert.deepEqual(await decideConnection({ role: 'kitchen', token: 'good' }, deps), {
      ok: true,
      role: 'kitchen',
      restaurantId: 'demo',
    });
  });

  it('后厨令牌无效或没带：401', async () => {
    assert.deepEqual(await decideConnection({ role: 'kitchen', token: 'bad' }, deps), { ok: false, status: 401 });
    assert.deepEqual(await decideConnection({ role: 'kitchen' }, deps), { ok: false, status: 401 });
  });

  it('顾客看订单：记下订单 ID，只收这张单的状态', async () => {
    assert.deepEqual(await decideConnection({ orderId: ORDER_ID }, deps), {
      ok: true,
      role: 'customer',
      restaurantId: 'demo',
      orderId: ORDER_ID,
    });
  });

  it('顾客看菜单：用桌码找到餐厅', async () => {
    const r = await decideConnection({ t: DEMO_TABLES[0]!.qrToken }, deps);
    assert.deepEqual(r, { ok: true, role: 'customer', restaurantId: 'demo' });
  });

  it('什么都不带 400，找不到 404', async () => {
    assert.deepEqual(await decideConnection({}, deps), { ok: false, status: 400 });
    assert.deepEqual(await decideConnection({ t: 'missing-token-1' }, deps), { ok: false, status: 404 });
    assert.deepEqual(await decideConnection({ orderId: 'nope' }, deps), { ok: false, status: 400 });
  });
});
