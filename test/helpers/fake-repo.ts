import { DEMO_MENU, DEMO_RESTAURANT, DEMO_TABLES } from '../../infra/seed/demo-restaurant.ts';
import type { OrderRepository } from '../../src/orders/order-service.ts';
import type { MenuItemRecord, OrderRecord } from '../../src/shared/types.ts';

/** 内存里的假数据库，行为和 DynamoDB 版一致（幂等键只建一次单）。 */
export function fakeOrderRepo(menu: MenuItemRecord[] = [...DEMO_MENU]) {
  const orders = new Map<string, OrderRecord>();
  const idem = new Map<string, string>();
  const repo: OrderRepository = {
    findTableByToken: async (token) => DEMO_TABLES.find((t) => t.qrToken === token),
    getRestaurant: async (id) => (id === DEMO_RESTAURANT.restaurantId ? DEMO_RESTAURANT : undefined),
    listMenuItems: async () => menu,
    getOrder: async (id) => orders.get(id),
    createOrderOnce: async (order, key) => {
      const prior = idem.get(key);
      if (prior) return { created: false, order: orders.get(prior)! };
      idem.set(key, order.orderId);
      orders.set(order.orderId, order);
      return { created: true, order };
    },
  };
  return { repo, orders, menu };
}

export const TABLE_1 = DEMO_TABLES[0]!;
