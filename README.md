# Order Now

扫码点单 App，AWS 练手项目。顾客扫桌上的二维码看菜单、下单、付款，后厨实时接单出餐。

- 计划文档：<https://claude.ai/artifact/3BZXMZmQ5j2X6uhw9P2thE>
- 区域：悉尼 `ap-southeast-2`
- 基础设施：AWS CDK（TypeScript）
- 运行环境：Node 24，直接运行 `.ts`（类型擦除），不需要编译步骤
- 测试：`node:test`

## 开始

```bash
npm install
npm test
npm run typecheck
npm run infra:synth
```

AWS 账号准备和部署步骤见 [infra/README.md](infra/README.md)。

## 目录

```
infra/bin/app.ts               CDK 入口
infra/lib/config.ts            项目名、区域、SSM 前缀
infra/lib/order-now-stack.ts   主栈：DynamoDB、Lambda、HTTP API、S3 + CloudFront
infra/seed/demo-restaurant.ts  示范餐厅、桌码令牌、菜单（部署时自动写进 DynamoDB）
src/shared/                    主键规则、DynamoDB 读写、HTTP 回复
src/menu/                      菜单接口 Lambda：GET /api/menu/{token}
src/orders/                    下单接口 Lambda：算价（pricing.ts）、幂等建单、查订单
src/kitchen/                   后厨接口 Lambda（要员工登录）：看单、推进状态、标记卖完；menu-admin.ts 加菜改菜删菜
src/media/                     S3 事件触发的缩图 Lambda；src/shared/images.ts 签发看图和上传链接
src/realtime/                  WebSocket Lambda：连接、断开、心跳；src/shared/notify.ts 负责推送
src/payments/                  Stripe：开付款页、webhook 验签和去重（不用 Stripe SDK，直接 fetch）
src/push/                      从 SQS 取「已付款」事件推给后厨
web/                           纯 HTML + JS，不需要打包：顾客菜单 + 购物车、订单状态页、后厨页 kitchen.html
scripts/make-qr-codes.ts       npm run qr：生成每张桌的二维码网页
scripts/add-kitchen-user.ts    npm run kitchen:add-user -- 邮箱：建员工账号
scripts/stripe-setup.ts        npm run stripe:setup：存 Stripe 密钥、登记 webhook
test/                          node:test 单元测试
docs/明天清单.md               部署和手机测试的逐步清单
```

## 请求怎么走

```
手机扫码 → https://xxx.cloudfront.net/?t=<桌码令牌>
          CloudFront ─┬─ /api/*  → API Gateway (HTTP API) → Lambda → DynamoDB
                      └─ 其他    → S3（index.html、app.js、style.css）

后厨 / 顾客页面 ←── WebSocket (API Gateway) ←── 下单、后厨 Lambda 推送变化
后厨登录 → Cognito（员工账号池）→ 令牌放在 x-auth-token 头里，API Gateway 验证

照片：后厨点 Edit 选照片 → POST /api/kitchen/menu/{id}/photo 拿到 S3 上传链接 → 浏览器直接 PUT 到 S3 uploads/
      → S3 事件 → 缩图 Lambda → images/<店>/<菜>/<id>.jpg → 写到菜上；菜单接口返回签好名的看图链接

付款：订单页 → POST /api/orders/{id}/pay → Stripe Checkout 付款页（卡号只在 Stripe）
      Stripe → POST /api/stripe/webhook（验签、按事件 ID 去重）→ 订单改成已付款
             → EventBridge「OrderPaid」→ SQS（失败 3 次进死信队列）→ 推送 Lambda → 后厨
```

没运行 `npm run stripe:setup` 之前，新单直接算已付款进后厨；配好之后新单要先付款。

网页和接口共用 CloudFront 一个网址，浏览器不会有跨域问题。

**现在默认不用 CloudFront**：新账号要先经 AWS Support 验证才能建 CloudFront。默认部署时网页由 `src/site/handler.ts` 这个 Lambda 从 HTTP API 直接返回（网址是 `https://xxx.execute-api.ap-southeast-2.amazonaws.com`），其他功能完全一样。账号验证下来后用 `npx cdk deploy -c cdn=true --outputs-file cdk-outputs.json` 切回 S3 + CloudFront，然后重新运行 `npm run qr` 和 `npm run stripe:setup`（网址变了）。

## 写 TypeScript 的限制

Node 直接跑 `.ts` 只会擦掉类型，不做转换，所以：

- 相对路径 import 要写 `.ts` 后缀
- 只用来当类型的 import 写 `import type`
- 不用 `enum`、`namespace`、构造函数参数属性（`tsconfig` 里的 `erasableSyntaxOnly` 会报错提醒）

## 进度

| 步骤 | 状态 |
| --- | --- |
| 0. 准备 | 完成（2026-12-13 部署） |
| 1. 扫码看菜单 | 完成，已部署测试 |
| 2. 下单 | 完成，已部署测试 |
| 3. 后厨实时 | 完成，已部署测试 |
| 4. 付款 | 完成，已部署测试 |
| 5. 后台 | 完成，已部署测试：加菜、改菜、删菜、勾选项组、照片上传 S3 + 自动缩图；桌码 PDF 没做（用 npm run qr） |
| 6. 优化练习 | 完成：菜单 Lambda 512MB vs 256MB 对比，保持 512（见复盘日志） |
| 7. 可选：AI 菜单导入 | 代码完成：后厨 Menu → Import from photo；先运行 npm run ai:setup 存 Claude API key |
