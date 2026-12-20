/**
 * 页面冒烟测试（Node 环境）：用最小 DOM 替身 + vm.SourceTextModule 加载构建后的 ESM bundle，
 * 验证主页面与配置页能挂载、渲染出内置清单条目，并走通点击详情与导入调用。
 * 运行：node --experimental-vm-modules test/page-smoke.mjs
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function matches(el, selector) {
  if (!selector) return false;
  selector = String(selector).trim();
  if (selector === '[autofocus]:not(:disabled)') return false;
  if (selector.startsWith('.')) return String(el.attrs.class || '').split(/\s+/).includes(selector.slice(1));
  if (selector.startsWith('#')) return el.attrs.id === selector.slice(1);
  if (selector.startsWith('[')) {
    const m = selector.match(/^\[([\w-]+)(?:="([^"]*)")?\]/);
    if (!m) return false;
    const value = el.attrs[m[1]];
    return m[2] === undefined ? value !== undefined : value === m[2];
  }
  return String(el.tag).toUpperCase() === selector.toUpperCase();
}

class El {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.parent = null;
    this.text = '';
    this.attrs = {};
    this.style = {};
    this.listeners = {};
    this._html = '';
    this.classList = { add() {}, remove() {}, contains() { return false; } };
  }
  appendChild(child) { child.parent = this; this.children.push(child); return child; }
  insertBefore(child, ref) {
    child.parent = this;
    const index = this.children.indexOf(ref);
    if (index < 0) this.children.push(child); else this.children.splice(index, 0, child);
    return child;
  }
  removeChild(child) {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    child.parent = null;
  }
  setAttribute(key, value) { this.attrs[key] = String(value); }
  removeAttribute(key) { delete this.attrs[key]; }
  addEventListener(type, handler) {
    (this.listeners[type] = this.listeners[type] || []).push(handler);
  }
  removeEventListener(type, handler) {
    const list = this.listeners[type] || [];
    const index = list.indexOf(handler);
    if (index >= 0) list.splice(index, 1);
  }
  dispatch(type) {
    const event = { type, target: this, currentTarget: this, stopPropagation() {}, preventDefault() {}, _vts: Date.now() };
    for (const handler of (this.listeners[type] || []).slice()) handler(event);
  }
  findAll(predicate, out = []) {
    if (predicate(this)) out.push(this);
    for (const child of this.children) child.findAll(predicate, out);
    return out;
  }
  querySelector(selector) {
    const match = this.findAll((el) => matches(el, selector));
    return match.length ? match[0] : null;
  }
  querySelectorAll(selector) {
    return this.findAll((el) => matches(el, selector));
  }
  contains(other) {
    if (other === this) return true;
    return this.children.some((child) => child.contains && child.contains(other));
  }
  focus() {}
  blur() {}
  getBoundingClientRect() { return { left: 0, top: 0, width: 300, height: 200 }; }
  getAttribute(name) { return this.attrs[name] !== undefined ? this.attrs[name] : null; }
  hasChildNodes() { return this.children.length > 0 || this.text.length > 0; }
  replaceChild(next, prev) {
    const index = this.children.indexOf(prev);
    if (index >= 0) { this.children[index] = next; next.parent = this; }
  }
  get textContent() { return this.children.length ? this.children.map((c) => c.textContent).join('') : this.text; }
  set textContent(value) { this.children = []; this.text = String(value); }
  get innerHTML() { return this._html; }
  set innerHTML(value) { this._html = String(value); }
  get parentNode() { return this.parent; }
  get nodeType() { return this.tag === '#text' ? 3 : this.tag === '#comment' ? 8 : 1; }
  get nodeName() { return this.tag; }
  get tagName() { return String(this.tag).toUpperCase(); }
  get nodeValue() { return this.text; }
  set nodeValue(v) { this.text = String(v); }
  remove() { if (this.parent) this.parent.removeChild(this); }
  get firstChild() { return this.children[0] || null; }
  get nextSibling() {
    if (!this.parent) return null;
    const index = this.parent.children.indexOf(this);
    return this.parent.children[index + 1] || null;
  }
}

const root = new El('div');
const documentLike = {
  createElement: (tag) => new El(tag),
  createElementNS: (_ns, tag) => new El(tag),
  createTextNode: (text) => { const el = new El('#text'); el.text = String(text); return el; },
  createComment: () => new El('#comment'),
  querySelector: (sel) => {
    if (sel === '#app') return root;
    if (sel === 'body') return documentLike.body;
    if (sel === 'html') return documentLike.documentElement;
    return null;
  },
  querySelectorAll: () => [],
  getElementById: () => null,
  documentElement: new El('html'),
  head: new El('head'),
  body: new El('body')
};

globalThis.document = documentLike;
globalThis.window = globalThis;
try {
  Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'node' }, configurable: true });
} catch {}
globalThis.Element = El;
globalThis.MutationObserver = class { observe() {} disconnect() {} takeRecords() { return []; } };
globalThis.HTMLElement = El;
globalThis.SVGElement = El;
globalThis.Node = El;
globalThis.Text = El;
globalThis.Comment = El;
globalThis.Event = class { constructor(type) { this.type = type; } };
globalThis.CustomEvent = globalThis.Event;
globalThis.MouseEvent = globalThis.Event;
globalThis.KeyboardEvent = globalThis.Event;
globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};

// 宿主资源路径可在别的环境通过 PERKS_HOST_UI_DIR 指定；找不到时跳过本测试。
const HOST_UI_DIR = process.env.PERKS_HOST_UI_DIR || '/tmp/AiCode-src/app/src/main/assets/plugin-ui';
const vuePath = path.join(HOST_UI_DIR, 'vue.global.prod.js');
const uiPath = path.join(HOST_UI_DIR, 'aicode-ui-vue.js');
if (!existsSync(vuePath) || !existsSync(uiPath)) {
  console.log('跳过页面冒烟测试：未找到宿主插件 UI 资源（PERKS_HOST_UI_DIR=' + HOST_UI_DIR + '）');
  process.exit(0);
}

// 宿主 Vue global build 以 IIFE 挂到 window.Vue；用经典脚本执行，避免 ESM 包装丢失全局赋值。
const vueCode = readFileSync(vuePath, 'utf8');
vm.runInThisContext(vueCode, { filename: 'vue.global.prod.js' });
console.log('Vue loaded:', typeof globalThis.Vue);

// 宿主组件库（aicode-* 组件）是 IIFE，读 window.Vue 后挂 window.AicodeUI。
const uiCode = readFileSync(uiPath, 'utf8');
vm.runInThisContext(uiCode, { filename: 'aicode-ui-vue.js' });
console.log('AicodeUI loaded:', typeof globalThis.AicodeUI);

const assets = path.join('dist', 'pages', 'assets');
const files = readdirSync(assets);
const pageChunk = files.find((f) => f.startsWith('perks-') && f.endsWith('.js'));
const helperChunk = files.find((f) => f.startsWith('_plugin-vue_export-helper'));

const calls = [];
const storage = new Map();
globalThis.aicode = {
  context: async () => ({ pluginId: 'wxichen.perks', pageId: 'perks', slot: 'settings.ai', version: '1.0.0' }),
  toast: async (message) => { calls.push(['toast', message]); return { ok: true }; },
  ui: {
    openUrl: async (url) => { calls.push(['openUrl', url]); return { ok: true }; },
    close: async () => ({ ok: true }),
    onBack: async () => () => {}
  },
  clipboard: { write: async (text) => { calls.push(['clipboard', text]); return { ok: true }; } },
  events: { on: () => () => {} },
  fs: {
    read: async (p) => { const value = storage.get(p); if (value === undefined) throw new Error('ENOENT'); return { content: value }; },
    write: async (p, content) => { storage.set(p, content); }
  },
  secrets: {
    get: async (key) => ({ value: storage.get('secret:' + key) || '' }),
    set: async (key, value) => { storage.set('secret:' + key, value); return { ok: true }; }
  },
  // 远程拉取失败，验证回退到内置清单；要验证远程成功路径时改成 200 + 真实 JSON
  http: { request: async () => ({ status: 503, headers: {}, body: '' }) },
  providers: {
    register: async (id, options) => {
      calls.push(['register', id, options && options.baseUrl]);
      return { providerId: 'plugin:wxichen.perks:' + id, format: 'openai', baseUrl: options && options.baseUrl, created: true };
    },
    listModels: async (id) => ({ providerId: id, models: [], selectedModel: '' }),
    addModel: async (id, model) => { calls.push(['addModel', id, model]); return { providerId: id, models: [model], selectedModel: model }; },
    deleteModel: async (id, model) => ({ providerId: id, models: [], selectedModel: '' }),
    setApiKey: async (id, key) => { calls.push(['setApiKey', id, key.slice(0, 4)]); return { providerId: id, hasKey: true }; }
  }
};

// vm 模块在独立 context 里运行，全局对象要显式挂到该 context 上（globalThis 上的赋值不会自动继承）。
const sandbox = {
  console, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, Promise, Date, Math, JSON,
  Object, Array, String, Number, Boolean, Symbol, Map, Set, WeakMap, WeakSet, Error, TypeError, RangeError,
  RegExp, Function, Proxy, Reflect, Uint8Array, Int32Array, Float64Array, ArrayBuffer, DataView,
  encodeURIComponent, decodeURIComponent, parseInt, parseFloat, isNaN, isFinite,
  document: documentLike,
  MutationObserver: globalThis.MutationObserver,
  HTMLElement: El, SVGElement: El, Node: El, Text: El, Comment: El, Element: El,
  Event: globalThis.Event, CustomEvent: globalThis.Event, MouseEvent: globalThis.Event, KeyboardEvent: globalThis.Event,
  requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame,
  Vue: globalThis.Vue,
  AicodeUI: globalThis.AicodeUI,
  aicode: globalThis.aicode,
  console,
  navigator: { userAgent: 'node' },
  location: { href: 'https://appassets.androidplatform.net/', protocol: 'https:' }
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
sandbox.self = sandbox;
const context = vm.createContext(sandbox);
const cache = new Map();
function loadModule(fileName) {
  if (cache.has(fileName)) return cache.get(fileName);
  const code = readFileSync(path.join(assets, fileName), 'utf8');
  const mod = new vm.SourceTextModule(code, { context, identifier: fileName });
  cache.set(fileName, mod);
  return mod;
}

async function runPage(chunk) {
  const mod = loadModule(chunk);
  await mod.link((specifier) => {
    const target = specifier.replace(/^\.\//, '');
    return loadModule(target);
  });
  await mod.evaluate();
  await new Promise((r) => setTimeout(r, 200));
  return mod;
}

try {
  await runPage(pageChunk);
  console.log('page mounted');
  await new Promise((r) => setTimeout(r, 500));
  console.log('root children:', root.children.length);
  const text = root.textContent;
  console.log('rendered text includes title:', text.includes('免费模型福利'));
  console.log('rendered text includes item:', text.includes('GPT-6.3 Astra'));
  console.log('rendered text includes api item:', text.includes('免费模型 API'));
  console.log('rendered text includes hajimi:', text.includes('哈基米'));
  console.log('rendered text includes freepi:', text.includes('magpie-freepi-auth'));
  if (!text.includes('GPT-6.3 Astra')) {
    console.error('render check failed; text head:', text.slice(0, 300));
    process.exitCode = 1;
  }

  // 卡片：只展示标题/状态/简介/截止时间，获取方法与模型列表都在详情页
  // 清单顺序会调整（新福利置顶），这里按内容找 Arena 卡片而不是写死第一张
  const cards = root.findAll((el) => String(el.className || el.attrs.class || '').includes('perk-card'));
  console.log('cards:', cards.length);
  if (cards.length === 0) throw new Error('no perk card rendered');
  const arenaCard = cards.find((el) => el.textContent.includes('GPT-6.3 Astra'));
  if (!arenaCard) throw new Error('arena card not found');
  const cardText = arenaCard.textContent;
  console.log('card shows deadline label:', cardText.includes('截止时间'));
  console.log('card shows detail hint:', cardText.includes('点击卡片查看详情'));
  console.log('card hides method label:', !cardText.includes('获取方法'));
  console.log('card hides model list:', !cardText.includes('可用模型'));
  if (!cardText.includes('截止时间') || !cardText.includes('点击卡片查看详情')) {
    throw new Error('card should show deadline and detail hint');
  }
  if (cardText.includes('获取方法')) throw new Error('card should not show steps');
  if (cardText.includes('可用模型')) throw new Error('card should not list models');

  // 卡片上直接有「打开 Arena」按钮：点击直接打开网站，不需要进详情页
  const cardOpenBtn = arenaCard.findAll((el) => el.tag === 'button' && el.textContent.trim() === '打开 Arena' && el.listeners.click)[0];
  console.log('card open-site button found:', !!cardOpenBtn);
  if (!cardOpenBtn) throw new Error('card should have an open-site button');
  cardOpenBtn.dispatch('click');
  await new Promise((r) => setTimeout(r, 100));
  const cardOpenCalls = calls.filter((c) => c[0] === 'openUrl');
  console.log('card openUrl calls:', JSON.stringify(cardOpenCalls));
  if (cardOpenCalls.length !== 1 || !String(cardOpenCalls[0][1]).includes('arena.ai')) {
    throw new Error('card open-site button should open url directly');
  }

  // 点卡片（非按钮区域）仍进入详情页
  arenaCard.dispatch('click');
  await new Promise((r) => setTimeout(r, 100));
  if (calls.filter((c) => c[0] === 'openUrl').length !== 1) {
    throw new Error('card click should not open browser again');
  }
  const detailText = root.textContent;
  console.log('detail opened:', detailText.includes('使用步骤') || detailText.includes('获取方法'), detailText.includes('快速导入') || detailText.includes('链接'));
  if (!detailText.includes('获取方法')) throw new Error('detail page did not open: ' + detailText.slice(0, 120));
  console.log('detail shows models:', detailText.includes('可用模型'));
  if (!detailText.includes('可用模型')) throw new Error('detail should list models');

  // 详情页顶部有链接按钮：点直接 openUrl，不再弹确认框
  const openLinkBtn = root.findAll((el) => el.tag === 'button' && el.textContent.trim() === '打开 Arena' && el.listeners.click)[0];
  console.log('detail link button found:', !!openLinkBtn);
  if (!openLinkBtn) throw new Error('detail link button not found');
  // 链接按钮应在详情顶部（排在「状态」之前）
  console.log('link button above status:', detailText.indexOf('打开 Arena') < detailText.indexOf('状态'));
  if (detailText.indexOf('打开 Arena') > detailText.indexOf('状态')) throw new Error('link button should be at top');
  openLinkBtn.dispatch('click');
  await new Promise((r) => setTimeout(r, 100));
  const dialogMask = documentLike.body.findAll((el) => String(el.attrs.class || '').includes('aicode-dialog-mask'))[0];
  console.log('no confirm dialog:', !dialogMask);
  if (dialogMask) throw new Error('link button should open directly without confirm dialog');
  const openCalls = calls.filter((c) => c[0] === 'openUrl');
  console.log('openUrl calls:', JSON.stringify(openCalls));
  if (openCalls.length !== 2 || !String(openCalls[1][1]).includes('arena.ai')) {
    throw new Error('link button should open the site directly');
  }

  // 返回列表
  const backBtn = root.findAll((el) => String(el.attrs['aria-label'] || '') === '返回')[0];
  if (!backBtn) throw new Error('back button not found');
  backBtn.dispatch('click');
  await new Promise((r) => setTimeout(r, 100));

  // 列表卡片上直接点「导入到提供商」：先 register 再 addModel，且不用进详情页
  const apiCard = root.findAll((el) => String(el.className || el.attrs.class || '').includes('perk-card'))
    .find((el) => el.textContent.includes('免费模型 API'));
  if (!apiCard) throw new Error('api card not found');
  const cardImportBtn = apiCard.findAll((el) => el.textContent.trim() === '导入到提供商' && el.listeners.click)[0];
  console.log('card import button found:', !!cardImportBtn);
  if (!cardImportBtn) throw new Error('api card should have import button');
  cardImportBtn.dispatch('click');
  await new Promise((r) => setTimeout(r, 200));
  const added = calls.filter((c) => c[0] === 'addModel');
  const keyCalls = calls.filter((c) => c[0] === 'setApiKey');
  console.log('addModel calls:', added.length, 'setApiKey calls:', keyCalls.length);
  if (added.length !== 16) throw new Error('expected 16 addModel calls, got ' + added.length);
  if (keyCalls.length !== 1) throw new Error('expected 1 setApiKey call');
  const registerCalls = calls.filter((c) => c[0] === 'register');
  console.log('register calls:', JSON.stringify(registerCalls));
  if (registerCalls.length !== 1 || registerCalls[0][1] !== 'freehub'
    || registerCalls[0][2] !== 'http://81.70.62.207:8008/v1') {
    throw new Error('import should register provider before addModel');
  }
  const firstAdd = calls.findIndex((c) => c[0] === 'addModel');
  const registerAt = calls.findIndex((c) => c[0] === 'register');
  if (registerAt < 0 || registerAt > firstAdd) throw new Error('register must come before addModel');
  const successToasts = calls.filter((c) => c[0] === 'toast').map((c) => c[1]);
  console.log('success toasts:', JSON.stringify(successToasts));
  if (!successToasts.some((text) => text.includes('已同步 16 个模型'))) {
    throw new Error('import success should toast the result');
  }

  // 导入失败也必须给出提示：把宿主接口改成抛错后重新导入
  const failingProviders = globalThis.aicode.providers;
  globalThis.aicode.providers = {
    ...failingProviders,
    addModel: async () => { throw new Error('PROVIDER_NOT_FOUND'); }
  };
  const toastCountBeforeFail = calls.filter((c) => c[0] === 'toast').length;
  const retryBtn = root.findAll((el) => el.textContent.trim() === '导入到提供商' && el.listeners.click)[0];
  if (!retryBtn) throw new Error('retry import button not found');
  retryBtn.dispatch('click');
  await new Promise((r) => setTimeout(r, 200));
  const failToasts = calls.filter((c) => c[0] === 'toast').slice(toastCountBeforeFail).map((c) => c[1]);
  console.log('failure toasts:', JSON.stringify(failToasts));
  if (!failToasts.some((text) => text.includes('导入失败'))) {
    throw new Error('import failure should toast the reason');
  }
  globalThis.aicode.providers = failingProviders;

  // 点 Magpie 卡片进详情，能看到安装步骤
  const backBtn2 = root.findAll((el) => String(el.attrs['aria-label'] || '') === '返回')[0];
  if (backBtn2) backBtn2.dispatch('click');
  await new Promise((r) => setTimeout(r, 100));
  const freepiCard = root.findAll((el) => String(el.className || el.attrs.class || '').includes('perk-card'))
    .find((el) => el.textContent.includes('magpie-freepi-auth'));
  console.log('freepi card rendered:', !!freepiCard);
  if (!freepiCard) throw new Error('freepi card not rendered');
  freepiCard.dispatch('click');
  await new Promise((r) => setTimeout(r, 100));
  if (!root.textContent.includes('magpie plugin add magpie-freepi-auth')) {
    throw new Error('magpie detail should show install steps');
  }
  console.log('list, import and click flow ok');
} catch (error) {
  console.error('page exec failed:', error.stack || error.message);
  process.exitCode = 1;
}
