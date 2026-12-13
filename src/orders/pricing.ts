import type { MenuItemRecord, OrderLine, RestaurantRecord } from '../shared/types.ts';

/** 顾客传来的一行：只信菜品 ID、数量、选了什么，不信任何价格。 */
export interface CartLineInput {
  readonly itemId: string;
  readonly quantity: number;
  readonly options?: readonly { readonly group: string; readonly choice: string }[];
  readonly note?: string;
}

export const MAX_QUANTITY = 20;
export const MAX_LINES = 30;
export const MAX_NOTE_LENGTH = 140;

export class PricingError extends Error {
  override readonly name = 'PricingError';
}

export interface PricedOrder {
  readonly lines: OrderLine[];
  readonly subtotalCents: number;
  readonly surchargeCents: number;
  readonly surchargeLabel?: string;
  readonly totalCents: number;
  readonly gstCents: number;
}

/**
 * 按服务器上的菜单重新算价。前端显示的价格只是参考，以这里为准。
 * 金额全部用整数「分」，避免 0.1 + 0.2 这种小数误差。
 */
export function priceCart(
  restaurant: RestaurantRecord,
  menu: readonly MenuItemRecord[],
  cart: readonly CartLineInput[],
  now: Date,
): PricedOrder {
  if (!Array.isArray(cart) || cart.length === 0) throw new PricingError('Your cart is empty');
  if (cart.length > MAX_LINES) throw new PricingError('Too many items in one order');

  const byId = new Map(menu.map((m) => [m.itemId, m]));
  const lines = cart.map((input) => priceLine(byId, input));

  const subtotalCents = lines.reduce((sum, l) => sum + l.lineTotalCents, 0);
  const surcharge = surchargeFor(restaurant, now);
  const surchargeCents = Math.round((subtotalCents * surcharge.percent) / 100);
  const totalCents = subtotalCents + surchargeCents;

  return {
    lines,
    subtotalCents,
    surchargeCents,
    ...(surcharge.label ? { surchargeLabel: surcharge.label } : {}),
    totalCents,
    // 澳洲价格含 10% GST：含税价里的 GST = 总价 ÷ 11。
    gstCents: Math.round(totalCents / 11),
  };
}

function priceLine(byId: Map<string, MenuItemRecord>, input: CartLineInput): OrderLine {
  const item = byId.get(String(input?.itemId));
  if (!item) throw new PricingError('An item in your cart is no longer on the menu');
  if (item.soldOut) throw new PricingError(`Sorry, ${item.name} is sold out`);

  const quantity = input.quantity;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
    throw new PricingError(`Quantity for ${item.name} must be between 1 and ${MAX_QUANTITY}`);
  }

  const chosen = input.options ?? [];
  if (!Array.isArray(chosen)) throw new PricingError('Invalid options');
  const options: OrderLine['options'][number][] = [];

  for (const pick of chosen) {
    const group = item.options.find((g) => g.name === pick?.group);
    const choice = group?.choices.find((c) => c.name === pick?.choice);
    if (!group || !choice) throw new PricingError(`Invalid option for ${item.name}`);
    if (options.some((o) => o.group === group.name && o.choice === choice.name)) {
      throw new PricingError(`Duplicate option for ${item.name}`);
    }
    options.push({ group: group.name, choice: choice.name, priceDeltaCents: choice.priceDeltaCents });
  }

  for (const group of item.options) {
    const count = options.filter((o) => o.group === group.name).length;
    if (group.required && count === 0) throw new PricingError(`Please choose ${group.name} for ${item.name}`);
    if (!group.multiple && count > 1) throw new PricingError(`Choose only one ${group.name} for ${item.name}`);
  }

  const note = typeof input.note === 'string' ? input.note.trim() : '';
  if (note.length > MAX_NOTE_LENGTH) throw new PricingError(`Note is too long (max ${MAX_NOTE_LENGTH})`);

  const unitPriceCents = item.priceCents + options.reduce((s, o) => s + o.priceDeltaCents, 0);
  return {
    itemId: item.itemId,
    name: item.name,
    quantity,
    options,
    unitPriceCents,
    lineTotalCents: unitPriceCents * quantity,
    ...(note ? { note } : {}),
  };
}

/** 餐厅当地是星期几（0 = 周日）。服务器在 UTC，所以要按餐厅时区换算。 */
export function localWeekday(timezone: string, now: Date): number {
  const name = new Intl.DateTimeFormat('en-AU', { timeZone: timezone, weekday: 'short' }).format(now);
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(name);
}

/** 餐厅当地日期 YYYY-MM-DD。 */
export function localDate(timezone: string, now: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(now);
}

export function surchargeFor(restaurant: RestaurantRecord, now: Date): { percent: number; label?: string } {
  const pct = restaurant.sundaySurchargePercent ?? 0;
  if (pct > 0 && localWeekday(restaurant.timezone, now) === 0) {
    return { percent: pct, label: `Sunday surcharge ${pct}%` };
  }
  return { percent: 0 };
}
