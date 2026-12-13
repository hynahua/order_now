// 第 5 步：后台改菜单。员工登录后可以加菜、改名字和价格、删菜、给菜传照片。
import { ALLOWED_PHOTO_TYPES, uploadKey } from '../shared/media.ts';
import type { MenuItemRecord, RestaurantRecord } from '../shared/types.ts';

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
  const sameCategory = items.filter((i) => i.category === category);
  const item: MenuItemRecord = {
    restaurantId,
    itemId: newItemId(input.value.name, items.map((i) => i.itemId)),
    category,
    sortOrder: Math.max(0, ...sameCategory.map((i) => i.sortOrder)) + 1, // 排在这个分类最后
    allergens: [],
    options: [],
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
  const item = (await repo.listMenuItems(restaurantId)).find((i) => i.itemId === itemId);
  if (!item) return { ok: false, status: 404, message: 'Item not found' };
  const updated = { ...item, ...input.value };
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
    return bad('Please choose a JPEG, PNG or WebP photo');
  }
  const item = (await repo.listMenuItems(restaurantId)).find((i) => i.itemId === itemId);
  if (!item) return { ok: false, status: 404, message: 'Item not found' };
  return { ok: true, value: { key: uploadKey(restaurantId, itemId, uploadId), contentType } };
}

function bad(message: string): AdminResult<never> {
  return { ok: false, status: 400, message };
}
