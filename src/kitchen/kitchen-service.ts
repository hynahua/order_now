import { localDate } from '../orders/pricing.ts';
import type { Notifier } from '../shared/notify.ts';
import type { MenuItemRecord, OrderRecord, OrderStatus, RestaurantRecord } from '../shared/types.ts';

export interface KitchenRepository {
  getRestaurant(restaurantId: string): Promise<RestaurantRecord | undefined>;
  listMenuItems(restaurantId: string): Promise<MenuItemRecord[]>;
  getOrder(orderId: string): Promise<OrderRecord | undefined>;
  listOrdersForDay(restaurantId: string, businessDate: string): Promise<OrderRecord[]>;
  /** 只有当前状态还是 from 时才改（防止两台平板同时点）。改成功返回新订单，否则 undefined。 */
  updateOrderStatus(order: OrderRecord, from: OrderStatus, to: OrderStatus, now: Date): Promise<OrderRecord | undefined>;
  setSoldOut(item: MenuItemRecord, soldOut: boolean): Promise<void>;
}

export type KitchenResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly status: 400 | 404 | 409; readonly message: string };

/** 后厨能做的状态推进：已付款 → 制作中 → 已出餐。 */
export const NEXT_STATUS: Partial<Record<OrderStatus, OrderStatus>> = {
  PAID: 'PREPARING',
  PREPARING: 'READY',
};

/** 后厨看到的单：今天的、已付款之后的（没付款的单不进后厨）。 */
export const KITCHEN_VISIBLE: readonly OrderStatus[] = ['PAID', 'PREPARING', 'READY'];

export async function listKitchenOrders(
  repo: KitchenRepository,
  restaurantId: string,
  now = new Date(),
): Promise<KitchenResult<OrderRecord[]>> {
  const restaurant = await repo.getRestaurant(restaurantId);
  if (!restaurant) return { ok: false, status: 404, message: 'Restaurant not found' };
  const orders = await repo.listOrdersForDay(restaurantId, localDate(restaurant.timezone, now));
  return {
    ok: true,
    value: orders.filter((o) => KITCHEN_VISIBLE.includes(o.status)).toSorted((a, b) => a.createdAt.localeCompare(b.createdAt)),
  };
}

export async function advanceOrder(
  repo: KitchenRepository,
  notifier: Notifier,
  restaurantId: string,
  orderId: string,
  to: unknown,
  now = new Date(),
): Promise<KitchenResult<OrderRecord>> {
  const order = await repo.getOrder(orderId);
  if (!order || order.restaurantId !== restaurantId) return { ok: false, status: 404, message: 'Order not found' };
  if (NEXT_STATUS[order.status] !== to) {
    return { ok: false, status: 409, message: `Cannot change ${order.status} to ${String(to)}` };
  }
  const updated = await repo.updateOrderStatus(order, order.status, to as OrderStatus, now);
  if (!updated) return { ok: false, status: 409, message: 'Order was changed by someone else. Refresh and try again.' };
  await notifier.orderChanged(updated);
  return { ok: true, value: updated };
}

export async function setItemSoldOut(
  repo: KitchenRepository,
  notifier: Notifier,
  restaurantId: string,
  itemId: string,
  soldOut: unknown,
): Promise<KitchenResult<MenuItemRecord>> {
  if (typeof soldOut !== 'boolean') return { ok: false, status: 400, message: 'soldOut must be true or false' };
  const item = (await repo.listMenuItems(restaurantId)).find((i) => i.itemId === itemId);
  if (!item) return { ok: false, status: 404, message: 'Item not found' };
  await repo.setSoldOut(item, soldOut);
  await notifier.menuItemChanged(restaurantId, itemId, soldOut);
  return { ok: true, value: { ...item, soldOut } };
}
