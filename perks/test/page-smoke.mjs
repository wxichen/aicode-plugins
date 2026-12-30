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

const pageDir = path.join('dist', 'pages');
const assets = path.join(pageDir, 'assets');
const html = readFileSync(path.join(pageDir, 'perks.html'), 'utf8');
const entryMatch = html.match(/<script[^>]*type="module"[^>]*src="\.\/assets\/([^"]+\.js)"/);
const pageChunk = entryMatch ? entryMatch[1]
  : readdirSync(assets).find((f) => f.startsWith('perks-') && f.endsWith('.js'));
if (!pageChunk || !existsSync(path.join(assets, pageChunk))) {
  console.error('未找到页面入口 chunk：' + String(pageChunk));
  process.exit(1);
}
console.log('page chunk:', pageChunk);

const calls = [];
let onEvent;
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
  events: { on: (fn) => { onEvent = fn; return () => { onEvent = null; }; } },
  invoke: async (handler, args) => {
    calls.push(['invoke', handler, args.resyncProvider]);
    if (handler === 'sync.page') return new Promise(() => {});
    if (handler === 'quwork.ensure') return { running: true };
    if (handler === 'quwork.state') {
      return {
        running: true,
        baseUrl: 'http://127.0.0.1:18981/v1',
        error: '',
        providerReady: false,
        providerError: 'QuWork 口令写入失败（PROVIDER_NOT_FOUND）',
        account: {
          loggedIn: false, id: '', phone: '', uid: '', active: false, apiKeyMasked: '', inviteCode: '',
          inviteBound: false, inviteMessage: '', wechatBound: false, points: null, expireAt: 0,
          checkedInToday: false, consecutiveDays: 0, checkinMessage: ''
        },
        accounts: [],
        models: [{ id: 'deepseek-flash', name: 'DeepSeek' }],
        inviteTarget: '985960',
        autoCheckin: true
      };
    }
    if (handler === 'quwork.sendCode') return { ok: false, message: '请输入正确的 11 位手机号' };
    return { ok: true, state: { accounts: [], autoCheckin: true } };
  },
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

// 固定测试时钟：内置清单会随真实日期过期，页面按 Date.now() 分组；锁在清单更新当天保证断言稳定。
const FIXED_NOW = Date.parse('2026-12-21T18:00:00+08:00');
class FixedDate extends Date {
  constructor(...args) {
    if (args.length === 0) super(FIXED_NOW);
    else super(...args);
  }
  static now() { return FIXED_NOW; }
}

// vm 模块在独立 context 里运行，全局对象要显式挂到该 context 上（globalThis 上的赋值不会自动继承）。
const sandbox = {
  console, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, Promise, Date: FixedDate, Math, JSON,
  Object, Array, String, Number, Boolean, Symbol, Map, Set, WeakMap, WeakSet, Error, TypeError, RangeError,
  RegExp, Function, Proxy, Reflect, Uint8Array, Int32Array, Float64Array, ArrayBuffer, DataView,
  encodeURIComponent, decodeURIComponent, parseInt, parseFloat, isNaN, isFinite,
  document: documentLike,
  MutationObserver: globalThis.MutationObserver,
  HTMLElement: El, SVGElement: El, Node: El, Text: El, Comment: El, Element: El,
  Event: globalThis.Event, CustomEvent: globalThis.Event, MouseEvent: globalThis.Event, KeyboardEvent: globalThis.Event,
  requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame,
  ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
  addEventListener: () => {},
  removeEventListener: () => {},
  innerWidth: 1024,
  innerHeight: 768,
  scrollY: 0,
  scrollTo: () => {},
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
  const checks = () => calls.filter(([op, name]) => op === 'invoke' && name === 'quwork.ensure').length;
  const resumed = { name: 'ui.lifecycle', payload: { visible: true, reason: 'resumed' } };
  if (checks() !== 1) throw new Error('挂载时未检查本地网关');
  if (!calls.some(([, name]) => name === 'sync.page')) throw new Error('首屏未触发后台更新');
  onEvent({ name: 'ui.lifecycle', payload: { visible: false, reason: 'hidden' } });
  if (checks() !== 1) throw new Error('隐藏时不应唤起网关');
  onEvent(resumed);
  if (checks() !== 2 || calls.some(([, name]) => name === 'quwork.state')) throw new Error('恢复列表时只应检查网关');
  console.log('root children:', root.children.length);
  const text = root.textContent;
  console.log('rendered text includes title:', text.includes('免费模型福利'));
  console.log('rendered text includes item:', text.includes('GPT-6.3 Astra'));
  console.log('rendered text includes quwork item:', text.includes('QuWork 免费模型网关'));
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

  // 列表卡片上点「导入到提供商」是 API 类福利的旧流程（freehub 已下架）；
  // 现在改为验证新的 QuWork 网关条目：点卡片进详情能看到手机号登录面板。
  const quworkCard = root.findAll((el) => String(el.className || el.attrs.class || '').includes('perk-card'))
    .find((el) => el.textContent.includes('QuWork 免费模型网关'));
  if (!quworkCard) throw new Error('quwork card not found');
  quworkCard.dispatch('click');
  await new Promise((r) => setTimeout(r, 200));
  const quworkDetail = root.textContent;
  console.log('quwork detail shows login:', quworkDetail.includes('QuWork 账号'), quworkDetail.includes('发送验证码'));
  if (!quworkDetail.includes('发送验证码')) throw new Error('quwork detail should show login panel');
  onEvent(resumed);
  const syncModes = calls.filter(([, name]) => name === 'quwork.state').map(([, , resync]) => resync);
  if (syncModes.length !== 2 || syncModes[0] !== true || syncModes[1] !== false) {
    throw new Error('只应在主动打开详情时强制同步口令');
  }
  console.log('QuWork page mount and resume ok');
  if (!quworkDetail.includes('QuWork 口令写入失败（PROVIDER_NOT_FOUND）')) throw new Error('quwork provider error missing');
  const sendBtn = root.findAll((el) => el.tag === 'button' && el.textContent.trim() === '发送验证码' && el.listeners.click)[0];
  if (!sendBtn) throw new Error('send code button not found');
  sendBtn.dispatch('click');
  await new Promise((r) => setTimeout(r, 100));
  // 未填手机号只给提示，不调宿主
  console.log('send code without phone blocked:', root.textContent.includes('请输入正确的 11 位手机号'));
  const backBtnAfterQuwork = root.findAll((el) => String(el.attrs['aria-label'] || '') === '返回')[0];
  if (backBtnAfterQuwork) backBtnAfterQuwork.dispatch('click');
  await new Promise((r) => setTimeout(r, 100));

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
  console.log('list, quwork panel and click flow ok');
} catch (error) {
  console.error('page exec failed:', error.stack || error.message);
  process.exitCode = 1;
}
// 页面挂载了 60s 定时器（setInterval），不显式退出会让 Node 一直等下去。
process.exit(process.exitCode || 0);
