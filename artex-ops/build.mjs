import { build, context } from 'esbuild';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync, watch } from 'node:fs';
import path from 'node:path';
import { buildPluginPages } from './build-pages.mjs';

const args = new Set(process.argv.slice(2));
const manifest = JSON.parse(await readFile('plugin.json', 'utf8'));
const entry = manifest?.runtime?.entry || 'dist/main.js';
const outfile = path.resolve(entry);

if (!outfile.startsWith(process.cwd() + path.sep)) {
  throw new Error(`runtime.entry 不能指向项目目录外: ${entry}`);
}

const BRIDGE_SOURCE_FILE = 'src/bridge/bridge.mjs';
const BRIDGE_MODULE = 'src/bridge/bridge-source.ts';

// 桥要部署到执行环境（本地容器或 SSH 远端服务器）作为独立单文件运行，而插件运行时
// 读不到插件包内资源，因此构建期把桥连同它依赖的 netcore 打包成单文件 CJS 并内联。
async function emitBridgeSource() {
  const result = await build({
    entryPoints: [BRIDGE_SOURCE_FILE],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    write: false,
    legalComments: 'none',
    logLevel: 'warning'
  });
  const source = result.outputFiles[0].text;
  const content =
    '/** 构建期由 build.mjs 从 src/bridge/bridge.mjs 打包生成，请勿手改。 */\n\n' +
    'export const BRIDGE_SOURCE = ' +
    JSON.stringify(source) +
    ';\n';
  const current = existsSync(BRIDGE_MODULE) ? await readFile(BRIDGE_MODULE, 'utf8') : '';
  if (current !== content) await writeFile(BRIDGE_MODULE, content, 'utf8');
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

async function buildPages() {
  const pages = await buildPluginPages(process.cwd(), { minify: args.has('--minify') });
  for (const page of pages) {
    console.log('构建页面 -> ' + path.relative(process.cwd(), page.output) + ' (' + (page.size / 1024).toFixed(1) + ' KiB)');
  }
}

if (args.has('--watch')) {
  await emitBridgeSource();
  const ctx = await context(options);
  await ctx.watch();
  await buildPages();
  const pagesDir = path.join(process.cwd(), 'src/pages');
  let timer;
  const rebuild = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      buildPages().catch((error) => console.error('页面构建失败: ' + error.message));
    }, 150);
  };
  if (existsSync(pagesDir)) {
    try {
      watch(pagesDir, { recursive: true }, rebuild);
    } catch {
      watch(pagesDir, rebuild);
    }
  }
  watch(BRIDGE_SOURCE_FILE, () => {
    emitBridgeSource().catch((error) => console.error('桥源码同步失败: ' + error.message));
  });
  console.log('正在监听 src/、src/pages/ 与 src/bridge/bridge.mjs，按 Ctrl+C 退出');
} else {
  await emitBridgeSource();
  await build(options);
  await buildPages();
  console.log('构建完成');
}
