/**
 * 出门前「关店不拆店」：npm run pause    回来后「重新开门」：npm run resume
 *
 * 关店做三件事，数据一样不删（菜单、照片、订单、密钥都还在）：
 * 1. 所有对外的 Lambda「同时最多能跑几个」设成 0 —— 有人敲门也没有厨师开工，不会产生 Lambda 费用。
 * 2. 网页/接口（HTTP API）和后厨实时通道（WebSocket）限流设成 0 —— 请求在门口直接被拒（429）。
 * 3. 关掉「从排队队列取消息」的开关，Lambda 不再去轮询 SQS。
 * CDK 自己用的内部 Lambda（部署时才跑）不动，否则以后没法部署。
 *
 * 注意：暂停期间如果要重新部署，先 npm run resume，部署完再 npm run pause。
 */
import { ApiGatewayV2Client, GetStagesCommand, UpdateStageCommand } from '@aws-sdk/client-apigatewayv2';
import { CloudFormationClient, ListStackResourcesCommand } from '@aws-sdk/client-cloudformation';
import type { StackResourceSummary } from '@aws-sdk/client-cloudformation';
import {
  DeleteFunctionConcurrencyCommand,
  LambdaClient,
  ListEventSourceMappingsCommand,
  PutFunctionConcurrencyCommand,
  UpdateEventSourceMappingCommand,
} from '@aws-sdk/client-lambda';
import { DEFAULT_REGION, PROJECT_NAME } from '../infra/lib/config.ts';

/** 我们自己写的、外面能触发的 Lambda（逻辑名的开头）。 */
export const OUR_FUNCTIONS = /^(Site|Menu|Orders|StripeWebhook|Push|Kitchen|Realtime|Resize|Import)Function/;

// AWS 账号默认的接口限流（每秒 10000 个、突发 5000 个），恢复时设回这个。
const OPEN = { ThrottlingRateLimit: 10000, ThrottlingBurstLimit: 5000 };
const CLOSED = { ThrottlingRateLimit: 0, ThrottlingBurstLimit: 0 };

async function listResources(cfn: CloudFormationClient, stackName: string) {
  const out: StackResourceSummary[] = [];
  let NextToken: string | undefined;
  do {
    const res = await cfn.send(new ListStackResourcesCommand({ StackName: stackName, NextToken }));
    out.push(...(res.StackResourceSummaries ?? []));
    NextToken = res.NextToken;
  } while (NextToken);
  return out;
}

export async function setPaused(paused: boolean, stage = process.env['STAGE'] ?? 'dev') {
  const stackName = `${PROJECT_NAME}-${stage}`;
  const cfn = new CloudFormationClient({ region: DEFAULT_REGION });
  const lambda = new LambdaClient({ region: DEFAULT_REGION });
  const apigw = new ApiGatewayV2Client({ region: DEFAULT_REGION });
  const resources = await listResources(cfn, stackName);

  const functions = resources.filter(
    (r) => r.ResourceType === 'AWS::Lambda::Function' && OUR_FUNCTIONS.test(r.LogicalResourceId ?? ''),
  );
  for (const fn of functions) {
    const FunctionName = fn.PhysicalResourceId!;
    if (paused) await lambda.send(new PutFunctionConcurrencyCommand({ FunctionName, ReservedConcurrentExecutions: 0 }));
    else await lambda.send(new DeleteFunctionConcurrencyCommand({ FunctionName }));
    const maps = await lambda.send(new ListEventSourceMappingsCommand({ FunctionName }));
    for (const m of maps.EventSourceMappings ?? []) {
      await lambda.send(new UpdateEventSourceMappingCommand({ UUID: m.UUID!, Enabled: !paused }));
    }
    console.log(`${paused ? '⏸' : '▶'}  Lambda ${fn.LogicalResourceId!.replace(/[0-9A-F]{8}$/, '')}`);
  }

  const apis = resources.filter((r) => r.ResourceType === 'AWS::ApiGatewayV2::Api');
  for (const api of apis) {
    const stages = await apigw.send(new GetStagesCommand({ ApiId: api.PhysicalResourceId! }));
    for (const s of stages.Items ?? []) {
      await apigw.send(
        new UpdateStageCommand({
          ApiId: api.PhysicalResourceId!,
          StageName: s.StageName!,
          DefaultRouteSettings: { ...s.DefaultRouteSettings, ...(paused ? CLOSED : OPEN) },
        }),
      );
      console.log(`${paused ? '⏸' : '▶'}  接口 ${api.LogicalResourceId!.replace(/[0-9A-F]{8}$/, '')} / ${s.StageName}`);
    }
  }
  if (functions.length === 0) throw new Error(`在 ${stackName} 里没找到 Lambda，栈名对吗？`);
  return { functions: functions.length, apis: apis.length };
}

if (import.meta.main) {
  const mode = process.argv[2];
  if (mode !== 'pause' && mode !== 'resume') {
    console.error('用法：npm run pause 或 npm run resume');
    process.exit(1);
  }
  setPaused(mode === 'pause')
    .then(({ functions, apis }) => {
      console.log(
        mode === 'pause'
          ? `\n✓ 已暂停：${functions} 个 Lambda 和 ${apis} 个接口都关了，数据都还在。打开网页应该看到 {"message":"Too Many Requests"}。\n  回来后运行 npm run resume。`
          : `\n✓ 已恢复：${functions} 个 Lambda 和 ${apis} 个接口重新开门。等 1 分钟再扫码。`,
      );
    })
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : err);
      process.exit(1);
    });
}
