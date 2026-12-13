/** 存在 DynamoDB 里的几种记录长什么样（只列业务字段，键在 keys.ts）。 */

export interface RestaurantRecord {
  readonly restaurantId: string;
  readonly name: string;
  readonly timezone: string;
  readonly currency: 'AUD';
  /** 分类按这个顺序显示。 */
  readonly categories: readonly string[];
  /** 周日附加费百分比（澳洲很多餐厅周日加 10%）。0 表示不收。 */
  readonly sundaySurchargePercent: number;
}

export interface TableRecord {
  readonly restaurantId: string;
  readonly tableNumber: string;
  readonly qrToken: string;
}

export interface MenuOptionGroup {
  /** 比如「Milk」。 */
  readonly name: string;
  readonly required: boolean;
  /** true = 可以多选（比如加料），否则最多选一个。 */
  readonly multiple?: boolean;
  readonly choices: readonly { readonly name: string; readonly priceDeltaCents: number }[];
}

export interface MenuItemRecord {
  readonly restaurantId: string;
  readonly itemId: string;
  readonly category: string;
  readonly name: string;
  readonly description: string;
  /** 含 GST 的价格，单位是「分」，永远是整数。 */
  readonly priceCents: number;
  readonly allergens: readonly string[];
  readonly options: readonly MenuOptionGroup[];
  readonly soldOut: boolean;
  /** 同一分类里的显示顺序，小的在前。 */
  readonly sortOrder: number;
  /** 缩好的菜品照片在 S3 里的路径（第 5 步）；没传照片就没有。 */
  readonly imageKey?: string;
}

/**
 * 订单状态：
 * PENDING_PAYMENT 等付款 → PAID 已付款（顾客看到 Received）→ PREPARING 制作中 → READY 已出餐。
 * 付款失败的单停在 PAYMENT_FAILED。
 */
export const ORDER_STATUSES = ['PENDING_PAYMENT', 'PAYMENT_FAILED', 'PAID', 'PREPARING', 'READY'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export interface OrderLine {
  readonly itemId: string;
  /** 下单那一刻的菜名和价格快照，之后菜单改价也不影响这张单。 */
  readonly name: string;
  readonly quantity: number;
  readonly options: readonly { readonly group: string; readonly choice: string; readonly priceDeltaCents: number }[];
  readonly unitPriceCents: number;
  readonly lineTotalCents: number;
  readonly note?: string;
}

export interface OrderRecord {
  readonly orderId: string;
  /** 给人看的短单号，比如 7KQ2。 */
  readonly code: string;
  readonly restaurantId: string;
  readonly tableNumber: string;
  readonly lines: readonly OrderLine[];
  readonly subtotalCents: number;
  readonly surchargeCents: number;
  readonly surchargeLabel?: string;
  readonly totalCents: number;
  /** 总价里包含的 GST（总价 ÷ 11）。 */
  readonly gstCents: number;
  readonly status: OrderStatus;
  /** 餐厅当地日期 YYYY-MM-DD，后厨按天查单用。 */
  readonly businessDate: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly paymentIntentId?: string;
  /** 当前这次 Stripe 付款页（Checkout Session）的 ID。 */
  readonly checkoutSessionId?: string;
}
