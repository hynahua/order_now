import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { createDocClient, dynamoKitchenRepository, tableNameFromEnv } from '../shared/db.ts';
import { errorJson, json, parseJsonBody } from '../shared/http.ts';
import { notifierFromEnv } from '../shared/notify.ts';
import { restaurantFromClaims } from '../shared/staff-auth.ts';
import { advanceOrder, listKitchenOrders, setItemSoldOut } from './kitchen-service.ts';

const doc = createDocClient();
const tableName = tableNameFromEnv();
const repo = dynamoKitchenRepository(doc, tableName);
const notifier = notifierFromEnv(doc, tableName);

/**
 * 后厨接口，全部要员工登录（API Gateway 先验证令牌，验证不过根本到不了这里）：
 * GET  /api/kitchen/orders                    今天的单
 * POST /api/kitchen/orders/{orderId}/status   推进状态 {status}
 * GET  /api/kitchen/menu                      菜单（含卖完状态）
 * POST /api/kitchen/menu/{itemId}/sold-out    标记卖完 {soldOut}
 */
export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyStructuredResultV2> {
  const restaurantId = restaurantFromClaims(event.requestContext.authorizer?.jwt?.claims);
  if (!restaurantId) return errorJson(403, 'This account is not linked to a restaurant');
  const p = event.pathParameters ?? {};

  try {
    switch (event.routeKey) {
      case 'GET /api/kitchen/orders': {
        const r = await listKitchenOrders(repo, restaurantId);
        return r.ok ? json(200, { orders: r.value }) : errorJson(r.status, r.message);
      }
      case 'POST /api/kitchen/orders/{orderId}/status': {
        const body = parseJsonBody<{ status?: unknown }>(event);
        const r = await advanceOrder(repo, notifier, restaurantId, p['orderId'] ?? '', body?.status);
        return r.ok ? json(200, r.value) : errorJson(r.status, r.message);
      }
      case 'GET /api/kitchen/menu': {
        const items = await repo.listMenuItems(restaurantId);
        return json(200, { items: items.toSorted((a, b) => a.category.localeCompare(b.category) || a.sortOrder - b.sortOrder) });
      }
      case 'POST /api/kitchen/menu/{itemId}/sold-out': {
        const body = parseJsonBody<{ soldOut?: unknown }>(event);
        const r = await setItemSoldOut(repo, notifier, restaurantId, p['itemId'] ?? '', body?.soldOut);
        return r.ok ? json(200, r.value) : errorJson(r.status, r.message);
      }
      default:
        return errorJson(404, 'Not found');
    }
  } catch (err) {
    console.error('kitchen handler failed', { routeKey: event.routeKey, err });
    return errorJson(500, 'Something went wrong');
  }
}
