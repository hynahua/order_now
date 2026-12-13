/**
 * DynamoDB 单表的「门牌号」规则。
 * 所有地方都从这里拼主键，别在别处手写 `R#...`，改规则只改这一处。
 */

export const restaurantPk = (restaurantId: string) => `R#${restaurantId}`;
export const RESTAURANT_META_SK = 'META';

export const tableSk = (tableNumber: string) => `TABLE#${tableNumber}`;
export const qrGsi1Pk = (token: string) => `QR#${token}`;

export const ITEM_SK_PREFIX = 'ITEM#';
export const itemSk = (category: string, itemId: string) => `${ITEM_SK_PREFIX}${category}#${itemId}`;

/** 从 `R#demo` 里取出 `demo`。 */
export function restaurantIdFromPk(pk: string): string {
  if (!pk.startsWith('R#')) throw new Error(`不是餐厅主键：${pk}`);
  return pk.slice(2);
}

export const orderPk = (orderId: string) => `ORDER#${orderId}`;
export const ORDER_META_SK = 'META';
export const idempotencyPk = (key: string) => `IDEMP#${key}`;

/** GSI2：后厨按「餐厅 + 日期」查当天的单，SK 以状态开头方便只查某种状态。 */
export const ordersByDayGsi2Pk = (restaurantId: string, businessDate: string) => `R#${restaurantId}#${businessDate}`;
export const ordersByDayGsi2Sk = (status: string, createdAt: string) => `${status}#${createdAt}`;

/** WebSocket 连接：挂在餐厅分区下，角色是 kitchen 或 customer。 */
export type ConnectionRole = 'kitchen' | 'customer';
export const connectionSkPrefix = (role: ConnectionRole) => `CONN#${role}#`;
export const connectionSk = (role: ConnectionRole, connectionId: string) => `${connectionSkPrefix(role)}${connectionId}`;
export const connectionGsi1Pk = (connectionId: string) => `CONN#${connectionId}`;

/** 第 7 步：AI 菜单导入的草稿，挂在餐厅分区下，一天后自动删掉。 */
export const importSk = (importId: string) => `IMPORT#${importId}`;
