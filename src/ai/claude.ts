// 调 Claude 读菜单照片。密钥放在 AWS Secrets Manager 里（npm run ai:setup 存进去），代码里不写死。
import Anthropic from '@anthropic-ai/sdk';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { MENU_SCHEMA, buildPrompt } from '../kitchen/menu-import.ts';

export const MODEL = 'claude-opus-5-5';

let sm: SecretsManagerClient | undefined;

/** 读出 API key；还没运行 npm run ai:setup 时是占位值，返回 undefined。 */
export async function loadApiKey(): Promise<string | undefined> {
  const secretId = process.env['ANTHROPIC_SECRET_ARN'];
  if (!secretId) return undefined;
  sm ??= new SecretsManagerClient({});
  const res = await sm.send(new GetSecretValueCommand({ SecretId: secretId }));
  try {
    const key = (JSON.parse(res.SecretString ?? '{}') as { apiKey?: unknown }).apiKey;
    return typeof key === 'string' && key.startsWith('sk-ant-') ? key : undefined;
  } catch {
    return undefined;
  }
}

export class MenuReadError extends Error {}

/** 把一张 JPEG 菜单照片交给 Claude，按 MENU_SCHEMA 的格式拿回菜品列表（还没清洗）。 */
export async function readMenuPhoto(apiKey: string, jpeg: Buffer, categories: readonly string[]) {
  const client = new Anthropic({ apiKey, timeout: 100_000, maxRetries: 1 });
  const response = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 16000,
    // Claude 偶尔会出于安全原因拒绝回答；「default」表示自动换一个模型再试一次。
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low', format: { type: 'json_schema', schema: MENU_SCHEMA } },
    messages: [
      {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpeg.toString('base64') } },
          { type: 'text', text: buildPrompt(categories) },
        ],
      },
    ],
  });
  if (response.stop_reason === 'refusal') throw new MenuReadError('Claude declined to read this photo.');
  if (response.stop_reason === 'max_tokens') throw new MenuReadError('The menu is too long to read in one go.');
  const text = response.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new MenuReadError('Could not understand the answer from Claude.');
  }
  return { parsed, usage: response.usage, model: response.model };
}
