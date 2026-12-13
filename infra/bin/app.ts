import { App } from 'aws-cdk-lib';
import { DEFAULT_REGION, PROJECT_NAME } from '../lib/config.ts';
import { OrderNowStack } from '../lib/order-now-stack.ts';

const app = new App();

// 用 `cdk synth -c stage=xxx` 切换环境，默认 dev。
const stageContext: unknown = app.node.tryGetContext('stage');
const stage = typeof stageContext === 'string' && stageContext !== '' ? stageContext : 'dev';

// 账号取当前登录的 AWS 身份（aws sso login 之后 CDK 会自动带上）；没登录时 synth 也能跑。
const account = process.env['CDK_DEFAULT_ACCOUNT'];

// `-c cdn=true`：网页走 S3 + CloudFront（账号通过 AWS 验证后再开）；默认网页由 Lambda 返回。
const cdn = String(app.node.tryGetContext('cdn') ?? 'false') === 'true';

// 第 6 步：`-c menuMemory=256` 改菜单 Lambda 的内存，量前后差别。
// 注意：新账号的 Lambda 内存上限是 512 MB，超过会部署失败（可以在 Service Quotas 里申请提高）。
const menuMemory = Number(app.node.tryGetContext('menuMemory') ?? 512);
if (!Number.isInteger(menuMemory) || menuMemory < 128 || menuMemory > 10240) {
  throw new Error(`menuMemory must be a whole number of MB between 128 and 10240, got ${menuMemory}`);
}

new OrderNowStack(app, `${PROJECT_NAME}-${stage}`, {
  stage,
  cdn,
  menuMemoryMb: menuMemory,
  env: account ? { account, region: DEFAULT_REGION } : { region: DEFAULT_REGION },
});
