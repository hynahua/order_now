import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { MenuRepository } from '../menu/menu-service.ts';
import type { MenuItemRecord, RestaurantRecord, TableRecord } from './types.ts';
import { ITEM_SK_PREFIX, RESTAURANT_META_SK, qrGsi1Pk, restaurantPk } from './keys.ts';

export const GSI1_NAME = 'GSI1';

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
function stripKeys<T>(row: Record<string, unknown>): T {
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
