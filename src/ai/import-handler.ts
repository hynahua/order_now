// 第 7 步：S3 事件触发。菜单照片一放进 imports/，就叫 Claude 读出菜品草稿，存进 DynamoDB，
// 后厨页面每隔几秒来问一次「读好了没」。
import Anthropic from '@anthropic-ai/sdk';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { S3Event } from 'aws-lambda';
import { createDocClient, dynamoImportRepository, dynamoKitchenRepository, tableNameFromEnv } from '../shared/db.ts';
import { cleanDraft, parseImportKey } from '../kitchen/menu-import.ts';
import type { ImportDraft } from '../kitchen/menu-import.ts';
import { MenuReadError, loadApiKey, readMenuPhoto } from './claude.ts';

const s3 = new S3Client({});
const doc = createDocClient();
const table = tableNameFromEnv();
const kitchen = dynamoKitchenRepository(doc, table);
const imports = dynamoImportRepository(doc, table);

export async function handler(event: S3Event): Promise<void> {
  for (const record of event.Records) {
    const key = decodeURIComponent(record.s3.object.key.replace(/\+/g, ' '));
    const ref = parseImportKey(key);
    if (!ref) {
      console.warn('skip: unexpected key', { key });
      continue;
    }
    // 出任何错都要写一条 FAILED，不然后厨页面会一直转圈。也不抛错：S3 会重试，重试会再花一次钱。
    const draft = await readDraft(record.s3.bucket.name, key, ref.restaurantId).catch((err: unknown): ImportDraft => {
      console.error('menu import failed', { key, err: String(err) });
      if (err instanceof MenuReadError) return { status: 'FAILED', message: err.message };
      if (err instanceof Anthropic.AuthenticationError) return { status: 'FAILED', message: 'The Claude API key is not valid. Run npm run ai:setup again.' };
      if (err instanceof Anthropic.RateLimitError) return { status: 'FAILED', message: 'Claude is busy. Try again in a minute.' };
      if (err instanceof Anthropic.APIError && err.status === 400 && /credit/i.test(err.message)) {
        return { status: 'FAILED', message: 'The Claude account has no credit left. Add credit in the Claude Console.' };
      }
      return { status: 'FAILED', message: 'Something went wrong reading the menu. Try again.' };
    });
    await imports.putImportDraft(ref.restaurantId, ref.importId, draft);
  }
}

async function readDraft(bucket: string, key: string, restaurantId: string): Promise<ImportDraft> {
  const apiKey = await loadApiKey();
  if (!apiKey) return { status: 'FAILED', message: 'AI import is not set up yet. Run npm run ai:setup.' };
  const restaurant = await kitchen.getRestaurant(restaurantId);
  if (!restaurant) return { status: 'FAILED', message: 'Restaurant not found' };
  const started = Date.now();
  const obj = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const jpeg = Buffer.from(await obj.Body!.transformToByteArray());
  const { parsed, usage, model } = await readMenuPhoto(apiKey, jpeg, restaurant.categories);
  const draft = cleanDraft(parsed, restaurant.categories);
  console.log('menu import done', {
    key,
    model,
    ms: Date.now() - started,
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    items: draft.status === 'DONE' ? draft.items.length : 0,
  });
  return draft;
}
