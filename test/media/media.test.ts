import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { imageKeyFor, parseUploadKey, uploadKey } from '../../src/shared/media.ts';

describe('照片路径', () => {
  it('上传路径能原样解析回来，缩图路径放在 images/', () => {
    const key = uploadKey('demo', 'flat-white', 'u-1');
    const ref = parseUploadKey(key);
    assert.deepEqual(ref, { restaurantId: 'demo', itemId: 'flat-white', uploadId: 'u-1' });
    assert.equal(imageKeyFor(ref!), 'images/demo/flat-white/u-1.jpg');
  });
  it('格式不对的路径不处理', () => {
    for (const k of ['images/demo/a/b.jpg', 'uploads/demo/a', 'uploads/demo/a/b/c', 'uploads/../x/y', 'uploads/demo/a b/c']) {
      assert.equal(parseUploadKey(k), undefined, k);
    }
  });
});

describe('预签名链接', () => {
  it('上传链接不带自动校验和（否则浏览器传照片会失败），看图链接同一小时内不变（能缓存）', async () => {
    process.env['AWS_REGION'] ??= 'ap-southeast-2';
    process.env['AWS_ACCESS_KEY_ID'] ??= 'AKIATEST';
    process.env['AWS_SECRET_ACCESS_KEY'] ??= 'test';
    const { imageUrl, uploadUrl } = await import('../../src/shared/images.ts');
    const up = await uploadUrl('order-now-media', 'uploads/demo/a/b', 'image/jpeg');
    assert.equal(up.includes('checksum'), false);
    const a = await imageUrl('order-now-media', 'images/x.jpg', Date.parse('2026-12-13T12:05:00Z'));
    const b = await imageUrl('order-now-media', 'images/x.jpg', Date.parse('2026-12-13T12:55:00Z'));
    assert.equal(a, b);
  });
});
