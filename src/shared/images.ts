// S3 的「预签名链接」：S3 桶是私有的，谁都不能直接访问。我们的 Lambda 有权限，
// 就替网页签一张「临时通行证」（链接里带签名和过期时间），网页拿着它直接和 S3 打交道。
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

// WHEN_REQUIRED：不要让 SDK 自动在上传链接里加「空文件」的校验和，
// 否则浏览器传真照片时 S3 会说校验和对不上，上传失败。
const s3 = new S3Client({ requestChecksumCalculation: 'WHEN_REQUIRED' });
const HOUR_MS = 60 * 60 * 1000;

export function mediaBucketFromEnv(): string | undefined {
  return process.env['MEDIA_BUCKET'] || undefined;
}

/**
 * 看图的链接，2 小时有效。签名时间取整点：同一个小时里同一张图的链接一模一样，
 * 手机浏览器就能用缓存，不用每次重新下载。
 */
export function imageUrl(bucket: string, key: string, now = Date.now()): Promise<string> {
  return getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket, Key: key }), {
    signingDate: new Date(Math.floor(now / HOUR_MS) * HOUR_MS),
    expiresIn: 2 * 60 * 60,
  });
}

/** 上传照片的链接，5 分钟有效，只能传指定格式到指定位置。 */
export function uploadUrl(bucket: string, key: string, contentType: string): Promise<string> {
  return getSignedUrl(s3, new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType }), {
    expiresIn: 5 * 60,
  });
}

/** 把菜单里每道菜的 imageKey 换成能直接显示的 imageUrl。 */
export async function withImageUrls<T extends { readonly imageKey?: string | undefined }>(
  bucket: string | undefined,
  items: readonly T[],
): Promise<(Omit<T, 'imageKey'> & { imageUrl?: string })[]> {
  return Promise.all(
    items.map(async ({ imageKey, ...rest }) =>
      bucket && imageKey ? { ...rest, imageUrl: await imageUrl(bucket, imageKey) } : rest,
    ),
  );
}
