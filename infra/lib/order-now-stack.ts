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
import { Architecture, Runtime } from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import type { NodejsFunctionProps } from 'aws-cdk-lib/aws-lambda-nodejs';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { BlockPublicAccess, Bucket, BucketEncryption } from 'aws-cdk-lib/aws-s3';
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
  readonly distribution: Distribution;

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

    // ---------- 接口：HTTP API + Lambda ----------
    const menuFn = this.lambda('MenuFunction', 'src/menu/handler.ts', 'GET /api/menu/{token}：扫码后读菜单');
    this.table.grantReadData(menuFn);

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

    // 第 3 步：后厨接口，要员工登录。令牌放在 x-auth-token 头里
    // （CloudFront 转发 Authorization 头有限制，用自定义头最省事）。
    const kitchenFn = this.lambda('KitchenFunction', 'src/kitchen/handler.ts', '后厨：看单、推进状态、标记卖完');
    this.table.grantReadWriteData(kitchenFn);
    canPush(kitchenFn);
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
    ] as const) {
      this.api.addRoutes({ path, methods: [method], integration: kitchenIntegration, authorizer: staffAuthorizer });
    }

    // ---------- 网页：S3 + CloudFront ----------
    const siteBucket = new Bucket(this, 'SiteBucket', {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    const apiOrigin = new HttpOrigin(`${this.api.apiId}.execute-api.${this.region}.amazonaws.com`);

    this.distribution = new Distribution(this, 'Distribution', {
      comment: `${PROJECT_NAME}-${stage}`,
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
        Source.jsonData('config.json', {
          region: this.region,
          userPoolClientId: userPoolClient.userPoolClientId,
          wsUrl: wsStage.url,
        }),
      ],
      destinationBucket: siteBucket,
      // 浏览器每次都先问一下有没有新版本，部署后刷新就能看到最新页面。
      cacheControl: [CacheControl.fromString('no-cache')],
      distribution: this.distribution,
      distributionPaths: ['/*'],
      memoryLimit: 256,
    });

    // ---------- 输出：部署完在终端里能看到 ----------
    new CfnOutput(this, 'StageParameterName', { value: stageParam.parameterName });
    new CfnOutput(this, 'TableName', { value: this.table.tableName });
    new CfnOutput(this, 'ApiUrl', { value: this.api.apiEndpoint });
    new CfnOutput(this, 'WebSocketUrl', { value: wsStage.url });
    new CfnOutput(this, 'UserPoolId', { value: userPool.userPoolId });
    new CfnOutput(this, 'UserPoolClientId', { value: userPoolClient.userPoolClientId });
    new CfnOutput(this, 'SiteUrl', {
      value: `https://${this.distribution.distributionDomainName}`,
      description: '顾客网页地址。桌码二维码就指向这里加 ?t=<令牌>',
    });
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
