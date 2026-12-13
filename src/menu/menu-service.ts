import type { MenuItemRecord, MenuOptionGroup, RestaurantRecord, TableRecord } from '../shared/types.ts';

/** 菜单接口要读的三样东西。真实环境由 DynamoDB 提供，测试里用假的。 */
export interface MenuRepository {
  findTableByToken(token: string): Promise<TableRecord | undefined>;
  getRestaurant(restaurantId: string): Promise<RestaurantRecord | undefined>;
  listMenuItems(restaurantId: string): Promise<MenuItemRecord[]>;
}

export interface MenuResponse {
  readonly restaurant: { readonly id: string; readonly name: string; readonly currency: string };
  readonly table: { readonly number: string };
  readonly categories: readonly {
    readonly name: string;
    readonly items: readonly {
      readonly id: string;
      readonly name: string;
      readonly description: string;
      readonly priceCents: number;
      readonly allergens: readonly string[];
      readonly options: readonly MenuOptionGroup[];
      readonly soldOut: boolean;
      /** S3 里的照片路径；接口返回前会换成能直接显示的链接。 */
      readonly imageKey?: string;
    }[];
  }[];
}

export type MenuResult =
  | { readonly ok: true; readonly menu: MenuResponse }
  | { readonly ok: false; readonly status: 400 | 404; readonly message: string };

/** 桌码令牌只允许字母、数字、- 和 _，挡掉乱七八糟的输入。 */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

export function isValidToken(token: string): boolean {
  return TOKEN_PATTERN.test(token);
}

/**
 * 扫码后的核心逻辑：令牌 → 哪家餐厅哪张桌 → 这家餐厅的菜单（按分类排好）。
 */
export async function getMenuForToken(repo: MenuRepository, token: string): Promise<MenuResult> {
  if (!isValidToken(token)) {
    return { ok: false, status: 400, message: 'Invalid table code' };
  }

  const table = await repo.findTableByToken(token);
  if (!table) {
    return { ok: false, status: 404, message: 'Table not found' };
  }

  const [restaurant, items] = await Promise.all([
    repo.getRestaurant(table.restaurantId),
    repo.listMenuItems(table.restaurantId),
  ]);
  if (!restaurant) {
    return { ok: false, status: 404, message: 'Restaurant not found' };
  }

  return {
    ok: true,
    menu: {
      restaurant: { id: restaurant.restaurantId, name: restaurant.name, currency: restaurant.currency },
      table: { number: table.tableNumber },
      categories: groupByCategory(restaurant.categories, items),
    },
  };
}

/** 按餐厅设定的分类顺序分组；没在列表里的分类排在最后，每组内按 sortOrder 排。 */
export function groupByCategory(
  categoryOrder: readonly string[],
  items: readonly MenuItemRecord[],
): MenuResponse['categories'] {
  const names = [...categoryOrder];
  for (const i of items) if (!names.includes(i.category)) names.push(i.category);

  return names
    .map((name) => ({
      name,
      items: items
        .filter((i) => i.category === name)
        .toSorted((a, b) => a.sortOrder - b.sortOrder)
        .map((i) => ({
          id: i.itemId,
          name: i.name,
          description: i.description,
          priceCents: i.priceCents,
          allergens: i.allergens,
          options: i.options,
          soldOut: i.soldOut,
          ...(i.imageKey ? { imageKey: i.imageKey } : {}),
        })),
    }))
    .filter((c) => c.items.length > 0);
}
