import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { createDocClient, dynamoPaymentRepository, tableNameFromEnv } from '../shared/db.ts';
import { publishOrderPaid } from '../shared/events.ts';
import { json } from '../shared/http.ts';
import { loadStripeConfig } from './config.ts';
import { handleStripeWebhook } from './payment-service.ts';

const repo = dynamoPaymentRepository(createDocClient(), tableNameFromEnv());

/** POST /api/stripe/webhook —— Stripe 付款结果通知 */
export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const config = await loadStripeConfig();
  if (!config) return json(503, { error: 'Stripe is not configured' });

  // 验签必须用一字不差的原始请求体。
  const raw = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : (event.body ?? '');
  const signature = event.headers['stripe-signature'];

  try {
    const result = await handleStripeWebhook(repo, config, raw, signature);
    if (result.status === 200 && result.paidOrder) await publishOrderPaid(result.paidOrder.orderId);
    console.log('stripe webhook', { note: result.note });
    return json(result.status, { received: result.status === 200 });
  } catch (err) {
    // 返回 500，Stripe 过一会儿会重发。
    console.error('stripe webhook failed', err);
    return json(500, { error: 'webhook failed' });
  }
}
