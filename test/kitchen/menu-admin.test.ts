import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEMO_MENU, DEMO_RESTAURANT } from '../../infra/seed/demo-restaurant.ts';
import {
  createMenuItem,
  deleteMenuItem,
  newItemId,
  optionLibrary,
  parseItemInput,
  preparePhotoUpload,
  updateMenuItem,
} from '../../src/kitchen/menu-admin.ts';
import type { MenuAdminRepository } from '../../src/kitchen/menu-admin.ts';
import type { MenuItemRecord } from '../../src/shared/types.ts';

function setup() {
  let menu: MenuItemRecord[] = DEMO_MENU.map((m) => ({ ...m }));
  const repo: MenuAdminRepository = {
    getRestaurant: async (id) => (id === 'demo' ? DEMO_RESTAURANT : undefined),
    listMenuItems: async (id) => menu.filter((m) => m.restaurantId === id),
    putMenuItem: async (item) => {
      menu = [...menu.filter((m) => m.itemId !== item.itemId), item];
    },
    deleteMenuItem: async (item) => {
      menu = menu.filter((m) => m.itemId !== item.itemId);
    },
  };
  return { repo, menu: () => menu };
}

describe('parseItemInput', () => {
  it('去掉首尾空格，价格必须是整数分', () => {
    const r = parseItemInput({ name: '  Iced Latte ', description: ' Cold ', priceCents: 650 });
    assert.deepEqual(r, { ok: true, value: { name: 'Iced Latte', description: 'Cold', priceCents: 650 } });
  });
  for (const [label, body] of [
    ['没有名字', { name: ' ', priceCents: 100 }],
    ['价格是小数', { name: 'A', priceCents: 1.5 }],
    ['价格是负数', { name: 'A', priceCents: -1 }],
    ['价格超过 1000 元', { name: 'A', priceCents: 100_001 }],
    ['价格是字符串', { name: 'A', priceCents: '5.20' }],
    ['什么都没传', undefined],
  ] as const) {
    it(`拒绝：${label}`, () => assert.equal(parseItemInput(body).ok, false));
  }
});

describe('newItemId', () => {
  it('用名字生成，重名加数字', () => {
    assert.equal(newItemId('Iced Latte!', []), 'iced-latte');
    assert.equal(newItemId('Flat White', ['flat-white', 'flat-white-2']), 'flat-white-3');
    assert.equal(newItemId('咖啡', []), 'item');
  });
});

describe('createMenuItem', () => {
  it('加在分类最后，默认有货', async () => {
    const { repo, menu } = setup();
    const r = await createMenuItem(repo, 'demo', { category: 'Coffee', name: 'Iced Latte', description: '', priceCents: 650 });
    assert.ok(r.ok);
    const coffee = menu().filter((m) => m.category === 'Coffee');
    assert.equal(r.value.sortOrder, Math.max(...coffee.filter((m) => m.itemId !== 'iced-latte').map((m) => m.sortOrder)) + 1);
    assert.equal(r.value.soldOut, false);
    assert.ok(menu().some((m) => m.itemId === 'iced-latte'));
  });
  it('分类必须是餐厅已有的', async () => {
    const { repo } = setup();
    const r = await createMenuItem(repo, 'demo', { category: 'Cocktails', name: 'Spritz', priceCents: 1500 });
    assert.equal(r.ok, false);
  });
});

describe('updateMenuItem', () => {
  it('只改名字、介绍、价格，保留卖完状态、选项和照片', async () => {
    const { repo, menu } = setup();
    const before = menu().find((m) => m.itemId === 'acai-bowl')!;
    const r = await updateMenuItem(repo, 'demo', 'acai-bowl', { name: 'Açaí', description: 'New', priceCents: 1999 });
    assert.ok(r.ok);
    const after = menu().find((m) => m.itemId === 'acai-bowl')!;
    assert.equal(after.priceCents, 1999);
    assert.equal(after.soldOut, before.soldOut);
    assert.deepEqual(after.options, before.options);
    assert.equal(after.category, before.category);
  });
  it('别家餐厅的菜改不了', async () => {
    const { repo } = setup();
    const r = await updateMenuItem(repo, 'other', 'acai-bowl', { name: 'X', priceCents: 1 });
    assert.deepEqual(r, { ok: false, status: 404, message: 'Item not found' });
  });
});

describe('deleteMenuItem', () => {
  it('删掉后菜单里没有了', async () => {
    const { repo, menu } = setup();
    assert.ok((await deleteMenuItem(repo, 'demo', 'lamington')).ok);
    assert.equal(menu().some((m) => m.itemId === 'lamington'), false);
    assert.equal((await deleteMenuItem(repo, 'demo', 'lamington')).ok, false);
  });
});

describe('preparePhotoUpload', () => {
  it('给出 uploads/餐厅/菜/随机ID 的路径', async () => {
    const { repo } = setup();
    const r = await preparePhotoUpload(repo, 'demo', 'lamington', 'image/jpeg', 'abc-123');
    assert.deepEqual(r, { ok: true, value: { key: 'uploads/demo/lamington/abc-123', contentType: 'image/jpeg' } });
  });
  it('不收其他格式，也不收不存在的菜', async () => {
    const { repo } = setup();
    assert.equal((await preparePhotoUpload(repo, 'demo', 'lamington', 'image/gif', 'a')).ok, false);
    assert.equal((await preparePhotoUpload(repo, 'demo', 'nope', 'image/jpeg', 'a')).ok, false);
  });
});

describe('选项组（Size、Milk…）', () => {
  it('选项库按名字去重，包含示范菜单的 5 组', () => {
    assert.deepEqual(
      optionLibrary(DEMO_MENU).map((g) => g.name),
      ['Size', 'Milk', 'Add-ons', 'Eggs', 'Steak'],
    );
  });

  it('新菜可以勾选 Milk 和 Size，顺序跟选项库一致，内容照抄', async () => {
    const { repo } = setup();
    const r = await createMenuItem(repo, 'demo', {
      category: 'Coffee', name: 'Matcha Latte', description: '', priceCents: 600, optionGroups: ['Milk', 'Size'],
    });
    assert.ok(r.ok);
    assert.deepEqual(r.value.options.map((g) => g.name), ['Size', 'Milk']);
    const milk = DEMO_MENU.find((m) => m.itemId === 'flat-white')!.options.find((g) => g.name === 'Milk');
    assert.deepEqual(r.value.options[1], milk);
  });

  it('修改时传 optionGroups 就替换；不传就保留原来的', async () => {
    const { repo } = setup();
    const base = { name: 'Flat White', description: 'x', priceCents: 520 };
    const kept = await updateMenuItem(repo, 'demo', 'flat-white', base);
    assert.ok(kept.ok);
    assert.deepEqual(kept.value.options.map((g) => g.name), ['Size', 'Milk']);
    const cleared = await updateMenuItem(repo, 'demo', 'flat-white', { ...base, optionGroups: [] });
    assert.ok(cleared.ok);
    assert.deepEqual(cleared.value.options, []);
  });

  it('拒绝不存在的选项组', async () => {
    const { repo } = setup();
    const r = await updateMenuItem(repo, 'demo', 'flat-white', {
      name: 'Flat White', description: '', priceCents: 520, optionGroups: ['Sugar'],
    });
    assert.equal(r.ok, false);
  });
});
