import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { createDocClient, dynamoOrderRepository, tableNameFromEnv } from '../shared/db.ts';
import { errorJson, json, parseJsonBody } from '../shared/http.ts';
import { createOrder, getOrder, publicOrder } from './order-service.ts';
import type { CreateOrderInput } from './order-service.ts';

const repo = dynamoOrderRepository(createDocClient(), tableNameFromEnv());

/**
 * POST /api/orders          顾客下单
 * GET  /api/orders/{orderId} 顾客看订单状态
 */
export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    switch (event.routeKey) {
      case 'POST /api/orders': {
        const body = parseJsonBody<CreateOrderInput>(event);
        if (!body) return errorJson(400, 'Invalid JSON');
        const result = await createOrder(repo, body);
        return result.ok ? json(result.status, publicOrder(result.value)) : errorJson(result.status, result.message);
      }
      case 'GET /api/orders/{orderId}': {
        const result = await getOrder(repo, event.pathParameters?.['orderId'] ?? '');
        return result.ok ? json(200, publicOrder(result.value)) : errorJson(result.status, result.message);
      }
      default:
        return errorJson(404, 'Not found');
    }
  } catch (err) {
    console.error('orders handler failed', { routeKey: event.routeKey, err });
    return errorJson(500, 'Something went wrong');
  }
}
