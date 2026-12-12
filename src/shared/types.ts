/** 存在 DynamoDB 里的几种记录长什么样（只列业务字段，键在 keys.ts）。 */

export interface RestaurantRecord {
  readonly restaurantId: string;
  readonly name: string;
  readonly timezone: string;
  readonly currency: 'AUD';
  /** 分类按这个顺序显示。 */
  readonly categories: readonly string[];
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
}
