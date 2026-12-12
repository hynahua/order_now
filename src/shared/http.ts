import type { APIGatewayProxyStructuredResultV2 } from 'aws-lambda';

/** 统一的 JSON 回复。 */
export function json(
  statusCode: number,
  body: unknown,
  headers: Record<string, string> = {},
): APIGatewayProxyStructuredResultV2 {
  return {
    statusCode,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
    body: JSON.stringify(body),
  };
}

export function errorJson(statusCode: number, message: string): APIGatewayProxyStructuredResultV2 {
  return json(statusCode, { error: message });
}

/** 读 JSON 请求体；不是合法 JSON 就返回 undefined。API Gateway 有时会把请求体 base64 编码。 */
export function parseJsonBody<T>(event: { body?: string; isBase64Encoded?: boolean }): T | undefined {
  if (!event.body) return undefined;
  try {
    const text = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? (parsed as T) : undefined;
  } catch {
    return undefined;
  }
}
