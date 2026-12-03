#!/usr/bin/env node
/**
 * 页面视觉检查：起一个最小宿主，用 Playwright 打开构建后的页面并截图。
 *
 * 插件的 dist/pages/config.html 依赖 /__aicode/ 下的 Vue 与桥，这里把这些路径
 * 映射到本地文件与一个假的 aicode 桥，好让页面在容器里独立跑起来。
 *
 * 用法：node tools/preview.mjs [--route voice] [--out shot.png] [--width 390]
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

const args = process.argv.slice(2);
const opt = { route: 'voice', out: path.join(ROOT, 'tmp-shot.png'), width: 390, height: 844, click: '', pick: '', during: '' };
for (let i = 0; i < args.length; i += 2) {
  const key = args[i].replace(/^--/, '');
  const raw = args[i + 1];
  opt[key] = typeof opt[key] === 'string' && ['click', 'pick', 'during'].includes(key) ? raw : isNaN(Number(raw)) ? raw : Number(raw);
}

const PROFILE = [
  '# 语气档案',
  '更新：2026-12-03 · 来自 12 段样本',
  '',
  '## 句子',
  '- 短句为主，一句一个意思；很少用「综上所述」这类总结句。',
  '- 段落之间常直接跳到结论，不铺垫。',
  '',
  '## 用词',
  '- 具体名词优先：写「三行代码」不写「少量代码」。',
  '  - 二级缩进也测一下，看看深层缩进会不会把文本顶出去',
  '  - 很长的英文标识符也要能断行：plugin__wxichen_guizang_design__library_handler_invocation_path',
  '',
  '## 不用的表达',
  '- 不用「赋能」「抓手」「闭环」这类行话。',
  '- 不用感叹号；不用「让我们一起」。',
  '',
  '## 段落',
  '开头先给结论，再补理由。需要例子时直接贴一段自己写过的东西，不解释例子是什么意思。这一行刻意写得很长，用来检查长中文段落是否会在面板内自动换行，还是会横向撑出去把整个页面顶宽。'
].join('\n');

const AI_JS = `
window.aicode = {
  context: async () => ({
    pluginId: 'wxichen.guizang-design', pageId: 'studio', slot: 'drawer.footer',
    version: '1.1.0', languageTag: 'zh-CN', theme: 'light', workspaceName: 'default',
    contextKey: 'k', visible: true, home: '/root', workspace: '/root/workspace', dataDir: '/root/.aicode/plugins/data/x'
  }),
  __calls: [],
  invoke: async (handler, payload) => {
    window.aicode.__calls.push([handler, payload]);
    if (handler === 'tools.voice') {
      if (payload && payload.action === 'sessions') return { sessions: [
        { id: 's1', title: '设计稿讨论', updatedAt: 1764800000000, messageCount: 12 },
        { id: 's2', title: '插件发布记录', updatedAt: 1764700000000, messageCount: 30 },
        { id: 's3', title: '', updatedAt: 1764600000000, messageCount: 3 }
      ] };
      if (payload && payload.action === 'clear') {
        await new Promise((r) => setTimeout(r, 900));
        return { profile: true, corpus: true, text: 'ok' };
      }
      if (payload && payload.action === 'collect') {
      await new Promise((r) => setTimeout(r, 600));
      return { messages: 4, sessions: 1, scanned: 20, chars: 900, text: 'ok' };
    }
      return { text: ${JSON.stringify(PROFILE)} };
    }
    if (handler === 'tools.library') return { works: [] };
    if (handler === 'tools.package') return { examples: [] };
    if (handler === 'tools.render') return { playwright: true, summary: 'ok' };
    return {};
  },
  toast: async () => {}, ui: { close: async () => {} },
  chat: { createSession: async () => ({ session: { id: 's' } }) },
  applyTheme: () => {}, events: { on: () => () => {} }
};
window.AicodeUI = { install(app) {} };
`;

const server = createServer(async (req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0]);
  try {
    if (url === '/__aicode/aicode.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' });
      return res.end(AI_JS);
    }
    if (url === '/__aicode/aicode-ui-vue.js' || url === '/__aicode/theme.css' || url === '/__aicode/ui.css') {
      res.writeHead(200, { 'content-type': url.endsWith('.css') ? 'text/css' : 'text/javascript' });
      return res.end('');
    }
    if (url === '/__aicode/vue.global.prod.js') {
      const vue = await readFile(path.join(ROOT, 'node_modules/vue/dist/vue.global.prod.js'));
      res.writeHead(200, { 'content-type': 'text/javascript' });
      return res.end(vue);
    }
    const file = path.join(ROOT, 'dist/pages', url.replace(/^\//, '') || 'config.html');
    const body = await readFile(file);
    const type = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html';
    res.writeHead(200, { 'content-type': type });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end('not found');
  }
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const pageUrl = `http://127.0.0.1:${port}/config.html#/${opt.route}`;

const { chromium } = await (async () => {
  const roots = [ROOT, process.cwd(), ...(process.env.NODE_PATH || '').split(path.delimiter).filter(Boolean)];
  for (const name of ['playwright', 'playwright-core']) {
    try {
      const entry = require.resolve(name, { paths: roots });
      const module = await import(pathToFileURL(entry).href);
      return module.default || module;
    } catch {
      continue;
    }
  }
  throw new Error('需要 playwright：把它装在插件目录或 NODE_PATH 上');
})();

const browser = await chromium.launch({ args: ['--no-sandbox', '--font-render-hinting=none'] });
try {
  const page = await browser.newPage({ viewport: { width: opt.width, height: opt.height }, deviceScaleFactor: 2 });
  await page.goto(pageUrl, { waitUntil: 'networkidle' });
  await page.waitForTimeout(800);
  page.on('dialog', (dialog) => dialog.accept());
  if (opt.click) {
    await page.getByRole('button', { name: opt.click }).first().click();
    await page.waitForTimeout(600);
  }
  if (opt.pick) {
    if (opt.during === 'cancel') {
      await page.getByText('设计稿讨论', { exact: true }).first().click();
      await page.waitForTimeout(150);
      await page.getByRole('button', { name: /学习选中的/ }).first().click();
      await page.waitForTimeout(200);
      await page.getByRole('button', { name: '取消' }).first().click();
      const calls = await page.evaluate(() => window.aicode.__calls.filter(([h, p]) => p && p.action === 'collect').map(([h, p]) => p.sessionIds));
      console.log('取消后的 collect 次数:', calls.length, JSON.stringify(calls));
    }
    for (const title of opt.pick.split(',')) {
      await page.getByRole('checkbox').filter({ has: page.locator('xpath=..') }).nth(0).waitFor({ timeout: 5000 }).catch(() => {});
      await page.getByText(title.trim(), { exact: true }).first().click();
      await page.waitForTimeout(200);
    }
    if (opt.during) {
      await page.getByRole('button', { name: /学习选中的/ }).first().click();
      await page.waitForTimeout(250);
      await page.screenshot({ path: opt.out.replace(/\.png$/, '-during.png'), fullPage: true });
      console.log('during 截图已保存');
    }
  }
  await page.screenshot({ path: opt.out, fullPage: true });

  const overflow = await page.evaluate(() => {
    const root = document.querySelector('.gz-page');
    const limit = document.documentElement.clientWidth;
    const out = [];
    for (const el of Array.from(document.querySelectorAll('body *'))) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      if (rect.right > limit + 1) {
        out.push({
          tag: el.tagName.toLowerCase(),
          cls: String(el.className || '').slice(0, 40),
          right: Math.round(rect.right),
          width: Math.round(rect.width),
          viewport: limit,
          text: (el.textContent || '').slice(0, 30)
        });
      }
    }
    const wide = [];
    for (const el of Array.from(document.querySelectorAll('html, body, body *'))) {
      if (el.scrollWidth > limit + 1) {
        wide.push({ tag: el.tagName.toLowerCase(), cls: String(el.className || '').slice(0, 30), scrollWidth: el.scrollWidth });
      }
    }
    return {
      wide: wide.slice(0, 10),
      docWidth: document.documentElement.scrollWidth,
      viewport: limit,
      rootRight: Math.round(root?.getBoundingClientRect().right || 0),
      out: out.slice(0, 12)
    };
  });
  const calls = await page.evaluate(() => (window.aicode.__calls || []).map(([h, p]) => [h, p && p.action]));
  console.log(JSON.stringify({ ...overflow, calls }, null, 2));
  console.log('截图：' + opt.out);
} finally {
  await browser.close();
  server.close();
}
