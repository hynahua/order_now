import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { DEFAULT_REGION } from '../../infra/lib/config.ts';
import { OrderNowStack } from '../../infra/lib/order-now-stack.ts';

function synth(stage = 'dev', cdn = false) {
  const app = new App();
  const stack = new OrderNowStack(app, `order-now-${stage}`, {
    stage,
    cdn,
    env: { region: DEFAULT_REGION },
  });
  return { stack, template: Template.fromStack(stack) };
}

// 打包 Lambda 要几秒，整个文件只 synth 一次。
let dev: ReturnType<typeof synth>;
let cdnStack: ReturnType<typeof synth>;
before(() => {
  dev = synth('dev');
  cdnStack = synth('dev', true);
});

describe('OrderNowStack 基础', () => {
  it('部署到悉尼区域', () => {
    assert.equal(dev.stack.region, 'ap-southeast-2');
  });

  it('部署标记 SSM 参数，名字带项目名和环境', () => {
    dev.template.resourceCountIs('AWS::SSM::Parameter', 1);
    dev.template.hasResourceProperties('AWS::SSM::Parameter', {
      Name: '/order-now/dev/stage',
      Type: 'String',
      Value: 'dev',
      Tags: { Project: 'order-now', Stage: 'dev' },
    });
  });
});

describe('第 1 步：扫码看菜单', () => {
  it('一张按需计费的 DynamoDB 表，带 GSI1 和 TTL，删栈时一起删', () => {
    dev.template.resourceCountIs('AWS::DynamoDB::Table', 1);
    dev.template.hasResource('AWS::DynamoDB::Table', {
      DeletionPolicy: 'Delete',
      Properties: Match.objectLike({
        TableName: 'order-now-dev',
        BillingMode: 'PAY_PER_REQUEST',
        KeySchema: [
          { AttributeName: 'PK', KeyType: 'HASH' },
          { AttributeName: 'SK', KeyType: 'RANGE' },
        ],
        GlobalSecondaryIndexes: Match.arrayWith([Match.objectLike({ IndexName: 'GSI1' })]),
        TimeToLiveSpecification: { AttributeName: 'expiresAt', Enabled: true },
      }),
    });
  });

  it('菜单 Lambda 用 Node 24 + ARM，知道表名', () => {
    dev.template.hasResourceProperties('AWS::Lambda::Function', {
      Runtime: 'nodejs24.x',
      Architectures: ['arm64'],
      Environment: { Variables: Match.objectLike({ TABLE_NAME: Match.anyValue() }) },
    });
  });

  it('有 GET /api/menu/{token} 路由', () => {
    dev.template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
      RouteKey: 'GET /api/menu/{token}',
    });
  });

  it('默认不建 CloudFront（新账号要先验证），网页由 Lambda 从 HTTP API 返回', () => {
    dev.template.resourceCountIs('AWS::CloudFront::Distribution', 0);
    dev.template.hasResourceProperties('AWS::ApiGatewayV2::Route', { RouteKey: 'GET /' });
    dev.template.hasResourceProperties('AWS::ApiGatewayV2::Route', { RouteKey: 'GET /{file}' });
  });

  it('-c cdn=true 时：CloudFront 把 /api/* 转给接口，且不缓存', () => {
    cdnStack.template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        DefaultRootObject: 'index.html',
        CacheBehaviors: Match.arrayWith([
          Match.objectLike({
            PathPattern: '/api/*',
            CachePolicyId: '4135ea2d-6df8-44a3-9df3-4b5a84be39ad', // CachingDisabled
          }),
        ]),
      }),
    });
  });

  it('-c cdn=true 时：网页桶不公开', () => {
    cdnStack.template.hasResourceProperties('AWS::S3::Bucket', {
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
    });
  });

  it('部署时写入示范数据', () => {
    const seeds = dev.template.findResources('Custom::AWS');
    assert.ok(Object.keys(seeds).length >= 1);
  });

  it('Lambda 日志只保留一周', () => {
    dev.template.hasResourceProperties('AWS::Logs::LogGroup', { RetentionInDays: 7 });
  });

  it('输出网页地址，给二维码脚本用', () => {
    dev.template.hasOutput('SiteUrl', {});
  });
});

describe('第 2 步：下单', () => {
  it('表上有 GSI2，给后厨按天查单', () => {
    dev.template.hasResourceProperties('AWS::DynamoDB::Table', {
      GlobalSecondaryIndexes: Match.arrayWith([Match.objectLike({ IndexName: 'GSI2' })]),
    });
  });

  it('有下单和查订单两个路由', () => {
    dev.template.hasResourceProperties('AWS::ApiGatewayV2::Route', { RouteKey: 'POST /api/orders' });
    dev.template.hasResourceProperties('AWS::ApiGatewayV2::Route', { RouteKey: 'GET /api/orders/{orderId}' });
  });
});

describe('第 3 步：后厨和实时推送', () => {
  it('员工账号池：不开放注册，密码规则和提示一致', () => {
    dev.template.hasResourceProperties('AWS::Cognito::UserPool', {
      AdminCreateUserConfig: { AllowAdminCreateUserOnly: true },
      Policies: { PasswordPolicy: Match.objectLike({ MinimumLength: 8, RequireSymbols: false }) },
    });
  });

  it('后厨接口都要登录', () => {
    const routes = dev.template.findResources('AWS::ApiGatewayV2::Route');
    const kitchen = Object.values(routes).filter((r) => String(r['Properties']['RouteKey']).includes('/api/kitchen/'));
    assert.equal(kitchen.length, 10);
    for (const r of kitchen) assert.equal(r['Properties']['AuthorizationType'], 'JWT');
  });

  it('顾客接口不需要登录', () => {
    dev.template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
      RouteKey: 'POST /api/orders',
      AuthorizationType: 'NONE',
    });
  });

  it('有 WebSocket API 和 prod 阶段', () => {
    dev.template.hasResourceProperties('AWS::ApiGatewayV2::Api', { ProtocolType: 'WEBSOCKET' });
    dev.template.hasResourceProperties('AWS::ApiGatewayV2::Stage', { StageName: 'prod', AutoDeploy: true });
  });

  it('下单、后厨、推送 Lambda 知道往哪推送', () => {
    const fns = Object.values(dev.template.findResources('AWS::Lambda::Function')).filter(
      (f) => f['Properties']['Environment']?.['Variables']?.['WS_CALLBACK_URL'],
    );
    assert.equal(fns.length, 3);
  });
});

describe('第 4 步：付款', () => {
  it('Stripe 密钥放在 Secrets Manager', () => {
    dev.template.hasResourceProperties('AWS::SecretsManager::Secret', { Name: 'order-now/dev/stripe' });
  });

  it('有付款和 webhook 路由，webhook 不需要登录（靠签名验证）', () => {
    dev.template.hasResourceProperties('AWS::ApiGatewayV2::Route', { RouteKey: 'POST /api/orders/{orderId}/pay' });
    dev.template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
      RouteKey: 'POST /api/stripe/webhook',
      AuthorizationType: 'NONE',
    });
  });

  it('「已付款」事件：EventBridge 规则 → SQS，失败 3 次进死信队列', () => {
    dev.template.hasResourceProperties('AWS::Events::Rule', {
      EventPattern: { source: ['order-now'], 'detail-type': ['OrderPaid'] },
    });
    dev.template.hasResourceProperties('AWS::SQS::Queue', {
      RedrivePolicy: Match.objectLike({ maxReceiveCount: 3 }),
    });
  });

  it('推送 Lambda 从队列取消息，失败只重试那一条', () => {
    dev.template.hasResourceProperties('AWS::Lambda::EventSourceMapping', {
      FunctionResponseTypes: ['ReportBatchItemFailures'],
    });
  });
});

describe('第 5 步：后台和菜品照片', () => {
  it('照片桶完全私有、只走 HTTPS，原图 1 天后自动删', () => {
    dev.template.hasResourceProperties('AWS::S3::Bucket', {
      PublicAccessBlockConfiguration: Match.objectLike({ BlockPublicPolicy: true, RestrictPublicBuckets: true }),
      LifecycleConfiguration: {
        Rules: [Match.objectLike({ Prefix: 'uploads/', ExpirationInDays: 1 }), Match.objectLike({ Prefix: 'imports/', ExpirationInDays: 1 })],
      },
      CorsConfiguration: { CorsRules: [Match.objectLike({ AllowedMethods: ['PUT'] })] },
    });
  });
  it('uploads/ 下有新文件就触发缩图 Lambda', () => {
    dev.template.hasResourceProperties('Custom::S3BucketNotifications', {
      NotificationConfiguration: {
        LambdaFunctionConfigurations: Match.arrayWith([
          Match.objectLike({
            Events: ['s3:ObjectCreated:*'],
            Filter: { Key: { FilterRules: [{ Name: 'prefix', Value: 'uploads/' }] } },
          }),
        ]),
      },
    });
  });
  it('有加菜、改菜、删菜、传照片的路由', () => {
    const keys = Object.values(dev.template.findResources('AWS::ApiGatewayV2::Route')).map((r) => r['Properties']['RouteKey']);
    for (const k of [
      'POST /api/kitchen/menu',
      'PUT /api/kitchen/menu/{itemId}',
      'DELETE /api/kitchen/menu/{itemId}',
      'POST /api/kitchen/menu/{itemId}/photo',
    ]) {
      assert.ok(keys.includes(k), k);
    }
  });
  it('菜单和后厨 Lambda 知道照片桶在哪', () => {
    dev.template.hasResourceProperties('AWS::Lambda::Function', {
      Description: Match.stringLikeRegexp('扫码后读菜单'),
      Environment: { Variables: Match.objectLike({ MEDIA_BUCKET: Match.anyValue() }) },
    });
  });
});

describe('第 7 步：AI 菜单导入', () => {
  it('imports/ 下有新照片就触发导入 Lambda，超时 2 分钟，能读 Claude 密钥', () => {
    dev.template.hasResourceProperties('Custom::S3BucketNotifications', {
      NotificationConfiguration: {
        LambdaFunctionConfigurations: Match.arrayWith([
          Match.objectLike({ Filter: { Key: { FilterRules: [{ Name: 'prefix', Value: 'imports/' }] } } }),
        ]),
      },
    });
    dev.template.hasResourceProperties('AWS::Lambda::Function', {
      Description: Match.stringLikeRegexp('Claude 读菜单'),
      Timeout: 120,
      Environment: { Variables: Match.objectLike({ ANTHROPIC_SECRET_ARN: Match.anyValue() }) },
    });
    dev.template.hasResourceProperties('AWS::SecretsManager::Secret', { Name: 'order-now/dev/anthropic' });
  });
  it('有上传菜单照片、查草稿的路由', () => {
    const keys = Object.values(dev.template.findResources('AWS::ApiGatewayV2::Route')).map((r) => r['Properties']['RouteKey']);
    assert.ok(keys.includes('POST /api/kitchen/menu-import'));
    assert.ok(keys.includes('GET /api/kitchen/menu-import/{importId}'));
  });
});

describe('第 6 步：优化练习', () => {
  it('所有 Lambda 内存都不超过 512 MB（新账号上限）', () => {
    for (const fn of Object.values(dev.template.findResources('AWS::Lambda::Function'))) {
      assert.ok((fn['Properties']['MemorySize'] ?? 128) <= 512, String(fn['Properties']['Description']));
    }
  });
  it('菜单 Lambda 内存默认 512 MB，可以单独调小', () => {
    dev.template.hasResourceProperties('AWS::Lambda::Function', {
      Description: Match.stringLikeRegexp('扫码后读菜单'),
      MemorySize: 512,
    });
    const app = new App();
    const big = new OrderNowStack(app, 'order-now-mem', { stage: 'mem', menuMemoryMb: 256, env: { region: DEFAULT_REGION } });
    const t = Template.fromStack(big);
    t.hasResourceProperties('AWS::Lambda::Function', { Description: Match.stringLikeRegexp('扫码后读菜单'), MemorySize: 256 });
    t.hasResourceProperties('AWS::Lambda::Function', { Description: Match.stringLikeRegexp('POST /api/orders'), MemorySize: 512 });
  });
});

describe('换环境名', () => {
  it('参数名和表名跟着变', () => {
    const { template } = synth('test');
    template.hasResourceProperties('AWS::SSM::Parameter', { Name: '/order-now/test/stage' });
    template.hasResourceProperties('AWS::DynamoDB::Table', { TableName: 'order-now-test' });
  });
});
