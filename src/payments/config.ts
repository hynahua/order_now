import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import type { StripeConfig } from './stripe.ts';

/**
 * Stripe 密钥存在 Secrets Manager（AWS 的保险箱）。部署时 CDK 先放一个占位值，
 * 运行 npm run stripe:setup 后才是真的密钥。没配置时返回 undefined：下单不走付款，直接进后厨。
 *
 * 读到的值缓存 60 秒，这样配置好之后不用重新部署，一分钟内就生效。
 */
const CACHE_MS = 60_000;
let cached: { at: number; value: StripeConfig | undefined } | undefined;
let client: SecretsManagerClient | undefined;

export function parseStripeSecret(raw: string | undefined): StripeConfig | undefined {
  if (!raw) return undefined;
  try {
    const v = JSON.parse(raw) as Partial<StripeConfig>;
    if (typeof v.secretKey === 'string' && /^sk_(test|live)_/.test(v.secretKey) && typeof v.webhookSecret === 'string' && v.webhookSecret.startsWith('whsec_')) {
      return { secretKey: v.secretKey, webhookSecret: v.webhookSecret };
    }
  } catch {
    // 占位值不是 JSON
  }
  return undefined;
}

export async function loadStripeConfig(): Promise<StripeConfig | undefined> {
  const secretId = process.env['STRIPE_SECRET_ARN'];
  if (!secretId) return undefined;
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value;
  client ??= new SecretsManagerClient({});
  const res = await client.send(new GetSecretValueCommand({ SecretId: secretId }));
  cached = { at: Date.now(), value: parseStripeSecret(res.SecretString) };
  return cached.value;
}
