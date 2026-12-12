import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEMO_MENU, DEMO_RESTAURANT, DEMO_TABLES, demoSeedItems } from '../infra/seed/demo-restaurant.ts';
import { isValidToken } from '../src/menu/menu-service.ts';

describe('示范数据', () => {
  it('价格都是正整数（单位：分）', () => {
    for (const m of DEMO_MENU) {
      assert.ok(Number.isInteger(m.priceCents) && m.priceCents > 0, m.itemId);
      for (const g of m.options) for (const c of g.choices) assert.ok(Number.isInteger(c.priceDeltaCents));
    }
  });

  it('每道菜的分类都在餐厅的分类列表里', () => {
    for (const m of DEMO_MENU) assert.ok(DEMO_RESTAURANT.categories.includes(m.category), m.itemId);
  });

  it('桌码令牌不重复且格式合法', () => {
    const tokens = DEMO_TABLES.map((t) => t.qrToken);
    assert.equal(new Set(tokens).size, tokens.length);
    for (const t of tokens) assert.ok(isValidToken(t));
  });

  it('主键 PK+SK 不重复', () => {
    const keys = demoSeedItems().map((i) => `${String(i['PK'])}|${String(i['SK'])}`);
    assert.equal(new Set(keys).size, keys.length);
  });

  it('桌记录带 GSI1 键，扫码时能查到', () => {
    const tables = demoSeedItems().filter((i) => i['type'] === 'Table');
    assert.equal(tables.length, DEMO_TABLES.length);
    for (const t of tables) assert.match(String(t['GSI1PK']), /^QR#/);
  });
});
