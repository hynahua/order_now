import {
  ApiGatewayManagementApiClient,
  GoneException,
  PostToConnectionCommand,
} from '@aws-sdk/client-apigatewaymanagementapi';
import { DeleteCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { publicOrder } from '../orders/order-service.ts';
import { connectionSkPrefix, restaurantPk } from './keys.ts';
import type { ConnectionRole } from './keys.ts';
import type { OrderRecord } from './types.ts';

/** 推给浏览器的消息。 */
export type PushMessage =
  | { type: 'order'; order: ReturnType<typeof publicOrder> }
  | { type: 'menu'; itemId: string; soldOut: boolean };

export interface Notifier {
  orderChanged(order: OrderRecord): Promise<void>;
  menuItemChanged(restaurantId: string, itemId: string, soldOut: boolean): Promise<void>;
}

interface ConnectionRow {
  PK: string;
  SK: string;
  connectionId: string;
  orderId?: string;
}

/** 没配置 WebSocket（比如单元测试）时用这个，什么都不推。 */
export const noopNotifier: Notifier = {
  orderChanged: async () => {},
  menuItemChanged: async () => {},
};

/**
 * 通过 API Gateway WebSocket 把消息推给在线的页面。
 * 推送失败不影响主流程（订单已经存好了），页面重连后会重新拉一遍。
 */
export function wsNotifier(doc: DynamoDBDocumentClient, tableName: string, callbackUrl: string): Notifier {
  const ws = new ApiGatewayManagementApiClient({ endpoint: callbackUrl });

  async function connections(restaurantId: string, role: ConnectionRole): Promise<ConnectionRow[]> {
    const res = await doc.send(
      new QueryCommand({
        TableName: tableName,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
        ExpressionAttributeValues: { ':pk': restaurantPk(restaurantId), ':prefix': connectionSkPrefix(role) },
      }),
    );
    return (res.Items ?? []) as ConnectionRow[];
  }

  async function send(rows: ConnectionRow[], message: PushMessage) {
    const data = Buffer.from(JSON.stringify(message));
    await Promise.all(
      rows.map(async (row) => {
        try {
          await ws.send(new PostToConnectionCommand({ ConnectionId: row.connectionId, Data: data }));
        } catch (err) {
          if (err instanceof GoneException) {
            // 页面已经关了但没来得及断开：顺手清掉这条连接。
            await doc.send(new DeleteCommand({ TableName: tableName, Key: { PK: row.PK, SK: row.SK } }));
          } else {
            console.warn('push failed', { connectionId: row.connectionId, err });
          }
        }
      }),
    );
  }

  return {
    async orderChanged(order) {
      try {
        const [kitchens, customers] = await Promise.all([
          connections(order.restaurantId, 'kitchen'),
          connections(order.restaurantId, 'customer'),
        ]);
        const message: PushMessage = { type: 'order', order: publicOrder(order) };
        await send([...kitchens, ...customers.filter((c) => c.orderId === order.orderId)], message);
      } catch (err) {
        console.warn('orderChanged push failed', err);
      }
    },
    async menuItemChanged(restaurantId, itemId, soldOut) {
      try {
        const [kitchens, customers] = await Promise.all([
          connections(restaurantId, 'kitchen'),
          connections(restaurantId, 'customer'),
        ]);
        await send([...kitchens, ...customers], { type: 'menu', itemId, soldOut });
      } catch (err) {
        console.warn('menuItemChanged push failed', err);
      }
    },
  };
}

export function notifierFromEnv(doc: DynamoDBDocumentClient, tableName: string): Notifier {
  const url = process.env['WS_CALLBACK_URL'];
  return url ? wsNotifier(doc, tableName, url) : noopNotifier;
}
