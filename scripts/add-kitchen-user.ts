/**
 * 建一个员工账号，用来登录后厨页面：
 *   npm run kitchen:add-user -- you@example.com
 * 会提示输入两次密码（至少 8 位，含大写、小写和数字）。已经有这个账号时只改密码。
 */
import {
  AdminCreateUserCommand,
  AdminSetUserPasswordCommand,
  CognitoIdentityProviderClient,
  UsernameExistsException,
} from '@aws-sdk/client-cognito-identity-provider';
import { DEFAULT_REGION } from '../infra/lib/config.ts';
import { DEMO_RESTAURANT } from '../infra/seed/demo-restaurant.ts';
import { readStackOutputs, requireOutput } from './outputs.ts';
import { ask } from './prompt.ts';

export const PASSWORD_RULE = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,}$/;

async function main() {
  const email = process.argv.slice(2).find((a) => a.includes('@'));
  if (!email) throw new Error('用法：npm run kitchen:add-user -- 你的邮箱');
  const userPoolId = requireOutput(readStackOutputs(), 'UserPoolId');

  const password = await ask('设置密码（至少 8 位，含大写、小写和数字）：', true);
  if (!PASSWORD_RULE.test(password)) throw new Error('密码不符合要求：至少 8 位，含大写字母、小写字母和数字。');
  if ((await ask('再输一次：', true)) !== password) throw new Error('两次输入的密码不一样。');

  const cognito = new CognitoIdentityProviderClient({ region: DEFAULT_REGION });
  try {
    await cognito.send(
      new AdminCreateUserCommand({
        UserPoolId: userPoolId,
        Username: email,
        MessageAction: 'SUPPRESS', // 不发邀请邮件，密码下面直接设好
        UserAttributes: [
          { Name: 'email', Value: email },
          { Name: 'email_verified', Value: 'true' },
          { Name: 'custom:restaurantId', Value: DEMO_RESTAURANT.restaurantId },
        ],
      }),
    );
    console.log(`已建账号 ${email}`);
  } catch (err) {
    if (!(err instanceof UsernameExistsException)) throw err;
    console.log(`账号 ${email} 已存在，只更新密码`);
  }
  await cognito.send(
    new AdminSetUserPasswordCommand({ UserPoolId: userPoolId, Username: email, Password: password, Permanent: true }),
  );
  const site = readStackOutputs()['SiteUrl'];
  console.log(`完成。打开 ${site ?? '<SiteUrl>'}/kitchen.html 用这个邮箱和密码登录。`);
}

if (import.meta.main) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
