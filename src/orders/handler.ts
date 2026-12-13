import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { createDocClient, dynamoOrderRepository, tableNameFromEnv } from '../shared/db.ts';
import { notifierFromEnv } from '../shared/notify.ts';
import { loadStripeConfig } from '../payments/config.ts';
import { stripeGateway } from '../payments/gateway.ts';
import { startCheckout } from '../payments/payment-service.ts';
import { dynamoPaymentRepository } from '../shared/db.ts';
import { errorJson, json, parseJsonBody } from '../shared/http.ts';
import { createOrder, getOrder, publicOrder } from './order-service.ts';
import type { CreateOrderInput } from './order-service.ts';

const doc = createDocClient();
const tableName = tableNameFromEnv();
const repo = dynamoOrderRepository(doc, tableName);
const notifier = notifierFromEnv(doc, tableName);
const payments = dynamoPaymentRepository(doc, tableName);
const SITE_URL = process.env['SITE_URL'] ?? '';

/**
 * POST /api/orders          顾客下单
 * GET  /api/orders/{orderId} 顾客看订单状态
 * POST /api/orders/{orderId}/pay 第 4 步：开 Stripe 付款页
 */
export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    switch (event.routeKey) {
      case 'POST /api/orders': {
        const body = parseJsonBody<CreateOrderInput>(event);
        if (!body) return errorJson(400, 'Invalid JSON');
        // 第 4 步：配好 Stripe 后，新单先等付款；没配时直接进后厨。
        const stripe = await loadStripeConfig();
        const result = await createOrder(repo, body, { initialStatus: stripe ? 'PENDING_PAYMENT' : 'PAID' });
        // 新单直接是「已付款」时（还没接 Stripe），马上推给后厨。
        if (result.ok && result.status === 201 && result.value.status === 'PAID') {
          await notifier.orderChanged(result.value);
        }
        return result.ok ? json(result.status, publicOrder(result.value)) : errorJson(result.status, result.message);
      }
      case 'GET /api/orders/{orderId}': {
        const result = await getOrder(repo, event.pathParameters?.['orderId'] ?? '');
        return result.ok ? json(200, publicOrder(result.value)) : errorJson(result.status, result.message);
      }
      case 'POST /api/orders/{orderId}/pay': {
        const stripe = await loadStripeConfig();
        const result = await startCheckout(
          payments,
          stripe ? stripeGateway(stripe) : undefined,
          event.pathParameters?.['orderId'] ?? '',
          SITE_URL,
        );
        return result.ok ? json(200, { url: result.url }) : errorJson(result.status, result.message);
      }
      default:
        return errorJson(404, 'Not found');
    }
  } catch (err) {
    console.error('orders handler failed', { routeKey: event.routeKey, err });
    return errorJson(500, 'Something went wrong');
  }
}
