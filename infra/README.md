# infra：AWS 账号准备和部署

这一步对应计划里的「第 0 步 · 准备」。代码部分（CDK 骨架、测试、synth）已经在仓库里，下面这些要在你自己的电脑和 AWS 控制台上操作，做完一项勾一项。

区域一律用 **悉尼 `ap-southeast-2`**。

## 1. 账号收尾（控制台，用 root 登录）

- [ ] **看一眼账单**：Billing and Cost Management → Bills，确认以前的个人账号没有还在收费的旧资源（EC2、RDS、NAT Gateway、弹性 IP 最常见）。顺手在 Cost Explorer 里看最近 3 个月。
- [ ] **设 Budgets 告警**：Billing → Budgets → Create budget → 「Monthly cost budget」模板，金额 **10 USD**，填自己的邮箱。建议再加一条 80% 的「预测」告警，钱还没花出去就能收到邮件。
- [ ] **打开 IAM 用户访问账单**（可选）：Account 页面里的「IAM user and role access to Billing information」，以后用 Identity Center 的管理员身份也能看账单。

## 2. IAM Identity Center（日常登录用，不再用 root）

- [ ] 控制台切到 `ap-southeast-2`，打开 IAM Identity Center → **Enable**。会顺带建一个 AWS Organization，这个账号成为管理账号；个人账号建 Organization 没有额外费用。
- [ ] **Users → Add user**：建一个自己日常用的用户，激活邮件里设密码，并在首次登录时绑定 MFA。
- [ ] **Permission sets → Create**：先用预设的 `AdministratorAccess`，会话时长可以调到 8 小时。（练手阶段用管理员权限，后面熟悉了再收紧。）
- [ ] **AWS accounts → 选中本账号 → Assign users or groups**：把上面的用户和 `AdministratorAccess` 绑上。
- [ ] 记下 Settings 里的 **AWS access portal URL**（形如 `https://d-xxxxxxxxxx.awsapps.com/start`），下一步要用。
- [ ] 用新用户从 portal 登录一次控制台，确认能进；之后 root 只在改账单和账号设置时才用。

## 3. 命令行登录

```bash
aws configure sso
# SSO session name: order-now
# SSO start URL: 上一步记下的 access portal URL
# SSO region: ap-southeast-2
# SSO registration scopes: 直接回车
# 浏览器里确认后，选账号和 AdministratorAccess
# CLI default client Region: ap-southeast-2
# CLI default output format: json
# Profile name: order-now
```

- [ ] 跑完上面的向导
- [ ] 验证：`aws sts get-caller-identity --profile order-now` 能返回账号 ID
- [ ] 以后每天开工先 `aws sso login --profile order-now`；可以 `export AWS_PROFILE=order-now` 省掉每条命令的 `--profile`

## 4. 本地检查（不需要 AWS 登录）

```bash
nvm use            # 或任何方式切到 Node 24（见 .nvmrc）
npm install
npm test           # node:test 跑 CDK 单元测试
npm run typecheck  # TypeScript 严格模式检查
npm run infra:synth
```

- [ ] 四条都通过

## 5. CDK bootstrap 和第一次部署

```bash
export AWS_PROFILE=order-now
npx cdk bootstrap aws://<账号ID>/ap-southeast-2
npm run infra:deploy
```

- [ ] `cdk bootstrap` 成功（每个账号 + 区域只做一次，会建一个 `CDKToolkit` 栈和一个 S3 桶）
- [ ] `npm run infra:deploy` 部署出 `order-now-dev` 栈
- [ ] 验证：`aws ssm get-parameter --name /order-now/dev/stage` 能读到 `dev`
- [ ] 回控制台看一眼 CloudFormation 和 Budgets，没有意外资源和费用

做完这一节，第 0 步就完成了。

## 常用命令

| 命令 | 作用 |
| --- | --- |
| `npm run infra:synth` | 生成 CloudFormation 模板，不连 AWS |
| `npm run infra:diff` | 对比本地代码和已部署的栈 |
| `npm run infra:deploy` | 部署 |
| `npm run infra:destroy` | 删掉整个栈（不用时省钱） |
| `npx cdk synth -c stage=test` | 换一个环境名，栈名变成 `order-now-test` |

## 约定

- 栈名、标签、SSM 参数名都从 `infra/lib/config.ts` 取，项目名只改那一处。
- 每个资源都带 `Project=order-now` 和 `Stage=<环境>` 标签，方便在 Cost Explorer 里按项目看费用（要在 Billing → Cost allocation tags 里激活这两个标签）。
- 先 `npm test` 通过再部署。
