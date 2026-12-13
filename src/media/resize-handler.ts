// 第 5 步：S3 事件触发的缩图 Lambda。
// 员工把原图传到 uploads/ → S3 自动叫这个 Lambda → 缩成最长边 800 像素的 JPEG 存到 images/
// → 把新照片路径写到这道菜上。顾客下次打开菜单就能看到图。
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { S3Event } from 'aws-lambda';
import { Jimp } from 'jimp';
import { createDocClient, dynamoKitchenRepository, tableNameFromEnv } from '../shared/db.ts';
import { MAX_UPLOAD_BYTES, imageKeyFor, parseUploadKey } from '../shared/media.ts';

const s3 = new S3Client({});
const repo = dynamoKitchenRepository(createDocClient(), tableNameFromEnv());
const MAX_SIDE = 800;

export async function handler(event: S3Event): Promise<void> {
  for (const record of event.Records) {
    const bucket = record.s3.bucket.name;
    // S3 事件里的文件名是 URL 编码过的（空格变成 +）。
    const key = decodeURIComponent(record.s3.object.key.replace(/\+/g, ' '));
    const ref = parseUploadKey(key);
    if (!ref) {
      console.warn('skip: unexpected key', { key });
      continue;
    }
    if (record.s3.object.size > MAX_UPLOAD_BYTES) {
      console.warn('skip: photo too large', { key, size: record.s3.object.size });
      continue;
    }

    const started = Date.now();
    const original = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    const bytes = Buffer.from(await original.Body!.transformToByteArray());
    let image: Awaited<ReturnType<typeof Jimp.read>>;
    try {
      image = await Jimp.read(bytes);
    } catch (err) {
      // 打不开的图（格式不支持或文件坏了）重试也没用，记一笔就跳过，不让 S3 再叫两次。
      console.warn('skip: cannot decode photo', { key, err: String(err) });
      continue;
    }
    image.scaleToFit({ w: MAX_SIDE, h: MAX_SIDE });
    const jpeg = await image.getBuffer('image/jpeg', { quality: 80 });

    const imageKey = imageKeyFor(ref);
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: imageKey,
        Body: jpeg,
        ContentType: 'image/jpeg',
        // 每张图的路径都不一样（换图就是新路径），所以可以让浏览器缓存很久。
        CacheControl: 'public, max-age=31536000, immutable',
      }),
    );

    const item = (await repo.listMenuItems(ref.restaurantId)).find((i) => i.itemId === ref.itemId);
    if (!item) {
      console.warn('item was deleted before the photo was ready', ref);
      continue;
    }
    await repo.setItemImage(item, imageKey);
    console.log('photo ready', {
      itemId: ref.itemId,
      originalBytes: bytes.length,
      resizedBytes: jpeg.length,
      width: image.width,
      height: image.height,
      ms: Date.now() - started,
    });
  }
}
