// 菜品照片放在 S3 的两个「文件夹」里：
// uploads/<餐厅ID>/<菜品ID>/<随机ID>  员工刚传上来的原图（1 天后自动删掉）
// images/<餐厅ID>/<菜品ID>/<随机ID>.jpg 缩好的小图，菜单上显示的是这个
// S3 收到 uploads/ 下的新文件，会自动叫缩图 Lambda 来处理（S3 事件）。

export const UPLOAD_PREFIX = 'uploads/';
export const IMAGE_PREFIX = 'images/';

/** 允许上传的照片格式。iPhone 选照片时 Safari 会自动转成 JPEG。 */
// 缩图工具（jimp）只认 JPEG 和 PNG。网页在上传前会先把任何照片（WebP、iPhone 的 HEIC 等）转成 JPEG。
export const ALLOWED_PHOTO_TYPES = ['image/jpeg', 'image/png'] as const;
/** 原图最大 10 MB，超过的缩图 Lambda 直接跳过。 */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

const ID = /^[A-Za-z0-9_-]{1,64}$/;

export function uploadKey(restaurantId: string, itemId: string, uploadId: string): string {
  return `${UPLOAD_PREFIX}${restaurantId}/${itemId}/${uploadId}`;
}

export interface UploadRef {
  readonly restaurantId: string;
  readonly itemId: string;
  readonly uploadId: string;
}

/** 从 S3 的文件路径反推是哪家店哪道菜；格式不对返回 undefined。 */
export function parseUploadKey(key: string): UploadRef | undefined {
  const parts = key.split('/');
  if (parts.length !== 4 || `${parts[0]}/` !== UPLOAD_PREFIX) return undefined;
  const [, restaurantId, itemId, uploadId] = parts as [string, string, string, string];
  if (![restaurantId, itemId, uploadId].every((p) => ID.test(p))) return undefined;
  return { restaurantId, itemId, uploadId };
}

export function imageKeyFor(ref: UploadRef): string {
  return `${IMAGE_PREFIX}${ref.restaurantId}/${ref.itemId}/${ref.uploadId}.jpg`;
}
