import type { ConnectionRole } from '../shared/keys.ts';
import type { OrderRecord, TableRecord } from '../shared/types.ts';

export interface ConnectDeps {
  /** 验证员工登录令牌，返回这个员工所属的餐厅 ID；无效返回 undefined。 */
  verifyStaffToken(token: string): Promise<string | undefined>;
  findTableByToken(token: string): Promise<TableRecord | undefined>;
  getOrder(orderId: string): Promise<OrderRecord | undefined>;
}

export type ConnectDecision =
  | { readonly ok: true; readonly role: ConnectionRole; readonly restaurantId: string; readonly orderId?: string }
  | { readonly ok: false; readonly status: 400 | 401 | 404 };

/**
 * WebSocket 连上来时决定「你是谁、该收到哪些推送」。网址参数三选一：
 * - `?role=kitchen&token=<员工令牌>`：后厨，收到这家餐厅所有订单变化和卖完通知
 * - `?t=<桌码令牌>`：顾客在看菜单，收到卖完通知
 * - `?orderId=<订单ID>`：顾客在看订单，收到这张单的状态变化（也收卖完通知，无害）
 */
export async function decideConnection(
  query: Record<string, string | undefined>,
  deps: ConnectDeps,
): Promise<ConnectDecision> {
  if (query['role'] === 'kitchen') {
    const token = query['token'];
    if (!token) return { ok: false, status: 401 };
    const restaurantId = await deps.verifyStaffToken(token);
    return restaurantId ? { ok: true, role: 'kitchen', restaurantId } : { ok: false, status: 401 };
  }

  const orderId = query['orderId'];
  if (orderId) {
    if (!/^[a-f0-9-]{36}$/.test(orderId)) return { ok: false, status: 400 };
    const order = await deps.getOrder(orderId);
    return order ? { ok: true, role: 'customer', restaurantId: order.restaurantId, orderId } : { ok: false, status: 404 };
  }

  const tableToken = query['t'];
  if (tableToken) {
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(tableToken)) return { ok: false, status: 400 };
    const table = await deps.findTableByToken(tableToken);
    return table ? { ok: true, role: 'customer', restaurantId: table.restaurantId } : { ok: false, status: 404 };
  }

  return { ok: false, status: 400 };
}
