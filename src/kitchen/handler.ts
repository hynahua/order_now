import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { createDocClient, dynamoImportRepository, dynamoKitchenRepository, tableNameFromEnv } from '../shared/db.ts';
import { errorJson, json, parseJsonBody } from '../shared/http.ts';
import { notifierFromEnv } from '../shared/notify.ts';
import { restaurantFromClaims } from '../shared/staff-auth.ts';
import { randomUUID } from 'node:crypto';
import { mediaBucketFromEnv, uploadUrl, withImageUrls } from '../shared/images.ts';
import { advanceOrder, listKitchenOrders, setItemSoldOut } from './kitchen-service.ts';
import { importKey, isImportId } from './menu-import.ts';
import { createMenuItem, deleteMenuItem, optionLibrary, preparePhotoUpload, updateMenuItem } from './menu-admin.ts';

const doc = createDocClient();
const tableName = tableNameFromEnv();
const repo = dynamoKitchenRepository(doc, tableName);
const imports = dynamoImportRepository(doc, tableName);
const notifier = notifierFromEnv(doc, tableName);
const mediaBucket = mediaBucketFromEnv();

/**
 * 后厨接口，全部要员工登录（API Gateway 先验证令牌，验证不过根本到不了这里）：
 * GET  /api/kitchen/orders                    今天的单
 * POST /api/kitchen/orders/{orderId}/status   推进状态 {status}
 * GET  /api/kitchen/menu                      菜单（含卖完状态）
 * POST /api/kitchen/menu/{itemId}/sold-out    标记卖完 {soldOut}
 * 第 5 步后台：
 * POST   /api/kitchen/menu                    加一道菜 {category, name, description, priceCents}
 * PUT    /api/kitchen/menu/{itemId}           改名字、介绍、价格
 * DELETE /api/kitchen/menu/{itemId}           删菜
 * POST   /api/kitchen/menu/{itemId}/photo     要一个上传照片的链接 {contentType}
 * 第 7 步 AI 菜单导入：
 * POST   /api/kitchen/menu-import             要一个上传菜单照片的链接 → {importId, uploadUrl}
 * GET    /api/kitchen/menu-import/{importId}  读好了没：{status: PENDING | DONE | FAILED, ...}
 */
export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyStructuredResultV2> {
  const restaurantId = restaurantFromClaims(event.requestContext.authorizer?.jwt?.claims);
  if (!restaurantId) return errorJson(403, 'This account is not linked to a restaurant');
  const p = event.pathParameters ?? {};

  try {
    switch (event.routeKey) {
      case 'GET /api/kitchen/orders': {
        const r = await listKitchenOrders(repo, restaurantId);
        return r.ok ? json(200, { orders: r.value }) : errorJson(r.status, r.message);
      }
      case 'POST /api/kitchen/orders/{orderId}/status': {
        const body = parseJsonBody<{ status?: unknown }>(event);
        const r = await advanceOrder(repo, notifier, restaurantId, p['orderId'] ?? '', body?.status);
        return r.ok ? json(200, r.value) : errorJson(r.status, r.message);
      }
      case 'GET /api/kitchen/menu': {
        const [restaurant, items] = await Promise.all([repo.getRestaurant(restaurantId), repo.listMenuItems(restaurantId)]);
        const categories = restaurant?.categories ?? [];
        const sorted = items.toSorted(
          (a, b) => categories.indexOf(a.category) - categories.indexOf(b.category) || a.sortOrder - b.sortOrder,
        );
        return json(200, { categories, optionGroups: optionLibrary(sorted), items: await withImageUrls(mediaBucket, sorted) });
      }
      case 'POST /api/kitchen/menu/{itemId}/sold-out': {
        const body = parseJsonBody<{ soldOut?: unknown }>(event);
        const r = await setItemSoldOut(repo, notifier, restaurantId, p['itemId'] ?? '', body?.soldOut);
        return r.ok ? json(200, r.value) : errorJson(r.status, r.message);
      }
      case 'POST /api/kitchen/menu': {
        const r = await createMenuItem(repo, restaurantId, parseJsonBody(event));
        return r.ok ? json(201, r.value) : errorJson(r.status, r.message);
      }
      case 'PUT /api/kitchen/menu/{itemId}': {
        const r = await updateMenuItem(repo, restaurantId, p['itemId'] ?? '', parseJsonBody(event));
        return r.ok ? json(200, r.value) : errorJson(r.status, r.message);
      }
      case 'DELETE /api/kitchen/menu/{itemId}': {
        const r = await deleteMenuItem(repo, restaurantId, p['itemId'] ?? '');
        return r.ok ? json(200, r.value) : errorJson(r.status, r.message);
      }
      case 'POST /api/kitchen/menu/{itemId}/photo': {
        if (!mediaBucket) return errorJson(503, 'Photo storage is not set up');
        const body = parseJsonBody<{ contentType?: unknown }>(event);
        const r = await preparePhotoUpload(repo, restaurantId, p['itemId'] ?? '', body?.contentType, randomUUID());
        if (!r.ok) return errorJson(r.status, r.message);
        return json(200, { uploadUrl: await uploadUrl(mediaBucket, r.value.key, r.value.contentType), key: r.value.key });
      }
      case 'POST /api/kitchen/menu-import': {
        if (!mediaBucket) return errorJson(503, 'Photo storage is not set up');
        const importId = randomUUID();
        const url = await uploadUrl(mediaBucket, importKey(restaurantId, importId), 'image/jpeg');
        return json(200, { importId, uploadUrl: url });
      }
      case 'GET /api/kitchen/menu-import/{importId}': {
        const importId = p['importId'] ?? '';
        if (!isImportId(importId)) return errorJson(400, 'Bad import id');
        const draft = await imports.getImportDraft(restaurantId, importId);
        return json(200, draft ?? { status: 'PENDING' });
      }
      default:
        return errorJson(404, 'Not found');
    }
  } catch (err) {
    console.error('kitchen handler failed', { routeKey: event.routeKey, err });
    return errorJson(500, 'Something went wrong');
  }
}
