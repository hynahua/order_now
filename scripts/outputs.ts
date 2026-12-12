import { readFileSync } from 'node:fs';

/** 读 `npm run infra:deploy` 写出的 cdk-outputs.json，拿到部署后的网址等。 */
export function readStackOutputs(stage = process.env['STAGE'] ?? 'dev'): Record<string, string> {
  let raw: string;
  try {
    raw = readFileSync('cdk-outputs.json', 'utf8');
  } catch {
    throw new Error('找不到 cdk-outputs.json。请先运行 npm run infra:deploy。');
  }
  const all = JSON.parse(raw) as Record<string, Record<string, string>>;
  const outputs = all[`order-now-${stage}`];
  if (!outputs) throw new Error(`cdk-outputs.json 里没有 order-now-${stage} 栈的输出。`);
  return outputs;
}

export function requireOutput(outputs: Record<string, string>, key: string): string {
  const v = outputs[key];
  if (!v) throw new Error(`部署输出里缺少 ${key}，请先运行 npm run infra:deploy。`);
  return v;
}
