import { randomUUID } from 'node:crypto';
import type { MenuRepository } from '../menu/menu-service.ts';
import { isValidToken } from '../menu/menu-service.ts';
import type { OrderRecord, OrderStatus } from '../shared/types.ts';
import { PricingError, localDate, priceCart } from './pricing.ts';
import type { CartLineInput } from './pricing.ts';

export interface OrderRepository extends MenuRepository {
  /**
   * 只在这个幂等键第一次出现时建单；键已经用过就返回原来那张单。
   * 实现上是一个 DynamoDB 事务：同时写「幂等记录」和「订单」，幂等记录已存在则整个事务失败。
   */
  createOrderOnce(order: OrderRecord, idempotencyKey: string): Promise<{ created: boolean; order: OrderRecord }>;
  getOrder(orderId: string): Promise<OrderRecord | undefined>;
}

export interface CreateOrderInput {
  readonly tableToken: string;
  readonly idempotencyKey: string;
  readonly items: readonly CartLineInput[];
}

export type ServiceResult<T> =
  | { readonly ok: true; readonly status: 200 | 201; readonly value: T }
  | { readonly ok: false; readonly status: 400 | 404 | 409; readonly message: string };

const IDEMPOTENCY_KEY = /^[A-Za-z0-9-]{16,64}$/;
const ORDER_ID = /^[a-f0-9-]{36}$/;

export interface CreateOrderOptions {
  readonly now?: Date;
  readonly newId?: () => string;
  /** 接上 Stripe 之后新单先等付款；没接时直接算已付款，后厨马上能看到。 */
  readonly initialStatus?: OrderStatus;
}

export async function createOrder(
  repo: OrderRepository,
  input: CreateOrderInput,
  opts: CreateOrderOptions = {},
): Promise<ServiceResult<OrderRecord>> {
  if (!input || typeof input !== 'object') return bad('Invalid request');
  if (typeof input.tableToken !== 'string' || !isValidToken(input.tableToken)) return bad('Invalid table code');
  if (typeof input.idempotencyKey !== 'string' || !IDEMPOTENCY_KEY.test(input.idempotencyKey)) {
    return bad('Invalid idempotency key');
  }

  const table = await repo.findTableByToken(input.tableToken);
  if (!table) return { ok: false, status: 404, message: 'Table not found' };

  const [restaurant, menu] = await Promise.all([
    repo.getRestaurant(table.restaurantId),
    repo.listMenuItems(table.restaurantId),
  ]);
  if (!restaurant) return { ok: false, status: 404, message: 'Restaurant not found' };

  const now = opts.now ?? new Date();
  let priced;
  try {
    priced = priceCart(restaurant, menu, input.items, now);
  } catch (err) {
    if (err instanceof PricingError) return { ok: false, status: 409, message: err.message };
    throw err;
  }

  const orderId = (opts.newId ?? randomUUID)();
  const createdAt = now.toISOString();
  const order: OrderRecord = {
    orderId,
    code: orderId.replace(/-/g, '').slice(-4).toUpperCase(),
    restaurantId: restaurant.restaurantId,
    tableNumber: table.tableNumber,
    ...priced,
    status: opts.initialStatus ?? 'PAID',
    businessDate: localDate(restaurant.timezone, now),
    createdAt,
    updatedAt: createdAt,
  };

  const result = await repo.createOrderOnce(order, input.idempotencyKey);
  return { ok: true, status: result.created ? 201 : 200, value: result.order };
}

export async function getOrder(repo: OrderRepository, orderId: string): Promise<ServiceResult<OrderRecord>> {
  if (!ORDER_ID.test(orderId)) return bad('Invalid order id');
  const order = await repo.getOrder(orderId);
  return order ? { ok: true, status: 200, value: order } : { ok: false, status: 404, message: 'Order not found' };
}

/** 给顾客看的订单：去掉内部字段。 */
export function publicOrder(order: OrderRecord) {
  const { paymentIntentId: _pi, checkoutSessionId: _cs, ...rest } = order;
  return rest;
}

function bad(message: string): ServiceResult<never> {
  return { ok: false, status: 400, message };
}
