import type { APIGatewayProxyResultV2 } from 'aws-lambda';
import { DeleteCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { GSI1_NAME, createDocClient, dynamoOrderRepository, tableNameFromEnv } from '../shared/db.ts';
import { connectionGsi1Pk, connectionSk, restaurantPk } from '../shared/keys.ts';
import { staffTokenVerifierFromEnv } from '../shared/staff-auth.ts';
import { decideConnection } from './connect.ts';

const doc = createDocClient();
const tableName = tableNameFromEnv();
const repo = dynamoOrderRepository(doc, tableName);
const verifyStaffToken = staffTokenVerifierFromEnv();

/** API Gateway 的 WebSocket 连接最长 2 小时，连接记录也只留 2 小时（TTL）。 */
const CONNECTION_TTL_SECONDS = 2 * 60 * 60;

interface WsEvent {
  requestContext: { routeKey: string; connectionId: string };
  queryStringParameters?: Record<string, string | undefined>;
}

/** $connect / $disconnect / $default（心跳） */
export async function handler(event: WsEvent): Promise<APIGatewayProxyResultV2> {
  const { routeKey, connectionId } = event.requestContext;
  try {
    if (routeKey === '$connect') {
      const decision = await decideConnection(event.queryStringParameters ?? {}, {
        verifyStaffToken,
        findTableByToken: repo.findTableByToken,
        getOrder: repo.getOrder,
      });
      if (!decision.ok) return { statusCode: decision.status };
      await doc.send(
        new PutCommand({
          TableName: tableName,
          Item: {
            PK: restaurantPk(decision.restaurantId),
            SK: connectionSk(decision.role, connectionId),
            GSI1PK: connectionGsi1Pk(connectionId),
            GSI1SK: 'CONN',
            type: 'Connection',
            connectionId,
            role: decision.role,
            ...(decision.orderId ? { orderId: decision.orderId } : {}),
            expiresAt: Math.floor(Date.now() / 1000) + CONNECTION_TTL_SECONDS,
          },
        }),
      );
      return { statusCode: 200 };
    }

    if (routeKey === '$disconnect') {
      const res = await doc.send(
        new QueryCommand({
          TableName: tableName,
          IndexName: GSI1_NAME,
          KeyConditionExpression: 'GSI1PK = :pk',
          ExpressionAttributeValues: { ':pk': connectionGsi1Pk(connectionId) },
        }),
      );
      for (const row of res.Items ?? []) {
        await doc.send(new DeleteCommand({ TableName: tableName, Key: { PK: row['PK'], SK: row['SK'] } }));
      }
      return { statusCode: 200 };
    }

    // $default：页面每隔几分钟发一次 ping，防止空闲 10 分钟被断开。什么都不用做。
    return { statusCode: 200 };
  } catch (err) {
    console.error('realtime handler failed', { routeKey, err });
    return { statusCode: 500 };
  }
}
