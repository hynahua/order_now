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
infra/bin/app.ts             CDK 入口
infra/lib/config.ts          项目名、区域、SSM 前缀
infra/lib/order-now-stack.ts 主栈（第 0 步只有一个 SSM 参数）
test/infra/                  CDK 单元测试
```

## 写 TypeScript 的限制

Node 直接跑 `.ts` 只会擦掉类型，不做转换，所以：

- 相对路径 import 要写 `.ts` 后缀
- 只用来当类型的 import 写 `import type`
- 不用 `enum`、`namespace`、构造函数参数属性（`tsconfig` 里的 `erasableSyntaxOnly` 会报错提醒）

## 进度

| 步骤 | 状态 |
| --- | --- |
| 0. 准备 | 代码骨架完成，账号和部署待做 |
| 1. 扫码看菜单 | |
| 2. 下单 | |
| 3. 后厨实时 | |
| 4. 付款 | |
| 5. 后台 | |
| 6. 优化练习 | |
| 7. 可选：AI 菜单导入 | |
