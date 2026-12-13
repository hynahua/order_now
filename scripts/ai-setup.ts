/**
 * 一条命令接好 Claude：npm run ai:setup
 * 1. 问你要 Claude API key（sk-ant- 开头，在 console.anthropic.com → API keys 创建）
 * 2. 先用它问一次 Claude「这个模型在不在」，确认 key 能用
 * 3. 存进 AWS Secrets Manager。不用重新部署，立刻生效。
 */
import Anthropic from '@anthropic-ai/sdk';
import { PutSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { DEFAULT_REGION } from '../infra/lib/config.ts';
import { MODEL } from '../src/ai/claude.ts';
import { readStackOutputs, requireOutput } from './outputs.ts';
import { ask } from './prompt.ts';

async function main() {
  const secretArn = requireOutput(readStackOutputs(), 'AnthropicSecretArn');
  const apiKey = await ask('粘贴 Claude API key（sk-ant- 开头，输入时不显示）：', true);
  if (!apiKey.startsWith('sk-ant-')) throw new Error('这不像 Claude API key。请到 console.anthropic.com → API keys 复制（sk-ant- 开头）。');

  const model = await new Anthropic({ apiKey }).models.retrieve(MODEL);
  console.log(`✓ key 可用（能用 ${model.display_name}）`);

  await new SecretsManagerClient({ region: DEFAULT_REGION }).send(
    new PutSecretValueCommand({ SecretId: secretArn, SecretString: JSON.stringify({ apiKey }) }),
  );
  console.log('✓ key 已存进 AWS Secrets Manager');
  console.log('\nAI menu import is ready. 后厨页面 Menu → Import from photo 试试。');
}

if (import.meta.main) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
