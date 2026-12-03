#!/usr/bin/env node
/**
 * 作品缩略图：把交付的 HTML 截成一张小图，供插件页的作品卡片显示。
 *
 *   node snapshot.mjs <page.html> <out.png> [--width 1280] [--scale 1] [--clip 4/3]
 *
 * - 截图走 Playwright：容器里装好 playwright 与 chromium 才能用，缺依赖时退出码 2。
 * - 只截可视区、不等外链资源（示例与作品常引用在线字体、图标 CDN），
 *   `domcontentloaded` 之后补一段等待时间，避免离线时卡在 networkidle 上。
 * - --clip 给宽高比（如 4/3）：截页面顶部按该比例裁出的区域，卡片里不会被拉变形。
 */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const opt = { width: 1280, scale: 1, clip: '4/3' };
const files = [];
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (!arg.startsWith('--')) {
    files.push(arg);
    continue;
  }
  const key = arg.slice(2);
  const value = argv[i + 1];
  if (value === undefined || value.startsWith('--')) opt[key] = true;
  else {
    opt[key] = value;
    i += 1;
  }
}
if (!files[0] || !files[1]) {
  console.error('Usage: node snapshot.mjs <page.html> <out.png> [--width 1280] [--scale 1] [--clip 4/3]');
  process.exit(1);
}

let chromium;
try {
  ({ chromium } = await loadPlaywright());
} catch {
  console.error('PLAYWRIGHT_MISSING');
  process.exit(2);
}

/**
 * 裸 import 不认 NODE_PATH，全局安装的 playwright 也找不到；
 * 依次在 cwd、脚本目录、全局 node_modules 与 NODE_PATH 里解析，与上游 export.mjs 一致。
 */
async function loadPlaywright() {
  const roots = [
    process.cwd(),
    resolve(fileURLToPath(new URL('..', import.meta.url))),
    ...(process.env.NODE_PATH || '').split(process.platform === 'win32' ? ';' : ':').filter(Boolean)
  ];
  const require = createRequire(import.meta.url);
  for (const name of ['playwright', 'playwright-core']) {
    try {
      const entry = require.resolve(name, { paths: roots });
      const module = await import(pathToFileURL(entry).href);
      return module.default || module;
    } catch {
      continue;
    }
  }
  throw new Error('PLAYWRIGHT_MISSING');
}

const width = Math.max(320, Math.min(2400, parseInt(opt.width, 10) || 1280));
const scale = Math.max(1, Math.min(3, parseFloat(opt.scale) || 1));
const [clipW, clipH] = String(opt.clip || '4/3')
  .split('/')
  .map((part) => parseFloat(part) || 0);
const ratio = clipW > 0 && clipH > 0 ? clipH / clipW : 0.75;
const height = Math.round(width * ratio);

const source = /^https?:/.test(files[0]) ? files[0] : pathToFileURL(resolve(files[0])).href;
const out = resolve(files[1]);

const browser = await chromium.launch({ args: ['--no-sandbox', '--allow-file-access-from-files'] });
try {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale });
  await page.goto(source, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch((error) => {
    // 外链字体、图片挂起时不去等它：先让页面渲染出来，缺的图就是缺的
    if (!existsSync(out) && !/Timeout/i.test(String(error?.message || ''))) throw error;
  });
  await page.waitForTimeout(1200);
  await page.evaluate(() => document.fonts?.ready).catch(() => {});
  await page.screenshot({
    path: out,
    clip: { x: 0, y: 0, width, height },
    animations: 'disabled',
    timeout: 20000
  });
  console.log(`snapshot ${width}x${height} -> ${out}`);
} finally {
  await browser.close();
}
