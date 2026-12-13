import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';

/**
 * 不用 CloudFront 时的网页服务：网页文件（web/ 文件夹）跟着这个 Lambda 一起打包，
 * 浏览器访问 / 或 /app.js 时由它读出文件返回。功能和 S3 + CloudFront 一样，只是没有全球加速。
 *
 * config.json 是现场生成的（WebSocket 地址、登录用的 ID 从环境变量来）。
 */
const WEB_DIR = join(process.env['LAMBDA_TASK_ROOT'] ?? process.cwd(), 'web');
const FILE_NAME = /^[a-z][a-z0-9-]*\.(html|js|css)$/;
const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
};

export function siteConfig(env: NodeJS.ProcessEnv = process.env) {
  return {
    region: env['AWS_REGION'] ?? 'ap-southeast-2',
    userPoolClientId: env['USER_POOL_CLIENT_ID'] ?? '',
    wsUrl: env['WS_URL'] ?? '',
  };
}

/** 网址路径 → 要读的文件名；不认识的返回 undefined（404）。只允许 web/ 里的简单文件名，防止读到别的文件。 */
export function fileForPath(path: string): string | undefined {
  const name = path === '/' || path === '' ? 'index.html' : path.replace(/^\//, '');
  return FILE_NAME.test(name) ? name : undefined;
}

export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const path = event.rawPath ?? '/';
  const headers = { 'cache-control': 'no-cache' };

  if (path === '/config.json') {
    return { statusCode: 200, headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(siteConfig()) };
  }

  const name = fileForPath(path);
  if (!name) return { statusCode: 404, headers: { 'content-type': 'text/plain' }, body: 'Not found' };
  try {
    const body = await readFile(join(WEB_DIR, name), 'utf8');
    const ext = name.split('.').pop()!;
    return { statusCode: 200, headers: { ...headers, 'content-type': TYPES[ext]! }, body };
  } catch {
    return { statusCode: 404, headers: { 'content-type': 'text/plain' }, body: 'Not found' };
  }
}
