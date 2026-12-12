/**
 * 一条命令接好 Stripe：npm run stripe:setup
 * 1. 问你要 Stripe 测试密钥（sk_test_ 开头），先调 Stripe 确认密钥能用
 * 2. 在 Stripe 那边登记 webhook（付款结果通知）地址：<网页地址>/api/stripe/webhook
 * 3. 把密钥和 webhook 签名密钥一起存进 AWS Secrets Manager
 * 不用重新部署，约 1 分钟后生效。
 */
import { PutSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { DEFAULT_REGION } from '../infra/lib/config.ts';
import { stripeRequest } from '../src/payments/stripe.ts';
import { readStackOutputs, requireOutput } from './outputs.ts';
import { ask } from './prompt.ts';

const EVENTS = ['checkout.session.completed', 'checkout.session.expired'];

interface WebhookEndpoint {
  id: string;
  url: string;
  secret?: string;
}

async function main() {
  const outputs = readStackOutputs();
  const siteUrl = requireOutput(outputs, 'SiteUrl');
  const secretArn = requireOutput(outputs, 'StripeSecretArn');
  const webhookUrl = `${siteUrl}/api/stripe/webhook`;

  const secretKey = await ask('粘贴 Stripe 测试密钥（sk_test_ 开头，输入时不显示）：', true);
  if (!secretKey.startsWith('sk_test_')) {
    throw new Error('这不是测试密钥。请到 Stripe 后台 API keys 页面复制 Secret key（sk_test_ 开头）。');
  }

  const account = await stripeRequest<{ id: string; country?: string }>(secretKey, 'GET', '/v1/account');
  console.log(`✓ 密钥可用（Stripe 账号 ${account.id}）`);

  // webhook 签名密钥只在新建时返回一次：之前登记过同一个地址就删掉重建。
  const existing = await stripeRequest<{ data: WebhookEndpoint[] }>(secretKey, 'GET', '/v1/webhook_endpoints', { limit: 100 });
  for (const ep of existing.data.filter((e) => e.url === webhookUrl)) {
    await stripeRequest(secretKey, 'DELETE', `/v1/webhook_endpoints/${ep.id}`);
  }
  const endpoint = await stripeRequest<WebhookEndpoint>(secretKey, 'POST', '/v1/webhook_endpoints', {
    url: webhookUrl,
    enabled_events: EVENTS,
    description: 'order-now 付款通知',
  });
  if (!endpoint.secret) throw new Error('Stripe 没有返回 webhook 签名密钥');
  console.log(`✓ 已在 Stripe 登记付款通知地址 ${webhookUrl}`);

  const sm = new SecretsManagerClient({ region: DEFAULT_REGION });
  await sm.send(
    new PutSecretValueCommand({
      SecretId: secretArn,
      SecretString: JSON.stringify({ secretKey, webhookSecret: endpoint.secret }),
    }),
  );
  console.log('✓ 密钥已存进 AWS Secrets Manager');
  console.log('\nStripe is ready. 等 1 分钟后，手机上新下的单就会进入付款页。');
  console.log('测试卡号 4242 4242 4242 4242，日期填任意未来日期，CVC 填任意 3 位。');
}

if (import.meta.main) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
