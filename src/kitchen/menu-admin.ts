// 第 5 步：后台改菜单。员工登录后可以加菜、改名字和价格、删菜、给菜传照片。
import { ALLOWED_PHOTO_TYPES, uploadKey } from '../shared/media.ts';
import type { MenuItemRecord, MenuOptionGroup, RestaurantRecord } from '../shared/types.ts';

export interface MenuAdminRepository {
  getRestaurant(restaurantId: string): Promise<RestaurantRecord | undefined>;
  listMenuItems(restaurantId: string): Promise<MenuItemRecord[]>;
  /** 新建或整条覆盖一道菜。 */
  putMenuItem(item: MenuItemRecord): Promise<void>;
  deleteMenuItem(item: MenuItemRecord): Promise<void>;
}

export type AdminResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly status: 400 | 404; readonly message: string };

/** 员工在表单里能改的字段。分类决定菜存在哪个位置，建好后就不改了。 */
export interface ItemInput {
  readonly name: string;
  readonly description: string;
  readonly priceCents: number;
}

const MAX_PRICE_CENTS = 100_000; // 1000 澳元，防止手滑多打几个 0

export function parseItemInput(body: unknown): AdminResult<ItemInput> {
  const b = (body ?? {}) as Record<string, unknown>;
  const name = typeof b['name'] === 'string' ? b['name'].trim() : '';
  const description = typeof b['description'] === 'string' ? b['description'].trim() : '';
  const price = b['priceCents'];
  if (name.length < 1 || name.length > 60) return bad('Name must be 1 to 60 characters');
  if (description.length > 300) return bad('Description must be at most 300 characters');
  if (typeof price !== 'number' || !Number.isInteger(price) || price < 0 || price > MAX_PRICE_CENTS) {
    return bad('Price must be between $0.00 and $1000.00');
  }
  return { ok: true, value: { name, description, priceCents: price } };
}

/** 菜品 ID 用名字生成，比如 "Iced Latte" → iced-latte；重名就加 -2、-3。 */
export function newItemId(name: string, existing: readonly string[]): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'item';
  let id = base;
  for (let n = 2; existing.includes(id); n++) id = `${base}-${n}`;
  return id;
}

export async function createMenuItem(
  repo: MenuAdminRepository,
  restaurantId: string,
  body: unknown,
): Promise<AdminResult<MenuItemRecord>> {
  const input = parseItemInput(body);
  if (!input.ok) return input;
  const category = (body as Record<string, unknown> | undefined)?.['category'];
  const [restaurant, items] = await Promise.all([repo.getRestaurant(restaurantId), repo.listMenuItems(restaurantId)]);
  if (!restaurant) return { ok: false, status: 404, message: 'Restaurant not found' };
  if (typeof category !== 'string' || !restaurant.categories.includes(category)) return bad('Pick one of the menu categories');
  const options = pickOptionGroups(optionLibrary(items), body);
  if (!options.ok) return options;
  const sameCategory = items.filter((i) => i.category === category);
  const item: MenuItemRecord = {
    restaurantId,
    itemId: newItemId(input.value.name, items.map((i) => i.itemId)),
    category,
    sortOrder: Math.max(0, ...sameCategory.map((i) => i.sortOrder)) + 1, // 排在这个分类最后
    allergens: [],
    options: options.value ?? [],
    soldOut: false,
    ...input.value,
  };
  await repo.putMenuItem(item);
  return { ok: true, value: item };
}

export async function updateMenuItem(
  repo: MenuAdminRepository,
  restaurantId: string,
  itemId: string,
  body: unknown,
): Promise<AdminResult<MenuItemRecord>> {
  const input = parseItemInput(body);
  if (!input.ok) return input;
  const items = await repo.listMenuItems(restaurantId);
  const item = items.find((i) => i.itemId === itemId);
  if (!item) return { ok: false, status: 404, message: 'Item not found' };
  const options = pickOptionGroups(optionLibrary(items), body);
  if (!options.ok) return options;
  const updated = { ...item, ...input.value, ...(options.value ? { options: options.value } : {}) };
  await repo.putMenuItem(updated);
  return { ok: true, value: updated };
}

export async function deleteMenuItem(
  repo: MenuAdminRepository,
  restaurantId: string,
  itemId: string,
): Promise<AdminResult<{ readonly itemId: string }>> {
  const item = (await repo.listMenuItems(restaurantId)).find((i) => i.itemId === itemId);
  if (!item) return { ok: false, status: 404, message: 'Item not found' };
  // 已经下过的单存的是「菜品快照」，删菜不影响历史订单。
  await repo.deleteMenuItem(item);
  return { ok: true, value: { itemId } };
}

/**
 * 传照片第一步：检查这道菜存在、格式允许，然后给出一个 S3 路径。
 * 真正的「上传许可」（预签名链接）由 handler 生成：网页拿着它把照片直接传给 S3，不经过我们的 Lambda。
 */
export async function preparePhotoUpload(
  repo: MenuAdminRepository,
  restaurantId: string,
  itemId: string,
  contentType: unknown,
  uploadId: string,
): Promise<AdminResult<{ readonly key: string; readonly contentType: string }>> {
  if (typeof contentType !== 'string' || !(ALLOWED_PHOTO_TYPES as readonly string[]).includes(contentType)) {
    return bad('Please choose a JPEG or PNG photo');
  }
  const item = (await repo.listMenuItems(restaurantId)).find((i) => i.itemId === itemId);
  if (!item) return { ok: false, status: 404, message: 'Item not found' };
  return { ok: true, value: { key: uploadKey(restaurantId, itemId, uploadId), contentType } };
}

/**
 * 「选项库」：菜单里现有菜品用到的所有选项组（Size、Milk…），按名字去重，先出现的为准。
 * 员工给菜加选项时只能从这里勾，不用每次重新填牛奶有哪几种、加多少钱。
 */
export function optionLibrary(items: readonly MenuItemRecord[]): MenuOptionGroup[] {
  const byName = new Map<string, MenuOptionGroup>();
  for (const item of items) for (const g of item.options) if (!byName.has(g.name)) byName.set(g.name, g);
  return [...byName.values()];
}

/**
 * 把表单里勾选的选项组名字换成完整的选项组。没传 optionGroups 就返回 undefined（表示不改）。
 * 顺序跟选项库一致（Size 在 Milk 前面），不跟勾选顺序走。
 */
export function pickOptionGroups(
  library: readonly MenuOptionGroup[],
  body: unknown,
): AdminResult<MenuOptionGroup[] | undefined> {
  const raw = (body as Record<string, unknown> | undefined)?.['optionGroups'];
  if (raw === undefined) return { ok: true, value: undefined };
  if (!Array.isArray(raw) || !raw.every((n) => typeof n === 'string')) return bad('optionGroups must be a list of names');
  const unknown = raw.filter((n) => !library.some((g) => g.name === n));
  if (unknown.length > 0) return bad(`Unknown option group: ${unknown.join(', ')}`);
  return { ok: true, value: library.filter((g) => raw.includes(g.name)) };
}

function bad(message: string): AdminResult<never> {
  return { ok: false, status: 400, message };
}
