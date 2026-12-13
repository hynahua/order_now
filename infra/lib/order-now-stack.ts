import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CfnOutput, Duration, RemovalPolicy, Stack, Tags } from 'aws-cdk-lib';
import type { StackProps } from 'aws-cdk-lib';
import { HttpApi, HttpMethod, WebSocketApi, WebSocketStage } from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpUserPoolAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration, WebSocketLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import { AccountRecovery, StringAttribute, UserPool } from 'aws-cdk-lib/aws-cognito';
import {
  AllowedMethods,
  CachePolicy,
  Distribution,
  OriginRequestPolicy,
  ViewerProtocolPolicy,
} from 'aws-cdk-lib/aws-cloudfront';
import { HttpOrigin, S3BucketOrigin } from 'aws-cdk-lib/aws-cloudfront-origins';
import { AttributeType, BillingMode, Table } from 'aws-cdk-lib/aws-dynamodb';
import { EventBus, Rule } from 'aws-cdk-lib/aws-events';
import { SqsQueue } from 'aws-cdk-lib/aws-events-targets';
import { Architecture, Runtime } from 'aws-cdk-lib/aws-lambda';
import { SqsEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import { Secret } from 'aws-cdk-lib/aws-secretsmanager';
import { Queue } from 'aws-cdk-lib/aws-sqs';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import type { NodejsFunctionProps } from 'aws-cdk-lib/aws-lambda-nodejs';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { BlockPublicAccess, Bucket, BucketEncryption, EventType, HttpMethods } from 'aws-cdk-lib/aws-s3';
import { LambdaDestination } from 'aws-cdk-lib/aws-s3-notifications';
import { BucketDeployment, CacheControl, Source } from 'aws-cdk-lib/aws-s3-deployment';
import { StringParameter } from 'aws-cdk-lib/aws-ssm';
import { AwsCustomResource, AwsCustomResourcePolicy, PhysicalResourceId } from 'aws-cdk-lib/custom-resources';
import { marshall } from '@aws-sdk/util-dynamodb';
import type { Construct } from 'constructs';
import { demoSeedItems } from '../seed/demo-restaurant.ts';
import { PROJECT_NAME, SSM_PREFIX } from './config.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** DynamoDB 一次批量写最多 25 条。 */
const BATCH_SIZE = 25;

export interface OrderNowStackProps extends StackProps {
  /** 环境名，比如 dev。会写进标签、表名和 SSM 参数。 */
  readonly stage: string;
  /**
   * true：网页放 S3，前面套 CloudFront（全球加速，计划里的做法）。
   * false（默认）：网页由一个 Lambda 直接返回，不需要 CloudFront。
   * 新账号要先经 AWS Support 验证才能建 CloudFront，验证下来后用 `-c cdn=true` 部署切换。
   */
  readonly cdn?: boolean;
  /**
   * 第 6 步优化练习：菜单 Lambda 的内存（MB），默认 512。
   * Lambda 的 CPU 跟内存按比例给，内存翻倍 = CPU 翻倍，冷启动和处理通常更快，但每毫秒更贵。
   */
  readonly menuMemoryMb?: number;
}

/**
 * 整个扫码点单 App 的栈。
 *
 * 第 1 步：DynamoDB 单表 + 示范数据、菜单接口（HTTP API + Lambda）、
 * 顾客网页（S3 + CloudFront）。CloudFront 把 `/api/*` 转给接口，其余给网页，
 * 这样网页和接口是同一个网址，不用处理跨域。
 */
export class OrderNowStack extends Stack {
  readonly table: Table;
  readonly api: HttpApi;
  readonly distribution: Distribution | undefined;
  readonly siteUrl: string;

  constructor(scope: Construct, id: string, props: OrderNowStackProps) {
    super(scope, id, props);
    const { stage } = props;

    Tags.of(this).add('Project', PROJECT_NAME);
    Tags.of(this).add('Stage', stage);

    // ---------- 第 0 步：部署标记 ----------
    const stageParam = new StringParameter(this, 'StageParameter', {
      parameterName: `${SSM_PREFIX}/${stage}/stage`,
      stringValue: stage,
      description: `${PROJECT_NAME} 部署标记：能读到它说明栈已经部署成功`,
    });

    // ---------- 数据：DynamoDB 单表 ----------
    this.table = new Table(this, 'Table', {
      tableName: `${PROJECT_NAME}-${stage}`,
      partitionKey: { name: 'PK', type: AttributeType.STRING },
      sortKey: { name: 'SK', type: AttributeType.STRING },
      billingMode: BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'expiresAt',
      // 练手项目：cdk destroy 时连表一起删，不留收费资源。
      removalPolicy: RemovalPolicy.DESTROY,
    });
    this.table.addGlobalSecondaryIndex({
      indexName: 'GSI1',
      partitionKey: { name: 'GSI1PK', type: AttributeType.STRING },
      sortKey: { name: 'GSI1SK', type: AttributeType.STRING },
    });
    // 第 2 步：后厨按「餐厅 + 日期」查当天的单。
    this.table.addGlobalSecondaryIndex({
      indexName: 'GSI2',
      partitionKey: { name: 'GSI2PK', type: AttributeType.STRING },
      sortKey: { name: 'GSI2SK', type: AttributeType.STRING },
    });

    this.seedDemoData();

    // ---------- 第 3 步：员工登录（Cognito）----------
    // 员工账号不开放注册，用 npm run kitchen:add-user 建。
    const userPool = new UserPool(this, 'StaffUserPool', {
      userPoolName: `${PROJECT_NAME}-${stage}-staff`,
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      customAttributes: { restaurantId: new StringAttribute({ mutable: true }) },
      passwordPolicy: { minLength: 8, requireLowercase: true, requireUppercase: true, requireDigits: true, requireSymbols: false },
      accountRecovery: AccountRecovery.NONE,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const userPoolClient = userPool.addClient('KitchenWebClient', {
      authFlows: { userPassword: true },
      generateSecret: false,
      idTokenValidity: Duration.hours(8),
      refreshTokenValidity: Duration.days(7),
    });

    // ---------- 第 3 步：实时推送（WebSocket API）----------
    const realtimeFn = this.lambda('RealtimeFunction', 'src/realtime/handler.ts', 'WebSocket 连接、断开、心跳', {
      environment: {
        TABLE_NAME: this.table.tableName,
        USER_POOL_ID: userPool.userPoolId,
        USER_POOL_CLIENT_ID: userPoolClient.userPoolClientId,
      },
    });
    this.table.grantReadWriteData(realtimeFn);
    const realtimeIntegration = new WebSocketLambdaIntegration('RealtimeIntegration', realtimeFn);
    const wsApi = new WebSocketApi(this, 'WebSocketApi', {
      apiName: `${PROJECT_NAME}-${stage}-realtime`,
      connectRouteOptions: { integration: realtimeIntegration },
      disconnectRouteOptions: { integration: realtimeIntegration },
      defaultRouteOptions: { integration: realtimeIntegration },
    });
    const wsStage = new WebSocketStage(this, 'WebSocketStage', { webSocketApi: wsApi, stageName: 'prod', autoDeploy: true });
    /** 会往页面推消息的 Lambda 都加这两样：推送地址 + 推送权限。 */
    const canPush = (fn: NodejsFunction) => {
      fn.addEnvironment('WS_CALLBACK_URL', wsStage.callbackUrl);
      wsStage.grantManagementApiAccess(fn);
    };

    // ---------- 第 5 步：菜品照片（S3）----------
    // 桶完全私有：网页上传和显示图片都用 Lambda 签发的临时链接（预签名链接）。
    const media = new Bucket(this, 'MediaBucket', {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      // 后厨网页直接把照片 PUT 到 S3，需要允许跨域。
      cors: [{ allowedMethods: [HttpMethods.PUT], allowedOrigins: ['*'], allowedHeaders: ['*'], maxAge: 3000 }],
      // 原图缩完就没用了，1 天后自动删，省存储费。
      lifecycleRules: [
        { prefix: 'uploads/', expiration: Duration.days(1) },
        { prefix: 'imports/', expiration: Duration.days(1) }, // 第 7 步的菜单照片，读完就没用了
      ],
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });
    const resizeFn = this.lambda('ResizeFunction', 'src/media/resize-handler.ts', 'S3 事件：新照片缩成小图', {
      // 缩图吃 CPU，本来想给 1024 MB；但新账号的 Lambda 内存上限是 512 MB（2026-12-13 部署时被拒），先用默认的 512。
      timeout: Duration.seconds(30),
    });
    this.table.grantReadWriteData(resizeFn);
    media.grantRead(resizeFn, 'uploads/*');
    media.grantPut(resizeFn, 'images/*');
    media.addEventNotification(EventType.OBJECT_CREATED, new LambdaDestination(resizeFn), { prefix: 'uploads/' });

    // ---------- 第 7 步：AI 菜单导入（Claude）----------
    // 和照片一样：网页把菜单照片传进 imports/，S3 叫 ImportFunction，它调 Claude 读出草稿存进表。
    // 保险箱里先放占位值；npm run ai:setup 会写入真的 API key。
    const anthropicSecret = new Secret(this, 'AnthropicSecret', {
      secretName: `${PROJECT_NAME}/${stage}/anthropic`,
      description: 'Claude API key，用 npm run ai:setup 写入',
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const importFn = this.lambda('ImportFunction', 'src/ai/import-handler.ts', 'S3 事件：Claude 读菜单照片，生成菜品草稿', {
      timeout: Duration.minutes(2), // Claude 读一张菜单要十几到几十秒
      environment: { TABLE_NAME: this.table.tableName, ANTHROPIC_SECRET_ARN: anthropicSecret.secretArn },
    });
    this.table.grantReadWriteData(importFn);
    anthropicSecret.grantRead(importFn);
    media.grantRead(importFn, 'imports/*');
    media.addEventNotification(EventType.OBJECT_CREATED, new LambdaDestination(importFn), { prefix: 'imports/' });

    // ---------- 接口：HTTP API + Lambda ----------
    const menuFn = this.lambda('MenuFunction', 'src/menu/handler.ts', 'GET /api/menu/{token}：扫码后读菜单', {
      memorySize: props.menuMemoryMb ?? 512,
    });
    this.table.grantReadData(menuFn);
    menuFn.addEnvironment('MEDIA_BUCKET', media.bucketName);
    media.grantRead(menuFn, 'images/*');

    this.api = new HttpApi(this, 'HttpApi', {
      apiName: `${PROJECT_NAME}-${stage}`,
      description: '扫码点单接口',
    });
    this.api.addRoutes({
      path: '/api/menu/{token}',
      methods: [HttpMethod.GET],
      integration: new HttpLambdaIntegration('MenuIntegration', menuFn),
    });

    // 第 2 步：下单和查订单
    const ordersFn = this.lambda('OrdersFunction', 'src/orders/handler.ts', 'POST /api/orders、GET /api/orders/{orderId}');
    this.table.grantReadWriteData(ordersFn);
    canPush(ordersFn);
    const ordersIntegration = new HttpLambdaIntegration('OrdersIntegration', ordersFn);
    this.api.addRoutes({ path: '/api/orders', methods: [HttpMethod.POST], integration: ordersIntegration });
    this.api.addRoutes({ path: '/api/orders/{orderId}', methods: [HttpMethod.GET], integration: ordersIntegration });

    // ---------- 第 4 步：付款（Stripe）----------
    // 保险箱里先放一个占位值；npm run stripe:setup 会写入真的密钥。
    const stripeSecret = new Secret(this, 'StripeSecret', {
      secretName: `${PROJECT_NAME}/${stage}/stripe`,
      description: 'Stripe 测试密钥和 webhook 签名密钥，用 npm run stripe:setup 写入',
      removalPolicy: RemovalPolicy.DESTROY,
    });
    stripeSecret.grantRead(ordersFn);
    ordersFn.addEnvironment('STRIPE_SECRET_ARN', stripeSecret.secretArn);
    this.api.addRoutes({ path: '/api/orders/{orderId}/pay', methods: [HttpMethod.POST], integration: ordersIntegration });

    // 「订单已付款」事件：webhook → EventBridge → SQS（失败 3 次进死信队列）→ 推送 Lambda
    const bus = new EventBus(this, 'EventBus', { eventBusName: `${PROJECT_NAME}-${stage}` });
    const deadLetters = new Queue(this, 'OrderPaidDLQ', { retentionPeriod: Duration.days(14) });
    const orderPaidQueue = new Queue(this, 'OrderPaidQueue', {
      visibilityTimeout: Duration.seconds(60),
      deadLetterQueue: { queue: deadLetters, maxReceiveCount: 3 },
    });
    new Rule(this, 'OrderPaidRule', {
      eventBus: bus,
      eventPattern: { source: ['order-now'], detailType: ['OrderPaid'] },
      targets: [new SqsQueue(orderPaidQueue)],
    });

    const webhookFn = this.lambda('StripeWebhookFunction', 'src/payments/webhook-handler.ts', 'POST /api/stripe/webhook：Stripe 付款通知');
    this.table.grantReadWriteData(webhookFn);
    stripeSecret.grantRead(webhookFn);
    bus.grantPutEventsTo(webhookFn);
    webhookFn.addEnvironment('STRIPE_SECRET_ARN', stripeSecret.secretArn);
    webhookFn.addEnvironment('EVENT_BUS_NAME', bus.eventBusName);
    this.api.addRoutes({
      path: '/api/stripe/webhook',
      methods: [HttpMethod.POST],
      integration: new HttpLambdaIntegration('StripeWebhookIntegration', webhookFn),
    });

    const pushFn = this.lambda('PushFunction', 'src/push/handler.ts', '从队列取「已付款」事件推给后厨');
    this.table.grantReadWriteData(pushFn); // 读订单 + 清理断开的连接
    canPush(pushFn);
    pushFn.addEventSource(new SqsEventSource(orderPaidQueue, { batchSize: 10, reportBatchItemFailures: true }));

    // 第 3 步：后厨接口，要员工登录。令牌放在 x-auth-token 头里
    // （CloudFront 转发 Authorization 头有限制，用自定义头最省事）。
    const kitchenFn = this.lambda('KitchenFunction', 'src/kitchen/handler.ts', '后厨：看单、推进状态、标记卖完');
    this.table.grantReadWriteData(kitchenFn);
    canPush(kitchenFn);
    kitchenFn.addEnvironment('MEDIA_BUCKET', media.bucketName);
    media.grantRead(kitchenFn, 'images/*');
    media.grantPut(kitchenFn, 'uploads/*'); // 签上传链接要有上传权限
    media.grantPut(kitchenFn, 'imports/*');
    const staffAuthorizer = new HttpUserPoolAuthorizer('StaffAuthorizer', userPool, {
      userPoolClients: [userPoolClient],
      identitySource: ['$request.header.x-auth-token'],
    });
    const kitchenIntegration = new HttpLambdaIntegration('KitchenIntegration', kitchenFn);
    for (const [path, method] of [
      ['/api/kitchen/orders', HttpMethod.GET],
      ['/api/kitchen/orders/{orderId}/status', HttpMethod.POST],
      ['/api/kitchen/menu', HttpMethod.GET],
      ['/api/kitchen/menu/{itemId}/sold-out', HttpMethod.POST],
      ['/api/kitchen/menu', HttpMethod.POST],
      ['/api/kitchen/menu/{itemId}', HttpMethod.PUT],
      ['/api/kitchen/menu/{itemId}', HttpMethod.DELETE],
      ['/api/kitchen/menu/{itemId}/photo', HttpMethod.POST],
      ['/api/kitchen/menu-import', HttpMethod.POST],
      ['/api/kitchen/menu-import/{importId}', HttpMethod.GET],
    ] as const) {
      this.api.addRoutes({ path, methods: [method], integration: kitchenIntegration, authorizer: staffAuthorizer });
    }

    // ---------- 网页 ----------
    const siteConfig = {
      region: this.region,
      userPoolClientId: userPoolClient.userPoolClientId,
      wsUrl: wsStage.url,
    };
    if (props.cdn) {
      this.distribution = this.cdnSite(siteConfig);
      this.siteUrl = `https://${this.distribution.distributionDomainName}`;
    } else {
      this.distribution = undefined;
      this.siteUrl = this.lambdaSite(siteConfig);
    }

    // 付款完成后 Stripe 要跳回我们的网页，所以下单 Lambda 需要知道网址。
    ordersFn.addEnvironment('SITE_URL', this.siteUrl);

    // ---------- 输出：部署完在终端里能看到 ----------
    new CfnOutput(this, 'StageParameterName', { value: stageParam.parameterName });
    new CfnOutput(this, 'TableName', { value: this.table.tableName });
    new CfnOutput(this, 'ApiUrl', { value: this.api.apiEndpoint });
    new CfnOutput(this, 'WebSocketUrl', { value: wsStage.url });
    new CfnOutput(this, 'UserPoolId', { value: userPool.userPoolId });
    new CfnOutput(this, 'UserPoolClientId', { value: userPoolClient.userPoolClientId });
    new CfnOutput(this, 'StripeSecretArn', { value: stripeSecret.secretArn });
    new CfnOutput(this, 'OrderPaidDeadLetterQueue', { value: deadLetters.queueName });
    new CfnOutput(this, 'MediaBucketName', { value: media.bucketName });
    new CfnOutput(this, 'AnthropicSecretArn', { value: anthropicSecret.secretArn });
    new CfnOutput(this, 'SiteUrl', {
      value: this.siteUrl,
      description: '顾客网页地址。桌码二维码就指向这里加 ?t=<令牌>',
    });
  }

  /** 网页方案一：S3 + CloudFront，`/api/*` 转给 HTTP API，网页和接口同一个网址。 */
  private cdnSite(config: Record<string, string>): Distribution {
    const siteBucket = new Bucket(this, 'SiteBucket', {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    const apiOrigin = new HttpOrigin(`${this.api.apiId}.execute-api.${this.region}.amazonaws.com`);

    const distribution = new Distribution(this, 'Distribution', {
      comment: this.stackName,
      defaultRootObject: 'index.html',
      defaultBehavior: {
        origin: S3BucketOrigin.withOriginAccessControl(siteBucket),
        viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: CachePolicy.CACHING_OPTIMIZED,
      },
      additionalBehaviors: {
        '/api/*': {
          origin: apiOrigin,
          viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          allowedMethods: AllowedMethods.ALLOW_ALL,
          // 接口先不缓存，第 6 步优化练习再量再改。
          cachePolicy: CachePolicy.CACHING_DISABLED,
          originRequestPolicy: OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
        },
      },
    });

    new BucketDeployment(this, 'DeploySite', {
      sources: [
        Source.asset(join(ROOT, 'web')),
        // 网页需要知道的部署信息（WebSocket 地址、登录用的 ID），部署时生成。
        Source.jsonData('config.json', config),
      ],
      destinationBucket: siteBucket,
      // 浏览器每次都先问一下有没有新版本，部署后刷新就能看到最新页面。
      cacheControl: [CacheControl.fromString('no-cache')],
      distribution,
      distributionPaths: ['/*'],
      memoryLimit: 256,
    });
    return distribution;
  }

  /**
   * 网页方案二（默认）：HTTP API 上加 `GET /` 和 `GET /{file}`，由一个 Lambda 返回 web/ 里的文件。
   * 网页和接口仍是同一个网址（execute-api 开头），不需要 CloudFront。
   */
  private lambdaSite(config: Record<string, string>): string {
    const siteFn = this.lambda('SiteFunction', 'src/site/handler.ts', '返回网页文件（不用 CloudFront 时）', {
      environment: { USER_POOL_CLIENT_ID: config['userPoolClientId']!, WS_URL: config['wsUrl']! },
      bundling: {
        minify: true,
        externalModules: [],
        commandHooks: {
          beforeBundling: () => [],
          beforeInstall: () => [],
          afterBundling: (_in: string, outputDir: string) => [`cp -R "${join(ROOT, 'web')}" "${outputDir}/web"`],
        },
      },
    });
    const integration = new HttpLambdaIntegration('SiteIntegration', siteFn);
    this.api.addRoutes({ path: '/', methods: [HttpMethod.GET], integration });
    this.api.addRoutes({ path: '/{file}', methods: [HttpMethod.GET], integration });
    return this.api.apiEndpoint;
  }

  /** 统一的 Lambda 设置：Node 24、ARM（更便宜）、日志只留一周。 */
  protected lambda(id: string, entry: string, description: string, extra: Partial<NodejsFunctionProps> = {}) {
    const logGroup = new LogGroup(this, `${id}Logs`, {
      retention: RetentionDays.ONE_WEEK,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    return new NodejsFunction(this, id, {
      entry: join(ROOT, entry),
      handler: 'handler',
      runtime: Runtime.NODEJS_24_X,
      architecture: Architecture.ARM_64,
      memorySize: 512,
      timeout: Duration.seconds(10),
      description,
      logGroup,
      environment: { TABLE_NAME: this.table.tableName },
      bundling: {
        minify: true,
        sourceMap: false,
        // AWS SDK 也打进包里，不依赖 Lambda 自带的版本。
        externalModules: [],
      },
      ...extra,
    });
  }

  /**
   * 部署时把示范餐厅写进表里。原理：CDK 建一个临时的小 Lambda，替我们调用 DynamoDB 的 BatchWriteItem。
   * 数据一变（指纹变了）就再写一次；同一个主键会被覆盖，不会重复。
   */
  private seedDemoData() {
    const items = demoSeedItems();
    const fingerprint = createHash('sha256').update(JSON.stringify(items)).digest('hex').slice(0, 16);

    for (let i = 0; i < items.length; i += BATCH_SIZE) {
      const batch = items.slice(i, i + BATCH_SIZE);
      const call = {
        service: 'DynamoDB',
        action: 'batchWriteItem',
        parameters: {
          RequestItems: {
            [this.table.tableName]: batch.map((item) => ({
              PutRequest: { Item: marshall(item, { removeUndefinedValues: true }) },
            })),
          },
        },
        physicalResourceId: PhysicalResourceId.of(`seed-${fingerprint}-${i}`),
      };
      const seed = new AwsCustomResource(this, `SeedDemoData${i / BATCH_SIZE}`, {
        onCreate: call,
        onUpdate: call,
        policy: AwsCustomResourcePolicy.fromSdkCalls({ resources: [this.table.tableArn] }),
        installLatestAwsSdk: false,
      });
      seed.node.addDependency(this.table);
    }
  }
}
