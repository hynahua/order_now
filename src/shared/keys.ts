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
