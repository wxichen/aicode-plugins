import { build, context } from 'esbuild';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync, watch } from 'node:fs';
import path from 'node:path';
import { addFeedbackPage } from '../feedback-client/bundle.mjs';
import { buildPluginPages } from './build-pages.mjs';

const args = new Set(process.argv.slice(2));
const manifest = JSON.parse(await readFile('plugin.json', 'utf8'));

async function buildRuntime() {
  const entry = manifest?.runtime?.entry;
  if (!entry) return;
  const outfile = path.resolve(entry);
  if (!outfile.startsWith(process.cwd() + path.sep)) {
    throw new Error(`runtime.entry 不能指向项目目录外: ${entry}`);
  }
  const options = {
    entryPoints: ['src/index.ts'],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    minify: args.has('--minify'),
    sourcemap: false,
    legalComments: 'none',
    logLevel: 'warning'
  };
  if (args.has('--watch')) {
    const ctx = await context(options);
    await ctx.watch();
    return;
  }
  await build(options);
}

/**
 * 把根目录 manifest.json（同时是远程清单模板）内联成页面可 import 的 TS 模块：
 * 页面构建走 Vite，不需要跨目录引用 JSON，也保证内置清单只有这一份来源。
 */
async function syncBuiltin() {
  const raw = await readFile('manifest.json', 'utf8');
  const parsed = JSON.parse(raw);
  // 内置清单逐条补全默认值，保证与规范化解后的结构一致；页面侧还会再走一遍规范化。
  const items = Array.isArray(parsed.items)
    ? parsed.items.map((item) => ({
      urgentHours: 24,
      modelGroups: [],
      models: [],
      steps: [],
      links: [],
      importable: false,
      ...item
    }))
    : [];
  const normalized = { schema: 1, updatedAt: '', ...parsed, items };
  const source =
    '/** 由 build.mjs 从 manifest.json 生成，请勿手改。 */\n\n' +
    "import type { PerksManifest } from './types';\n\n" +
    'export const BUILTIN_MANIFEST: PerksManifest = ' +
    JSON.stringify(normalized) +
    ';\n';
  const target = path.resolve('src/core/builtin-data.ts');
  const current = await readFile(target, 'utf8').catch(() => '');
  if (current !== source) await writeFile(target, source, 'utf8');
}

async function buildPages() {
  await syncBuiltin();
  const pages = await buildPluginPages(process.cwd(), { minify: args.has('--minify') });
  await addFeedbackPage(process.cwd(), manifest);
  for (const page of pages) {
    const kib = (page.size / 1024).toFixed(1);
    console.log(`构建页面 -> ${path.relative(process.cwd(), page.output)} (${kib} KiB)`);
  }
}

if (args.has('--watch')) {
  await buildRuntime();
  await buildPages();

  const pagesDir = path.join(process.cwd(), 'src/pages');
  const watched = [pagesDir, path.resolve('manifest.json')];
  let timer;
  const rebuild = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      buildPages().catch((error) => console.error(`页面构建失败: ${error.message}`));
    }, 150);
  };
  for (const target of watched) {
    if (!existsSync(target)) continue;
    try {
      watch(target, { recursive: true }, rebuild);
    } catch {
      watch(target, rebuild);
    }
  }
  console.log('正在监听 src/pages/ 与 manifest.json，按 Ctrl+C 退出');
} else {
  await buildRuntime();
  await buildPages();
  console.log('构建完成');
}
