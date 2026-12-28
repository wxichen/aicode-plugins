import { build, context } from 'esbuild';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync, watch } from 'node:fs';
import path from 'node:path';
import { addFeedbackPage } from '../feedback-client/bundle.mjs';
import { buildPluginPages } from './build-pages.mjs';

const args = new Set(process.argv.slice(2));
const manifest = JSON.parse(await readFile('plugin.json', 'utf8'));
const entry = manifest?.runtime?.entry || 'dist/main.js';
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
  target: 'node12',
  minify: args.has('--minify'),
  sourcemap: false,
  legalComments: 'none',
  logLevel: 'warning'
};

/**
 * 把 assets/catalog.json 内联进进程代码：进程读不到插件包内资源，
 * 但需要清单来校验播放请求、列出可用动画。
 */
async function syncCatalogData() {
  const raw = await readFile('assets/catalog.json', 'utf8');
  const parsed = JSON.parse(raw);
  const source =
    '/**\n * 素材清单的构建期内联版本，由 build.mjs 从 assets/catalog.json 生成，请勿手改。\n */\n\n' +
    "import type { AnimationCatalog } from './core/catalog';\n\n" +
    'export const CATALOG_JSON: AnimationCatalog = ' +
    JSON.stringify(parsed) +
    ';\n';
  const target = path.resolve('src/catalog-data.ts');
  const current = await readFile(target, 'utf8').catch(() => '');
  if (current !== source) await writeFile(target, source, 'utf8');
}

/**
 * 把 assets/roles.json 内联进进程代码：角色素材在数据目录、角色映射在包里，
 * 进程读不到包内资源，需要它来下载角色素材与按角色选动画。
 */
async function syncRolesData() {
  const raw = await readFile('assets/roles.json', 'utf8');
  const parsed = JSON.parse(raw);
  const source =
    '/**\n * 角色包数据的构建期内联版本，由 build.mjs 从 assets/roles.json 生成，请勿手改。\n */\n\n' +
    "import type { RolePack } from './core/roles';\n\n" +
    'export const ROLES_JSON: RolePack = ' +
    JSON.stringify(parsed) +
    ';\n';
  const target = path.resolve('src/roles-data.ts');
  const current = await readFile(target, 'utf8').catch(() => '');
  if (current !== source) await writeFile(target, source, 'utf8');
}

async function buildPages() {
  const pages = await buildPluginPages(process.cwd(), { minify: args.has('--minify') });
  await addFeedbackPage(process.cwd(), manifest);
  for (const page of pages) {
    const kib = (page.size / 1024).toFixed(1);
    console.log(`构建页面 -> ${path.relative(process.cwd(), page.output)} (${kib} KiB)`);
  }
}

if (args.has('--watch')) {
  await syncCatalogData();
  await syncRolesData();
  const ctx = await context(options);
  await ctx.watch();
  await buildPages();

  const pagesDir = path.join(process.cwd(), 'src/pages');
  let timer;
  const rebuild = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      buildPages().catch((error) => console.error(`页面构建失败: ${error.message}`));
    }, 150);
  };
  if (existsSync(pagesDir)) {
    try {
      watch(pagesDir, { recursive: true }, rebuild);
    } catch {
      watch(pagesDir, rebuild);
    }
  }
  console.log('正在监听 src/ 与 src/pages/，按 Ctrl+C 退出');
} else {
  await syncCatalogData();
  await syncRolesData();
  await build(options);
  await buildPages();
  console.log(`构建完成 -> ${path.relative(process.cwd(), outfile)}`);
}
