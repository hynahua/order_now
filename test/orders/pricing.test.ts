import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEMO_MENU, DEMO_RESTAURANT } from '../../infra/seed/demo-restaurant.ts';
import { PricingError, localDate, localWeekday, priceCart } from '../../src/orders/pricing.ts';

// 2026-12-14 是周一，2026-12-13 是周日（墨尔本时间）。
const MONDAY_NOON = new Date('2026-12-14T01:00:00Z');
const SUNDAY_NOON = new Date('2026-12-13T01:00:00Z');

const flatWhite = (options = [{ group: 'Size', choice: 'Large' }, { group: 'Milk', choice: 'Oat' }]) => ({
  itemId: 'flat-white',
  quantity: 1,
  options,
});

describe('priceCart', () => {
  it('大杯燕麦奶 Flat White = 5.20 + 1.00 + 0.80 = 7.00', () => {
    const p = priceCart(DEMO_RESTAURANT, DEMO_MENU, [flatWhite()], MONDAY_NOON);
    assert.equal(p.lines[0]!.unitPriceCents, 700);
    assert.equal(p.totalCents, 700);
  });

  it('数量相乘，多行相加', () => {
    const p = priceCart(
      DEMO_RESTAURANT,
      DEMO_MENU,
      [
        { itemId: 'long-black', quantity: 2, options: [{ group: 'Size', choice: 'Regular' }] },
        { itemId: 'lamington', quantity: 3 },
      ],
      MONDAY_NOON,
    );
    assert.equal(p.subtotalCents, 2 * 470 + 3 * 650);
  });

  it('不信前端传来的价格字段', () => {
    const tampered = { ...flatWhite(), priceCents: 1, unitPriceCents: 1 } as never;
    const p = priceCart(DEMO_RESTAURANT, DEMO_MENU, [tampered], MONDAY_NOON);
    assert.equal(p.totalCents, 700);
  });

  it('GST = 总价 ÷ 11，四舍五入到分', () => {
    const p = priceCart(DEMO_RESTAURANT, DEMO_MENU, [{ itemId: 'banana-bread', quantity: 1 }], MONDAY_NOON);
    assert.equal(p.gstCents, Math.round(900 / 11));
  });

  it('周日加 10% 附加费，并写明原因', () => {
    const p = priceCart(DEMO_RESTAURANT, DEMO_MENU, [{ itemId: 'banana-bread', quantity: 1 }], SUNDAY_NOON);
    assert.equal(p.surchargeCents, 90);
    assert.equal(p.totalCents, 990);
    assert.equal(p.surchargeLabel, 'Sunday surcharge 10%');
  });

  it('周一没有附加费', () => {
    const p = priceCart(DEMO_RESTAURANT, DEMO_MENU, [{ itemId: 'banana-bread', quantity: 1 }], MONDAY_NOON);
    assert.equal(p.surchargeCents, 0);
    assert.equal(p.surchargeLabel, undefined);
  });

  it('加料可以多选', () => {
    const p = priceCart(
      DEMO_RESTAURANT,
      DEMO_MENU,
      [
        {
          itemId: 'smashed-avo',
          quantity: 1,
          options: [
            { group: 'Add-ons', choice: 'Poached egg' },
            { group: 'Add-ons', choice: 'Bacon' },
          ],
        },
      ],
      MONDAY_NOON,
    );
    assert.equal(p.totalCents, 2200 + 350 + 500);
  });

  const rejects = (name: string, cart: unknown[], message: RegExp) =>
    it(name, () => {
      assert.throws(() => priceCart(DEMO_RESTAURANT, DEMO_MENU, cart as never, MONDAY_NOON), (err: unknown) => {
        assert.ok(err instanceof PricingError);
        assert.match(err.message, message);
        return true;
      });
    });

  rejects('空购物车', [], /empty/);
  rejects('卖完的菜', [{ itemId: 'acai-bowl', quantity: 1 }], /sold out/);
  rejects('菜单上没有的菜', [{ itemId: 'lobster', quantity: 1 }], /no longer on the menu/);
  rejects('数量 0', [{ itemId: 'lamington', quantity: 0 }], /Quantity/);
  rejects('数量是小数', [{ itemId: 'lamington', quantity: 1.5 }], /Quantity/);
  rejects('数量太多', [{ itemId: 'lamington', quantity: 21 }], /Quantity/);
  rejects('必选项没选', [flatWhite([{ group: 'Milk', choice: 'Oat' }])], /Please choose Size/);
  rejects('单选项选了两个', [flatWhite([{ group: 'Size', choice: 'Large' }, { group: 'Size', choice: 'Regular' }])], /only one/);
  rejects('不存在的选项', [flatWhite([{ group: 'Size', choice: 'Huge' }])], /Invalid option/);
  rejects('备注太长', [{ itemId: 'lamington', quantity: 1, note: 'x'.repeat(141) }], /too long/);
});

describe('餐厅当地时间', () => {
  it('UTC 周六下午 2 点，墨尔本已经是周日凌晨', () => {
    const t = new Date('2026-12-12T14:00:00Z');
    assert.equal(localWeekday('Australia/Melbourne', t), 0);
    assert.equal(localDate('Australia/Melbourne', t), '2026-12-13');
  });
});
