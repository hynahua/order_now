// 第 7 步：AI 菜单导入。员工拍一张纸质菜单 → Claude 读成菜品草稿 → 员工检查、修改后再加进菜单。
// 这里只放「不碰网络」的规则，方便测试：照片路径、要 Claude 按什么格式回答、怎么清洗它的回答。
import { parseItemInput } from './menu-admin.ts';

export const IMPORT_PREFIX = 'imports/';
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** imports/<餐厅>/<导入编号>.jpg */
export const importKey = (restaurantId: string, importId: string) => `${IMPORT_PREFIX}${restaurantId}/${importId}.jpg`;

export function parseImportKey(key: string): { restaurantId: string; importId: string } | undefined {
  const m = /^imports\/([^/]+)\/([^/]+)\.jpg$/.exec(key);
  if (!m || !ID.test(m[1]!) || !ID.test(m[2]!)) return undefined;
  return { restaurantId: m[1]!, importId: m[2]! };
}

export const isImportId = (id: string) => ID.test(id);

export interface DraftItem {
  readonly category: string;
  readonly name: string;
  readonly description: string;
  readonly priceCents: number;
}

export type ImportDraft =
  | { readonly status: 'DONE'; readonly items: readonly DraftItem[]; readonly skipped: number }
  | { readonly status: 'FAILED'; readonly message: string };

/** 要 Claude 严格按这个格式回答（结构化输出），我们就不用去猜它的文字。 */
export const MENU_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Dish name as printed' },
          description: { type: 'string', description: 'Short description as printed, or empty string' },
          price: { type: 'string', description: 'Price as printed, e.g. "5.20" or "$22". Empty string if none.' },
          category: { type: 'string', description: 'One of the allowed categories' },
        },
        required: ['name', 'description', 'price', 'category'],
        additionalProperties: false,
      },
    },
  },
  required: ['items'],
  additionalProperties: false,
} as const;

export function buildPrompt(categories: readonly string[]): string {
  return [
    'This is a photo of a paper menu from an Australian café or restaurant.',
    'List every dish or drink you can read on it.',
    `Put each one in the closest of these categories: ${categories.join(', ')}.`,
    'Copy names, descriptions and prices exactly as printed. Prices are in AUD.',
    'If an item has several sizes or prices, use the first (smallest) price.',
    'Skip headings, opening hours, surcharge notes and anything that is not an item to order.',
    'If the photo is not a menu, return an empty list.',
  ].join('\n');
}

const MAX_ITEMS = 60;

/** "$5.20" / "5.2" / "22" → 分；读不出来就 undefined。 */
export function parsePrice(text: string): number | undefined {
  const m = /(\d{1,4})(?:[.,](\d{1,2}))?/.exec(text.replace(/\s/g, ''));
  if (!m) return undefined;
  const cents = Number(m[1]) * 100 + Number((m[2] ?? '0').padEnd(2, '0'));
  return Number.isInteger(cents) ? cents : undefined;
}

/**
 * Claude 的回答不能直接信：分类要落在已有分类里，价格要读得出来，名字长度要合规。
 * 过不了检查的就跳过，并告诉员工跳过了几条。
 */
export function cleanDraft(raw: unknown, categories: readonly string[]): ImportDraft {
  const list = (raw as { items?: unknown } | undefined)?.items;
  if (!Array.isArray(list) || categories.length === 0) return { status: 'DONE', items: [], skipped: 0 };
  const items: DraftItem[] = [];
  let skipped = 0;
  for (const entry of list.slice(0, MAX_ITEMS)) {
    const e = (entry ?? {}) as Record<string, unknown>;
    const priceCents = parsePrice(String(e['price'] ?? ''));
    const parsed = parseItemInput({
      name: String(e['name'] ?? ''),
      description: String(e['description'] ?? '').slice(0, 300),
      priceCents,
    });
    if (!parsed.ok) {
      skipped++;
      continue;
    }
    const wanted = String(e['category'] ?? '').trim().toLowerCase();
    const category = categories.find((c) => c.toLowerCase() === wanted) ?? categories[0]!;
    items.push({ category, ...parsed.value });
  }
  skipped += Math.max(0, list.length - MAX_ITEMS);
  return { status: 'DONE', items, skipped };
}
