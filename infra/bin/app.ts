import { App } from 'aws-cdk-lib';
import { DEFAULT_REGION, PROJECT_NAME } from '../lib/config.ts';
import { OrderNowStack } from '../lib/order-now-stack.ts';

const app = new App();

// 用 `cdk synth -c stage=xxx` 切换环境，默认 dev。
const stageContext: unknown = app.node.tryGetContext('stage');
const stage = typeof stageContext === 'string' && stageContext !== '' ? stageContext : 'dev';

// 账号取当前登录的 AWS 身份（aws sso login 之后 CDK 会自动带上）；没登录时 synth 也能跑。
const account = process.env['CDK_DEFAULT_ACCOUNT'];

new OrderNowStack(app, `${PROJECT_NAME}-${stage}`, {
  stage,
  env: account ? { account, region: DEFAULT_REGION } : { region: DEFAULT_REGION },
});
