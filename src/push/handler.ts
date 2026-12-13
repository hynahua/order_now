import type { SQSBatchResponse, SQSEvent } from 'aws-lambda';
import { createDocClient, dynamoOrderRepository, tableNameFromEnv } from '../shared/db.ts';
import type { OrderPaidDetail } from '../shared/events.ts';
import { notifierFromEnv } from '../shared/notify.ts';

const doc = createDocClient();
const tableName = tableNameFromEnv();
const repo = dynamoOrderRepository(doc, tableName);
const notifier = notifierFromEnv(doc, tableName);

/**
 * 从 SQS 队列取「订单已付款」事件，推给后厨和顾客。
 * 某条处理失败只让那一条重试（partial batch response），重试 3 次还失败就进死信队列。
 */
export async function handler(event: SQSEvent): Promise<SQSBatchResponse> {
  const failures: { itemIdentifier: string }[] = [];
  for (const record of event.Records) {
    try {
      const envelope = JSON.parse(record.body) as { detail: OrderPaidDetail };
      const order = await repo.getOrder(envelope.detail.orderId);
      if (order) await notifier.orderChanged(order);
    } catch (err) {
      console.error('push failed', { messageId: record.messageId, err });
      failures.push({ itemIdentifier: record.messageId });
    }
  }
  return { batchItemFailures: failures };
}
