/**
 * 生成每张桌的二维码网页：npm run qr
 * 二维码内容 = 顾客网页地址 + ?t=<桌码令牌>。打开生成的 qr-codes.html，可以直接拿手机扫屏幕，也可以打印。
 */
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import QRCode from 'qrcode';
import { DEMO_RESTAURANT, DEMO_TABLES } from '../infra/seed/demo-restaurant.ts';
import { readStackOutputs, requireOutput } from './outputs.ts';

export function tableUrl(siteUrl: string, token: string): string {
  return `${siteUrl.replace(/\/$/, '')}/?t=${encodeURIComponent(token)}`;
}

async function main() {
  const urlArg = process.argv.find((a) => a.startsWith('--url='))?.slice('--url='.length);
  const siteUrl = urlArg ?? requireOutput(readStackOutputs(), 'SiteUrl');

  const cards = await Promise.all(
    DEMO_TABLES.map(async (t) => {
      const url = tableUrl(siteUrl, t.qrToken);
      const svg = await QRCode.toString(url, { type: 'svg', margin: 1, width: 220 });
      console.log(`Table ${t.tableNumber}: ${url}`);
      return `<figure>${svg}<figcaption><strong>Table ${t.tableNumber}</strong><br><small>${url}</small></figcaption></figure>`;
    }),
  );

  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Table QR codes</title>
<style>
body{font-family:system-ui,sans-serif;margin:2rem}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:2rem}
figure{margin:0;padding:1rem;border:1px dashed #999;text-align:center;break-inside:avoid}
small{word-break:break-all;color:#666}
</style></head><body>
<h1>${DEMO_RESTAURANT.name} · Table QR codes</h1>
<p>用手机相机扫下面任意一个二维码。Scan to open the menu for that table.</p>
<div class="grid">${cards.join('')}</div></body></html>`;

  const file = resolve('qr-codes.html');
  writeFileSync(file, html);
  console.log(`\n已生成 ${file}`);
  if (process.platform === 'darwin') execFile('open', [file]);
}

if (import.meta.main) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
