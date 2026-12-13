import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildPrompt, cleanDraft, importKey, parseImportKey, parsePrice } from '../../src/kitchen/menu-import.ts';

const CATS = ['Coffee', 'Breakfast', 'Lunch', 'Sweets'];

describe('菜单照片路径', () => {
  it('来回一致，拒绝奇怪的路径', () => {
    const key = importKey('demo', 'abc-123');
    assert.equal(key, 'imports/demo/abc-123.jpg');
    assert.deepEqual(parseImportKey(key), { restaurantId: 'demo', importId: 'abc-123' });
    assert.equal(parseImportKey('uploads/demo/x/y'), undefined);
    assert.equal(parseImportKey('imports/demo/../x.jpg'), undefined);
  });
});

describe('parsePrice', () => {
  for (const [text, cents] of [
    ['5.20', 520],
    ['$22', 2200],
    ['6.5', 650],
    ['A$ 18.90', 1890],
    ['4,80', 480],
  ] as const) {
    it(`${text} → ${cents}`, () => assert.equal(parsePrice(text), cents));
  }
  it('读不出数字', () => assert.equal(parsePrice('MP'), undefined));
});

describe('cleanDraft', () => {
  it('分类不分大小写对上已有分类；对不上就放第一个分类', () => {
    const r = cleanDraft(
      {
        items: [
          { name: 'Iced Latte', description: '', price: '$6.50', category: 'coffee' },
          { name: 'Soup', description: 'Pumpkin', price: '14', category: 'Starters' },
        ],
      },
      CATS,
    );
    assert.equal(r.status, 'DONE');
    if (r.status !== 'DONE') return;
    assert.deepEqual(r.items, [
      { category: 'Coffee', name: 'Iced Latte', description: '', priceCents: 650 },
      { category: 'Coffee', name: 'Soup', description: 'Pumpkin', priceCents: 1400 },
    ]);
    assert.equal(r.skipped, 0);
  });
  it('没价格、没名字的跳过并计数', () => {
    const r = cleanDraft({ items: [{ name: '', price: '5', category: 'Coffee' }, { name: 'Market fish', price: 'MP', category: 'Lunch' }] }, CATS);
    assert.ok(r.status === 'DONE' && r.items.length === 0 && r.skipped === 2);
  });
  it('回答格式不对就是空草稿', () => {
    assert.deepEqual(cleanDraft('oops', CATS), { status: 'DONE', items: [], skipped: 0 });
  });
});

describe('buildPrompt', () => {
  it('告诉 Claude 可选的分类', () => assert.match(buildPrompt(CATS), /Coffee, Breakfast, Lunch, Sweets/));
});
