import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import type { KitchenRepository } from '../kitchen/kitchen-service.ts';
import type { MenuAdminRepository } from '../kitchen/menu-admin.ts';
import type { ImportDraft } from '../kitchen/menu-import.ts';
import type { PaymentRepository } from '../payments/payment-service.ts';
import type { MenuRepository } from '../menu/menu-service.ts';
import type { OrderRepository } from '../orders/order-service.ts';
import type { MenuItemRecord, OrderRecord, RestaurantRecord, TableRecord } from './types.ts';
import {
  ITEM_SK_PREFIX,
  ORDER_META_SK,
  RESTAURANT_META_SK,
  idempotencyPk,
  importSk,
  itemSk,
  orderPk,
  ordersByDayGsi2Pk,
  ordersByDayGsi2Sk,
  qrGsi1Pk,
  restaurantPk,
} from './keys.ts';

export const GSI1_NAME = 'GSI1';
export const GSI2_NAME = 'GSI2';

/** 幂等记录保留 24 小时，之后 DynamoDB 的 TTL 自动删掉。 */
const IDEMPOTENCY_TTL_SECONDS = 24 * 60 * 60;

/** 表名由 CDK 通过环境变量 TABLE_NAME 传进 Lambda。 */
export function tableNameFromEnv(): string {
  const name = process.env['TABLE_NAME'];
  if (!name) throw new Error('缺少环境变量 TABLE_NAME');
  return name;
}

export function createDocClient(): DynamoDBDocumentClient {
  return DynamoDBDocumentClient.from(new DynamoDBClient({}), {
    marshallOptions: { removeUndefinedValues: true },
  });
}

/** 去掉 PK/SK/GSI 这些「门牌号」字段，只留业务数据。 */
export function stripKeys<T>(row: Record<string, unknown>): T {
  const { PK: _pk, SK: _sk, GSI1PK: _g1pk, GSI1SK: _g1sk, GSI2PK: _g2pk, GSI2SK: _g2sk, type: _t, ...rest } = row;
  return rest as T;
}

export function dynamoMenuRepository(doc: DynamoDBDocumentClient, tableName: string): MenuRepository {
  return {
    async findTableByToken(token) {
      const res = await doc.send(
        new QueryCommand({
          TableName: tableName,
          IndexName: GSI1_NAME,
          KeyConditionExpression: 'GSI1PK = :pk',
          ExpressionAttributeValues: { ':pk': qrGsi1Pk(token) },
          Limit: 1,
        }),
      );
      const row = res.Items?.[0];
      return row ? stripKeys<TableRecord>(row) : undefined;
    },

    async getRestaurant(restaurantId) {
      const res = await doc.send(
        new GetCommand({
          TableName: tableName,
          Key: { PK: restaurantPk(restaurantId), SK: RESTAURANT_META_SK },
        }),
      );
      return res.Item ? stripKeys<RestaurantRecord>(res.Item) : undefined;
    },

    async listMenuItems(restaurantId) {
      const items: MenuItemRecord[] = [];
      let startKey: Record<string, unknown> | undefined;
      do {
        const res = await doc.send(
          new QueryCommand({
            TableName: tableName,
            KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
            ExpressionAttributeValues: { ':pk': restaurantPk(restaurantId), ':prefix': ITEM_SK_PREFIX },
            ExclusiveStartKey: startKey,
          }),
        );
        for (const row of res.Items ?? []) items.push(stripKeys<MenuItemRecord>(row));
        startKey = res.LastEvaluatedKey;
      } while (startKey);
      return items;
    },
  };
}

/** 订单在 DynamoDB 里的完整一行（业务字段 + 主键 + GSI2 键）。 */
export function orderRow(order: OrderRecord): Record<string, unknown> {
  return {
    PK: orderPk(order.orderId),
    SK: ORDER_META_SK,
    GSI2PK: ordersByDayGsi2Pk(order.restaurantId, order.businessDate),
    GSI2SK: ordersByDayGsi2Sk(order.status, order.createdAt),
    type: 'Order',
    ...order,
  };
}

export function dynamoOrderRepository(doc: DynamoDBDocumentClient, tableName: string): OrderRepository {
  const menu = dynamoMenuRepository(doc, tableName);

  async function getOrder(orderId: string): Promise<OrderRecord | undefined> {
    const res = await doc.send(
      new GetCommand({ TableName: tableName, Key: { PK: orderPk(orderId), SK: ORDER_META_SK }, ConsistentRead: true }),
    );
    return res.Item ? stripKeys<OrderRecord>(res.Item) : undefined;
  }

  return {
    ...menu,
    getOrder,

    async createOrderOnce(order, idempotencyKey) {
      const expiresAt = Math.floor(Date.parse(order.createdAt) / 1000) + IDEMPOTENCY_TTL_SECONDS;
      try {
        await doc.send(
          new TransactWriteCommand({
            TransactItems: [
              {
                Put: {
                  TableName: tableName,
                  Item: { PK: idempotencyPk(idempotencyKey), SK: 'META', type: 'Idempotency', orderId: order.orderId, expiresAt },
                  ConditionExpression: 'attribute_not_exists(PK)',
                },
              },
              {
                Put: {
                  TableName: tableName,
                  Item: orderRow(order),
                  ConditionExpression: 'attribute_not_exists(PK)',
                },
              },
            ],
          }),
        );
        return { created: true, order };
      } catch (err) {
        const isDuplicate =
          err instanceof TransactionCanceledException &&
          err.CancellationReasons?.[0]?.Code === 'ConditionalCheckFailed';
        if (!isDuplicate) throw err;

        // 同一个幂等键之前已经建过单：找出那张单原样返回。
        const prior = await doc.send(
          new GetCommand({ TableName: tableName, Key: { PK: idempotencyPk(idempotencyKey), SK: 'META' }, ConsistentRead: true }),
        );
        const priorId = prior.Item?.['orderId'];
        const existing = typeof priorId === 'string' ? await getOrder(priorId) : undefined;
        if (!existing) throw new Error(`幂等记录存在但找不到订单：${idempotencyKey}`);
        return { created: false, order: existing };
      }
    },
  };
}

/** 缩图 Lambda 用：给菜换上新照片。 */
export interface MenuImageRepository {
  listMenuItems(restaurantId: string): Promise<MenuItemRecord[]>;
  setItemImage(item: MenuItemRecord, imageKey: string): Promise<void>;
}

export function dynamoKitchenRepository(
  doc: DynamoDBDocumentClient,
  tableName: string,
): KitchenRepository & MenuAdminRepository & MenuImageRepository {
  const orders = dynamoOrderRepository(doc, tableName);
  return {
    getRestaurant: orders.getRestaurant,
    listMenuItems: orders.listMenuItems,
    getOrder: orders.getOrder,

    async listOrdersForDay(restaurantId, businessDate) {
      const out: OrderRecord[] = [];
      let startKey: Record<string, unknown> | undefined;
      do {
        const res = await doc.send(
          new QueryCommand({
            TableName: tableName,
            IndexName: GSI2_NAME,
            KeyConditionExpression: 'GSI2PK = :pk',
            ExpressionAttributeValues: { ':pk': ordersByDayGsi2Pk(restaurantId, businessDate) },
            ExclusiveStartKey: startKey,
          }),
        );
        for (const row of res.Items ?? []) out.push(stripKeys<OrderRecord>(row));
        startKey = res.LastEvaluatedKey;
      } while (startKey);
      return out;
    },

    async updateOrderStatus(order, from, to, now) {
      const updatedAt = now.toISOString();
      try {
        const res = await doc.send(
          new UpdateCommand({
            TableName: tableName,
            Key: { PK: orderPk(order.orderId), SK: ORDER_META_SK },
            UpdateExpression: 'SET #s = :to, GSI2SK = :gsi2sk, updatedAt = :now',
            ConditionExpression: '#s = :from',
            ExpressionAttributeNames: { '#s': 'status' },
            ExpressionAttributeValues: {
              ':to': to,
              ':from': from,
              ':now': updatedAt,
              ':gsi2sk': ordersByDayGsi2Sk(to, order.createdAt),
            },
            ReturnValues: 'ALL_NEW',
          }),
        );
        return res.Attributes ? stripKeys<OrderRecord>(res.Attributes) : undefined;
      } catch (err) {
        if (err instanceof ConditionalCheckFailedException) return undefined;
        throw err;
      }
    },

    async setSoldOut(item, soldOut) {
      await doc.send(
        new UpdateCommand({
          TableName: tableName,
          Key: { PK: restaurantPk(item.restaurantId), SK: itemSk(item.category, item.itemId) },
          UpdateExpression: 'SET soldOut = :v',
          ConditionExpression: 'attribute_exists(PK)',
          ExpressionAttributeValues: { ':v': soldOut },
        }),
      );
    },

    async putMenuItem(item) {
      await doc.send(
        new PutCommand({
          TableName: tableName,
          Item: { PK: restaurantPk(item.restaurantId), SK: itemSk(item.category, item.itemId), type: 'MenuItem', ...item },
        }),
      );
    },

    async deleteMenuItem(item) {
      await doc.send(
        new DeleteCommand({ TableName: tableName, Key: { PK: restaurantPk(item.restaurantId), SK: itemSk(item.category, item.itemId) } }),
      );
    },

    async setItemImage(item, imageKey) {
      // 只改照片这一个字段，不会把别人刚改的卖完状态覆盖掉；菜被删了就不写。
      await doc.send(
        new UpdateCommand({
          TableName: tableName,
          Key: { PK: restaurantPk(item.restaurantId), SK: itemSk(item.category, item.itemId) },
          UpdateExpression: 'SET imageKey = :k',
          ConditionExpression: 'attribute_exists(PK)',
          ExpressionAttributeValues: { ':k': imageKey },
        }),
      );
    },
  };
}

/** 处理过的 Stripe 事件记 7 天（Stripe 最多重发 3 天）。 */
const STRIPE_EVENT_TTL_SECONDS = 7 * 24 * 60 * 60;

export function dynamoPaymentRepository(doc: DynamoDBDocumentClient, tableName: string): PaymentRepository {
  const orders = dynamoOrderRepository(doc, tableName);
  const stripeEventKey = (eventId: string) => ({ PK: `STRIPE#${eventId}`, SK: 'META' });

  return {
    getOrder: orders.getOrder,

    async saveCheckoutSession(orderId, sessionId) {
      await doc.send(
        new UpdateCommand({
          TableName: tableName,
          Key: { PK: orderPk(orderId), SK: ORDER_META_SK },
          UpdateExpression: 'SET checkoutSessionId = :s',
          ConditionExpression: 'attribute_exists(PK)',
          ExpressionAttributeValues: { ':s': sessionId },
        }),
      );
    },

    async markPaid(orderId, paymentIntentId, now) {
      const order = await orders.getOrder(orderId);
      if (!order) return undefined;
      if (order.status !== 'PENDING_PAYMENT' && order.status !== 'PAYMENT_FAILED') return order; // 已经付过
      try {
        const res = await doc.send(
          new UpdateCommand({
            TableName: tableName,
            Key: { PK: orderPk(orderId), SK: ORDER_META_SK },
            UpdateExpression: 'SET #s = :paid, GSI2SK = :gsi2sk, updatedAt = :now' + (paymentIntentId ? ', paymentIntentId = :pi' : ''),
            ConditionExpression: '#s IN (:pending, :failed)',
            ExpressionAttributeNames: { '#s': 'status' },
            ExpressionAttributeValues: {
              ':paid': 'PAID',
              ':pending': 'PENDING_PAYMENT',
              ':failed': 'PAYMENT_FAILED',
              ':now': now.toISOString(),
              ':gsi2sk': ordersByDayGsi2Sk('PAID', order.createdAt),
              ...(paymentIntentId ? { ':pi': paymentIntentId } : {}),
            },
            ReturnValues: 'ALL_NEW',
          }),
        );
        return res.Attributes ? stripKeys<OrderRecord>(res.Attributes) : undefined;
      } catch (err) {
        if (err instanceof ConditionalCheckFailedException) return orders.getOrder(orderId); // 并发：别人刚改过
        throw err;
      }
    },

    async hasProcessedEvent(eventId) {
      const res = await doc.send(new GetCommand({ TableName: tableName, Key: stripeEventKey(eventId), ConsistentRead: true }));
      return Boolean(res.Item);
    },

    async recordProcessedEvent(eventId, now) {
      await doc.send(
        new PutCommand({
          TableName: tableName,
          Item: {
            ...stripeEventKey(eventId),
            type: 'StripeEvent',
            processedAt: now.toISOString(),
            expiresAt: Math.floor(now.getTime() / 1000) + STRIPE_EVENT_TTL_SECONDS,
          },
        }),
      );
    },
  };
}

/** 第 7 步：AI 菜单导入的草稿。 */
const IMPORT_TTL_SECONDS = 24 * 60 * 60;

export interface ImportRepository {
  putImportDraft(restaurantId: string, importId: string, draft: ImportDraft): Promise<void>;
  /** 还没读好时返回 undefined。 */
  getImportDraft(restaurantId: string, importId: string): Promise<ImportDraft | undefined>;
}

export function dynamoImportRepository(doc: DynamoDBDocumentClient, tableName: string): ImportRepository {
  const key = (restaurantId: string, importId: string) => ({ PK: restaurantPk(restaurantId), SK: importSk(importId) });
  return {
    async putImportDraft(restaurantId, importId, draft) {
      await doc.send(
        new PutCommand({
          TableName: tableName,
          Item: {
            ...key(restaurantId, importId),
            type: 'MenuImport',
            draft,
            expiresAt: Math.floor(Date.now() / 1000) + IMPORT_TTL_SECONDS,
          },
        }),
      );
    },
    async getImportDraft(restaurantId, importId) {
      const res = await doc.send(new GetCommand({ TableName: tableName, Key: key(restaurantId, importId), ConsistentRead: true }));
      return res.Item?.['draft'] as ImportDraft | undefined;
    },
  };
}
