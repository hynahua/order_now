import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEMO_MENU, DEMO_RESTAURANT, DEMO_TABLES } from '../../infra/seed/demo-restaurant.ts';
import { getMenuForToken, groupByCategory, isValidToken } from '../../src/menu/menu-service.ts';
import type { MenuRepository } from '../../src/menu/menu-service.ts';

/** 假的数据源：直接用示范数据，不连 DynamoDB。 */
function fakeRepo(overrides: Partial<MenuRepository> = {}): MenuRepository {
  return {
    findTableByToken: async (token) => DEMO_TABLES.find((t) => t.qrToken === token),
    getRestaurant: async (id) => (id === DEMO_RESTAURANT.restaurantId ? DEMO_RESTAURANT : undefined),
    listMenuItems: async () => [...DEMO_MENU],
    ...overrides,
  };
}

const table3 = DEMO_TABLES[2]!;

describe('getMenuForToken', () => {
  it('用桌码找到对应的桌号和餐厅', async () => {
    const result = await getMenuForToken(fakeRepo(), table3.qrToken);
    assert.ok(result.ok);
    assert.equal(result.menu.table.number, '3');
    assert.equal(result.menu.restaurant.name, DEMO_RESTAURANT.name);
  });

  it('分类按餐厅设定的顺序排列', async () => {
    const result = await getMenuForToken(fakeRepo(), table3.qrToken);
    assert.ok(result.ok);
    assert.deepEqual(
      result.menu.categories.map((c) => c.name),
      ['Coffee', 'Breakfast', 'Lunch', 'Sweets'],
    );
  });

  it('卖完的菜也返回，只是标记 soldOut', async () => {
    const result = await getMenuForToken(fakeRepo(), table3.qrToken);
    assert.ok(result.ok);
    const acai = result.menu.categories.flatMap((c) => c.items).find((i) => i.id === 'acai-bowl');
    assert.equal(acai?.soldOut, true);
  });

  it('不存在的桌码返回 404', async () => {
    const result = await getMenuForToken(fakeRepo(), 'doesNotExist123');
    assert.deepEqual(result, { ok: false, status: 404, message: 'Table not found' });
  });

  it('格式不对的桌码直接 400，不去查数据库', async () => {
    let called = false;
    const repo = fakeRepo({
      findTableByToken: async () => {
        called = true;
        return undefined;
      },
    });
    const result = await getMenuForToken(repo, '../../etc');
    assert.equal(result.ok, false);
    assert.equal(!result.ok && result.status, 400);
    assert.equal(called, false);
  });
});

describe('isValidToken', () => {
  it('示范数据里的令牌都合法', () => {
    for (const t of DEMO_TABLES) assert.ok(isValidToken(t.qrToken), t.qrToken);
  });
  it('太短、带特殊字符的不合法', () => {
    assert.equal(isValidToken('abc'), false);
    assert.equal(isValidToken('abc def ghi jkl'), false);
    assert.equal(isValidToken(''), false);
  });
});

describe('groupByCategory', () => {
  it('同一分类内按 sortOrder 排', () => {
    const shuffled = DEMO_MENU.toReversed();
    const coffee = groupByCategory(['Coffee'], shuffled)[0]!;
    assert.deepEqual(
      coffee.items.map((i) => i.id),
      ['flat-white', 'long-black', 'chai-latte'],
    );
  });
  it('没列在分类顺序里的分类排到最后，空分类不显示', () => {
    const groups = groupByCategory(['Empty', 'Sweets'], DEMO_MENU);
    assert.equal(groups[0]!.name, 'Sweets');
    assert.ok(!groups.some((g) => g.name === 'Empty'));
    assert.equal(groups.length, 4);
  });
  it('有照片的菜带上照片路径，没照片的不带这个字段', () => {
    const withPhoto = DEMO_MENU.map((m) => (m.itemId === 'flat-white' ? { ...m, imageKey: 'images/demo/flat-white/x.jpg' } : m));
    const items = groupByCategory(['Coffee'], withPhoto)[0]!.items;
    assert.equal(items.find((i) => i.id === 'flat-white')!.imageKey, 'images/demo/flat-white/x.jpg');
    assert.equal('imageKey' in items.find((i) => i.id === 'long-black')!, false);
  });
});
