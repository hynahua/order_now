import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { createDocClient, dynamoMenuRepository, tableNameFromEnv } from '../shared/db.ts';
import { errorJson, json } from '../shared/http.ts';
import { getMenuForToken } from './menu-service.ts';

// 放在函数外面：Lambda 「热」的时候会复用这个连接，不用每次重建。
const repo = dynamoMenuRepository(createDocClient(), tableNameFromEnv());

/** GET /api/menu/{token} */
export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const token = event.pathParameters?.['token'] ?? '';
  try {
    const result = await getMenuForToken(repo, token);
    return result.ok ? json(200, result.menu) : errorJson(result.status, result.message);
  } catch (err) {
    console.error('getMenu failed', { token, err });
    return errorJson(500, 'Something went wrong');
  }
}
