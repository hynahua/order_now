import { CognitoJwtVerifier } from 'aws-jwt-verify';

/** 员工账号上记着属于哪家餐厅（Cognito 自定义属性）。 */
export const RESTAURANT_CLAIM = 'custom:restaurantId';

/** 从已经验证过的登录令牌内容里取餐厅 ID。 */
export function restaurantFromClaims(claims: Record<string, unknown> | undefined): string | undefined {
  const v = claims?.[RESTAURANT_CLAIM];
  return typeof v === 'string' && v !== '' ? v : undefined;
}

/** WebSocket 连接时自己验证令牌（HTTP 接口由 API Gateway 验证）。 */
export function staffTokenVerifierFromEnv(): (token: string) => Promise<string | undefined> {
  const userPoolId = process.env['USER_POOL_ID'];
  const clientId = process.env['USER_POOL_CLIENT_ID'];
  if (!userPoolId || !clientId) throw new Error('缺少 USER_POOL_ID / USER_POOL_CLIENT_ID');
  const verifier = CognitoJwtVerifier.create({ userPoolId, clientId, tokenUse: 'id' });
  return async (token) => {
    try {
      const claims = await verifier.verify(token);
      return restaurantFromClaims(claims as Record<string, unknown>);
    } catch {
      return undefined;
    }
  };
}
