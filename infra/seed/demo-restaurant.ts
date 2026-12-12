import {
  RESTAURANT_META_SK,
  itemSk,
  qrGsi1Pk,
  restaurantPk,
  tableSk,
} from '../../src/shared/keys.ts';
import type { MenuItemRecord, RestaurantRecord, TableRecord } from '../../src/shared/types.ts';

/**
 * 虚构的示范餐厅。部署时 CDK 会把这些写进 DynamoDB（见 order-now-stack.ts 里的 SeedDemoData）。
 * 想改菜单：改这里，再部署一次。
 *
 * 桌码令牌是随机生成后固定写在这里的，这样每次部署二维码都不变，打印一次就够。
 */
export const DEMO_RESTAURANT: RestaurantRecord = {
  restaurantId: 'demo',
  name: 'Little Laneway Café',
  timezone: 'Australia/Melbourne',
  currency: 'AUD',
  categories: ['Coffee', 'Breakfast', 'Lunch', 'Sweets'],
  sundaySurchargePercent: 10,
};

export const DEMO_TABLES: readonly TableRecord[] = [
  { restaurantId: 'demo', tableNumber: '1', qrToken: 'ILxztLUlR_LKrVgo' },
  { restaurantId: 'demo', tableNumber: '2', qrToken: 'VHD-o4tzHlLRz5MU' },
  { restaurantId: 'demo', tableNumber: '3', qrToken: '-aQ5sODJMSvpWaRO' },
  { restaurantId: 'demo', tableNumber: '4', qrToken: 'b7NHya2QW0QNIql1' },
  { restaurantId: 'demo', tableNumber: '5', qrToken: '2dom4PoJXV-xWKtZ' },
];

const milk = {
  name: 'Milk',
  required: false,
  choices: [
    { name: 'Full cream', priceDeltaCents: 0 },
    { name: 'Skim', priceDeltaCents: 0 },
    { name: 'Oat', priceDeltaCents: 80 },
    { name: 'Almond', priceDeltaCents: 80 },
  ],
} as const;

const size = {
  name: 'Size',
  required: true,
  choices: [
    { name: 'Regular', priceDeltaCents: 0 },
    { name: 'Large', priceDeltaCents: 100 },
  ],
} as const;

function item(
  category: string,
  itemId: string,
  sortOrder: number,
  fields: Pick<MenuItemRecord, 'name' | 'description' | 'priceCents'> &
    Partial<Pick<MenuItemRecord, 'allergens' | 'options' | 'soldOut'>>,
): MenuItemRecord {
  return {
    restaurantId: 'demo',
    itemId,
    category,
    sortOrder,
    allergens: [],
    options: [],
    soldOut: false,
    ...fields,
  };
}

export const DEMO_MENU: readonly MenuItemRecord[] = [
  item('Coffee', 'flat-white', 1, {
    name: 'Flat White',
    description: 'Double shot espresso with silky steamed milk.',
    priceCents: 520,
    allergens: ['Milk'],
    options: [size, milk],
  }),
  item('Coffee', 'long-black', 2, {
    name: 'Long Black',
    description: 'Double shot over hot water.',
    priceCents: 470,
    options: [size],
  }),
  item('Coffee', 'chai-latte', 3, {
    name: 'Chai Latte',
    description: 'Spiced chai with steamed milk.',
    priceCents: 560,
    allergens: ['Milk'],
    options: [size, milk],
  }),
  item('Breakfast', 'smashed-avo', 1, {
    name: 'Smashed Avo',
    description: 'Sourdough, avocado, feta, cherry tomatoes, dukkah.',
    priceCents: 2200,
    allergens: ['Gluten', 'Milk', 'Sesame', 'Tree nuts'],
    options: [
      {
        name: 'Add-ons',
        required: false,
        multiple: true,
        choices: [
          { name: 'Poached egg', priceDeltaCents: 350 },
          { name: 'Bacon', priceDeltaCents: 500 },
        ],
      },
    ],
  }),
  item('Breakfast', 'big-brekkie', 2, {
    name: 'Big Brekkie',
    description: 'Eggs your way, bacon, mushrooms, hash brown, toast.',
    priceCents: 2650,
    allergens: ['Gluten', 'Egg'],
    options: [
      {
        name: 'Eggs',
        required: true,
        choices: [
          { name: 'Poached', priceDeltaCents: 0 },
          { name: 'Fried', priceDeltaCents: 0 },
          { name: 'Scrambled', priceDeltaCents: 0 },
        ],
      },
    ],
  }),
  item('Breakfast', 'acai-bowl', 3, {
    name: 'Açaí Bowl',
    description: 'Açaí, banana, granola, seasonal fruit.',
    priceCents: 1900,
    allergens: ['Gluten', 'Tree nuts'],
    soldOut: true,
  }),
  item('Lunch', 'chicken-burger', 1, {
    name: 'Crispy Chicken Burger',
    description: 'Buttermilk chicken, slaw, chipotle mayo, chips.',
    priceCents: 2400,
    allergens: ['Gluten', 'Egg', 'Milk'],
  }),
  item('Lunch', 'steak-sandwich', 2, {
    name: 'Steak Sandwich',
    description: 'Scotch fillet, caramelised onion, rocket, aioli, chips.',
    priceCents: 2800,
    allergens: ['Gluten', 'Egg'],
    options: [
      {
        name: 'Steak',
        required: true,
        choices: [
          { name: 'Medium rare', priceDeltaCents: 0 },
          { name: 'Medium', priceDeltaCents: 0 },
          { name: 'Well done', priceDeltaCents: 0 },
        ],
      },
    ],
  }),
  item('Lunch', 'pumpkin-salad', 3, {
    name: 'Roast Pumpkin Salad',
    description: 'Pumpkin, quinoa, spinach, pepitas, tahini dressing. Vegan.',
    priceCents: 2100,
    allergens: ['Sesame'],
  }),
  item('Sweets', 'banana-bread', 1, {
    name: 'Banana Bread',
    description: 'Toasted, with whipped butter.',
    priceCents: 900,
    allergens: ['Gluten', 'Egg', 'Milk', 'Tree nuts'],
  }),
  item('Sweets', 'lamington', 2, {
    name: 'Lamington',
    description: 'Sponge, chocolate, coconut.',
    priceCents: 650,
    allergens: ['Gluten', 'Egg', 'Milk'],
  }),
];

/** 把上面的数据变成 DynamoDB 里一行一行的记录（带 PK/SK）。 */
export function demoSeedItems(): Record<string, unknown>[] {
  const r = DEMO_RESTAURANT;
  const pk = restaurantPk(r.restaurantId);
  return [
    { PK: pk, SK: RESTAURANT_META_SK, type: 'Restaurant', ...r },
    ...DEMO_TABLES.map((t) => ({
      PK: pk,
      SK: tableSk(t.tableNumber),
      GSI1PK: qrGsi1Pk(t.qrToken),
      GSI1SK: tableSk(t.tableNumber),
      type: 'Table',
      ...t,
    })),
    ...DEMO_MENU.map((m) => ({ PK: pk, SK: itemSk(m.category, m.itemId), type: 'MenuItem', ...m })),
  ];
}
