import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';

/** 「订单已付款」事件：webhook 发出，经 EventBridge 规则进 SQS，再由推送 Lambda 通知后厨。 */
export const EVENT_SOURCE = 'order-now';
export const ORDER_PAID = 'OrderPaid';

export interface OrderPaidDetail {
  readonly orderId: string;
}

let client: EventBridgeClient | undefined;

export async function publishOrderPaid(orderId: string): Promise<void> {
  const busName = process.env['EVENT_BUS_NAME'];
  if (!busName) throw new Error('缺少 EVENT_BUS_NAME');
  client ??= new EventBridgeClient({});
  const res = await client.send(
    new PutEventsCommand({
      Entries: [
        {
          EventBusName: busName,
          Source: EVENT_SOURCE,
          DetailType: ORDER_PAID,
          Detail: JSON.stringify({ orderId } satisfies OrderPaidDetail),
        },
      ],
    }),
  );
  if (res.FailedEntryCount) throw new Error(`发事件失败：${JSON.stringify(res.Entries)}`);
}
