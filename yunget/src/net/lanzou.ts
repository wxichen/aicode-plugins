/**
 * 蓝奏云客户端。
 *
 * 蓝奏没有 JSON API：分享页、解锁、分页、取链全是 HTML + 表单，
 * 且重定向必须手动跟随（每一跳的 Set-Cookie 都要收进分 host 的 jar）。
 * 取链链路：分享页 → 文件页 → 同源 iframe → ajaxm.php → /file/xxx → 302 → CDN。
 */

import { request, type HttpResponse } from './http';
import { UA_CHROME } from './user-agents';
import { buildQuery, sleep } from '../core/format';
import { PluginError } from '../core/errors';
import type { DriveItem, DownloadTarget, ShareOptions, ShareResult } from './types';

const PC_HOST = 'https://pc.woozooo.com';
const MYDISK_PATH = '/mydisk.php';
const MYDISK_FILES_PATH = '/mydisk.php?item=files&action=index';
const ROOT_FOLDER_ID = '-1';
const MAX_REDIRECTS = 8;

const RE_SHARE_HOST = /^(?:[a-z0-9-]+\.)*(?:lanzou[a-z0-9-]*|lan[zs]o[ux]|lanzn|woozooo)\.(?:com|net|org|cn)$/i;
const RE_TITLE = /<title>([^<]+)<\/title>/i;
const RE_IFRAME = /<iframe[^>]+src=["']([^"']+)["']/i;
const RE_ARG1 = /\barg1\s*=\s*'([0-9A-Fa-f]{40})'/;
const RE_SUBDIR = /(?:folderlink|mbxfolder).+?href="\/([^"]+)"[^>]*>\s*(.+?)</gi;

/** acw_sc__v2 挑战：固定置换 + 逐字节异或，纯字符串运算即可通过。 */
const ACW_POS = [
  15, 35, 29, 24, 33, 16, 1, 38, 10, 9, 19, 31, 40, 27, 22, 23, 25, 13, 6, 11,
  39, 18, 20, 8, 14, 21, 32, 26, 2, 30, 7, 4, 17, 5, 3, 28, 34, 37, 12, 36
];
const ACW_MASK = '3000176000856006061501533003690027800375';

export function acwScV2(arg1: string): string {
  const chars = arg1.split('');
  const arranged: string[] = new Array(chars.length);
  for (let index = 0; index < chars.length; index += 1) {
    const position = ACW_POS.indexOf(index + 1);
    if (position >= 0) arranged[position] = chars[index];
  }
  let out = '';
  const source = arranged.join('');
  for (let i = 0; i + 1 < source.length && i + 1 < ACW_MASK.length; i += 2) {
    const left = Number.parseInt(source.slice(i, i + 2), 16);
    const right = Number.parseInt(ACW_MASK.slice(i, i + 2), 16);
    out += (left ^ right).toString(16).padStart(2, '0');
  }
  return out;
}

/** 分 host 的 cookie 集合；蓝奏的分享页、apifile、下载节点各管各的。 */
class CookieJar {
  private readonly hosts = new Map<string, Map<string, string>>();

  absorb(host: string, setCookies: string[]): void {
    if (!setCookies.length) return;
    const store = this.hosts.get(host) ?? new Map<string, string>();
    for (const raw of setCookies) {
      const pair = raw.split(';')[0].trim();
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      store.set(pair.slice(0, eq), pair.slice(eq + 1));
    }
    this.hosts.set(host, store);
  }

  set(host: string, name: string, value: string): void {
    const store = this.hosts.get(host) ?? new Map<string, string>();
    store.set(name, value);
    this.hosts.set(host, store);
  }

  header(host: string, extra?: string): string {
    const store = this.hosts.get(host);
    const parts = store ? [...store].map(([key, value]) => `${key}=${value}`) : [];
    if (extra) parts.push(extra);
    return parts.join('; ');
  }
}

function absolutize(base: string, location: string): string {
  if (location.startsWith('//')) return `https:${location}`;
  if (/^https?:\/\//i.test(location)) return location;
  try {
    return new URL(location, base).toString();
  } catch {
    return location;
  }
}

function isLanzouHost(url: string): boolean {
  try {
    return RE_SHARE_HOST.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

function isLockedPage(html: string): boolean {
  return (
    html.includes('请输入密码') ||
    html.includes('id="pwbox"') ||
    html.includes('input_password') ||
    html.includes('密码不正确')
  );
}

function parseSize(text: string): number {
  const match = /([\d.]+)\s*([KMGT]?)/i.exec(text);
  if (!match) return 0;
  const value = Number.parseFloat(match[1]);
  const unit = (match[2] || '').toUpperCase();
  const power = { '': 0, K: 1, M: 2, G: 3, T: 4 }[unit] ?? 0;
  return Math.round(value * 1024 ** power);
}

/** 页面里 `key: value` 与 `var key = value` 两种写法都可能出现，取最后一段非空。 */
function jsParam(html: string, key: string): string {
  const literal = new RegExp(`['"]${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]\\s*:\\s*(?:'([^']*)'|"([^"]*)"|([^,}\\s]+))`, 'g');
  let value = '';
  for (const match of html.matchAll(literal)) {
    const candidate = match[1] ?? match[2] ?? match[3] ?? '';
    if (candidate) value = candidate.trim();
  }
  if (value) return value;
  return jsVarValue(html, key);
}

function jsVarValue(html: string, name: string): string {
  const pattern = new RegExp(
    `(?:(?:var|let|const)\\s+)?${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=\\s*(?:'([^']*)'|"([^"]*)"|([^;\\s]+))\\s*;?`,
    'g'
  );
  let value = '';
  for (const match of html.matchAll(pattern)) {
    const candidate = match[1] ?? match[2] ?? match[3] ?? '';
    if (candidate) value = candidate.trim();
  }
  return value;
}

/** 剥掉 HTML 注释与行注释；引号内的 `//` 不能误删。 */
function stripNotes(html: string): string {
  let text = html.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  let out = '';
  let quote = '';
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quote) {
      out += char;
      if (char === quote && text[i - 1] !== '\\') quote = '';
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      out += char;
      continue;
    }
    if (char === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
      out += '\n';
      continue;
    }
    out += char;
  }
  return out;
}

/** 新版页面把表单字段写进 `data{...}`，取最长的那个（注释里有诱饵）。 */
function parseFormObject(html: string): Record<string, string> | null {
  let best: string | null = null;
  for (const match of html.matchAll(/data[:\s]+(\{[^}]+\})/g)) {
    if (!best || match[1].length > best.length) best = match[1];
  }
  if (!best) return null;
  const fields: Record<string, string> = {};
  for (const match of best.matchAll(/['"]([^'"]+)['"]\s*:\s*('?[^' },]*)/g)) {
    const key = match[1];
    let value = match[2].trim();
    if (value.startsWith("'") || value.startsWith('"')) value = value.slice(1, -1);
    if (!value) {
      fields[key] = '';
      continue;
    }
    if (/^\d+$/.test(value)) {
      fields[key] = value;
      continue;
    }
    const resolved = jsVarValue(html, value);
    fields[key] = resolved || value;
  }
  return Object.keys(fields).length ? fields : null;
}

interface FetchResult {
  html: string;
  finalUrl: string;
  status: number;
  headers: HttpResponse['headers'];
}

export class LanzouClient {
  private cookie: string;
  private readonly jar = new CookieJar();
  /** 每个 host 只允许过一�� acw_sc__v2 挑战。 */
  private readonly challenged = new Set<string>();
  /** 仅测试用：把 PC 站点指向替身服务。 */
  private pcHost = PC_HOST;

  constructor(credential: string) {
    this.cookie = credential;
  }

  /** @internal 仅测试使用。 */
  __setHost(host: string): void {
    this.pcHost = host;
  }

  private get mydiskUrl(): string {
    return `${this.pcHost}${MYDISK_PATH}`;
  }

  private get mydiskFilesUrl(): string {
    return `${this.pcHost}${MYDISK_FILES_PATH}`;
  }

  get updatedCredential(): string {
    return this.cookie;
  }

  private hasLogin(): boolean {
    return /phpdisk_info=\S{16,}/i.test(this.cookie);
  }

  private ensureLogin(): void {
    if (!this.hasLogin()) {
      throw new PluginError('NO_ACCOUNT', '请先在设置页填写蓝奏云 Cookie（需含 ylogin 与 phpdisk_info）');
    }
    // 把账号 Cookie 灌进单主机 jar，后续请求统一从 jar 取。
    for (const part of this.cookie.split(';')) {
      const trimmed = part.trim();
      const eq = trimmed.indexOf('=');
      if (eq > 0) this.jar.set('pc.woozooo.com', trimmed.slice(0, eq), trimmed.slice(eq + 1));
    }
  }

  /** 手动跟随重定向，逐跳收集 Set-Cookie；遇到 acw_sc__v2 挑战先算 Cookie 再重放。 */
  private async fetchFollowing(
    startUrl: string,
    options: { method?: string; body?: string; referer?: string; max?: number } = {}
  ): Promise<FetchResult> {
    let current = startUrl;
    let method = options.method ?? 'GET';
    let body = options.body;
    const max = options.max ?? MAX_REDIRECTS;

    for (let hop = 0; hop < max; hop += 1) {
      const url = new URL(current);
      if (!isLanzouHost(current)) {
        throw new PluginError('PAN_ERROR', `蓝奏分享链接无效：跳转到了非蓝奏域名 ${url.hostname}`);
      }
      const cookie = this.jar.header(url.host);
      const response = await request(current, {
        method,
        headers: {
          'User-Agent': UA_CHROME,
          Referer: options.referer ?? current,
          Origin: url.origin,
          ...(cookie ? { Cookie: cookie } : {}),
          ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {})
        },
        body,
        maxRedirects: 0
      });
      this.jar.absorb(url.host, response.setCookies);

      const location = String(response.headers.location ?? '');
      if (response.status >= 300 && response.status < 400 && location) {
        current = absolutize(current, location);
        method = 'GET';
        body = undefined;
        continue;
      }

      const html = response.body.toString('utf8');
      // 命中挑战：算 Cookie 后重放同一个地址（每个 host 只做一次）。
      const arg1 = RE_ARG1.exec(html)?.[1];
      if (arg1 && !this.challenged.has(url.host)) {
        this.challenged.add(url.host);
        this.jar.set(url.host, 'acw_sc__v2', acwScV2(arg1));
        continue;
      }
      return { html, finalUrl: current, status: response.status, headers: response.headers };
    }
    throw new PluginError('PAN_ERROR', '蓝奏页面跳转次数过多');
  }

  private async unlock(shareUrl: string, password: string): Promise<FetchResult> {
    return this.fetchFollowing(shareUrl, {
      method: 'POST',
      body: buildQuery({ pwd: password }),
      referer: shareUrl,
      max: 4
    });
  }

  private parseTitle(html: string, fallback: string): string {
    const raw = RE_TITLE.exec(html)?.[1] ?? '';
    const title = raw.replace(/\s*-\s*蓝奏云\s*/g, '').replace(/蓝奏云/g, '').trim();
    if (!title || title.includes('密码')) return fallback;
    return title;
  }

  /** 校验登录态：mydisk 页面能抓到 uid/vei 即有效。 */
  async verify(): Promise<{ nickname: string }> {
    this.ensureLogin();
    const { uid } = await this.fetchUidVei();
    return { nickname: uid };
  }

  /** 分享解析：文件名与大小在分页接口里，子目录只在 HTML 上。 */
  async resolveShare(
    shareId: string,
    password: string,
    parentId = '0'
  ): Promise<{ title: string; items: DriveItem[] }> {
    // 子目录在蓝奏里是另一个分享页（/bXXXX 或 /dXXXX），要当成新页面重新抓。
    const folderKey = parentId && parentId !== '0' ? parentId.replace(/^d:/, '') : '';
    let shareUrl = folderKey
      ? `https://www.lanzoux.com/${folderKey}`
      : `https://www.lanzoux.com/${shareId}`;
    if (!/^https?:\/\//i.test(shareUrl)) shareUrl = `https://${shareUrl}`;

    let page = await this.fetchFollowing(shareUrl);
    if (isLockedPage(page.html)) {
      if (!password) {
        throw new PluginError('PAN_ERROR', '这个蓝奏分享需要提取码');
      }
      page = await this.unlock(shareUrl, password);
      if (isLockedPage(page.html)) {
        throw new PluginError('PAN_ERROR', '蓝奏提取码不正确');
      }
    }

    const finalUrl = new URL(page.finalUrl);
    const origin = finalUrl.origin;
    const shareKey = finalUrl.pathname.split('/').filter(Boolean).pop() ?? shareId;
    const title = this.parseTitle(page.html, shareId);
    const isFolder =
      page.html.includes('filemoreajax') ||
      page.html.includes('class="filemore"') ||
      page.html.includes('file_more') ||
      shareKey.startsWith('b');

    if (!isFolder) {
      const name = jsParam(page.html, 'filename') || title;
      const sizeText = jsParam(page.html, 'filesize');
      return {
        title,
        items: [
          {
            id: `f:${shareId}`,
            name,
            size: parseSize(sizeText),
            isDir: false,
            path: page.finalUrl,
            token: password,
            shareId,
            shareToken: password,
            parentId: '0'
          }
        ]
      };
    }

    const items: DriveItem[] = [];
    // 子目录只出现在 HTML 里，先收一遍。
    for (const match of page.html.matchAll(RE_SUBDIR)) {
      const key = match[1].replace(/^\//, '');
      const name = match[2].replace(/<[^>]+>/g, '').trim();
      if (key) {
        items.push({
          id: `d:${key}`,
          name: name || key,
          size: 0,
          isDir: true,
          path: `${origin}/${key}`,
          shareId,
          shareToken: password,
          parentId: '0'
        });
      }
    }

    const lx = jsParam(page.html, 'lx') || '2';
    const fid = jsParam(page.html, 'fid') || shareKey;
    const t = jsParam(page.html, 't');
    const k = jsParam(page.html, 'k');
    if (!t || !k) {
      throw new PluginError('PAN_ERROR', '蓝奏分享页缺少下载参数，可能是页面结构变化');
    }

    let withPwd = password;
    for (let pg = 1; pg <= 500; pg += 1) {
      const body = buildQuery({ lx, fid, t, k, pwd: withPwd, pg });
      const response = await request(`${origin}/filemoreajax.php`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': UA_CHROME,
          Referer: page.finalUrl,
          Origin: origin,
          'X-Requested-With': 'XMLHttpRequest',
          Cookie: this.jar.header(finalUrl.host)
        },
        body
      });
      this.jar.absorb(finalUrl.host, response.setCookies);
      const json = JSON.parse(response.body.toString('utf8') || '{}');
      const zt = Number(json?.zt ?? 0);
      if (zt === 1) {
        const added: DriveItem[] = [];
        for (const entry of json?.text ?? []) {
          const name = String(entry.name_all ?? entry.name ?? '');
          const fileId = String(entry.id ?? '');
          if (!fileId) continue;
          added.push({
            id: `f:${fileId}`,
            name,
            size: parseSize(String(entry.size ?? '')),
            isDir: false,
            path: `${origin}/${fileId}`,
            token: withPwd,
            shareId,
            shareToken: withPwd,
            parentId: '0',
            modifyTime: entry.time ? String(entry.time) : undefined
          });
        }
        if (added.length === 0) break;
        items.push(...added);
        continue;
      }
      // zt=3：会话已解锁时再带 pwd 会被拒，去掉重试一次。
      if (zt === 3 && withPwd) {
        withPwd = '';
        pg -= 1;
        continue;
      }
      if (zt === 4 && pg === 1) {
        await sleep(800);
        if (pg <= 2) {
          pg -= 1;
          continue;
        }
      }
      // zt=2 或已经翻过页：正常结束。
      if (zt === 2 || pg > 1) break;
      throw new PluginError('PAN_ERROR', `蓝奏目录读取失败：${json?.info ?? zt}`);
    }
    return { title, items };
  }

  /** 个人盘列目录：task=47 列文件夹、task=5 列文件。 */
  async listDir(parentId = '0', keyword = ''): Promise<DriveItem[]> {
    this.ensureLogin();
    const { uid, vei } = await this.fetchUidVei();
    const folderId = parentId && parentId !== '0' ? parentId.replace(/^d:/, '') : ROOT_FOLDER_ID;
    const items: DriveItem[] = [];

    const folders = await this.doupload(uid, vei, { task: 47, folder_id: folderId }, true);
    for (const entry of folders?.text ?? []) {
      const id = String(entry.folder_id ?? entry.id ?? '');
      const name = String(entry.name ?? '');
      if (!id) continue;
      if (keyword && !name.toLowerCase().includes(keyword.toLowerCase())) continue;
      items.push({ id: `d:${id}`, name, size: 0, isDir: true, parentId });
    }

    for (let pg = 1; pg <= 1000; pg += 1) {
      const page = await this.doupload(uid, vei, { task: 5, folder_id: folderId, pg }, true);
      const list: any[] = page?.text ?? [];
      if (!list.length) break;
      for (const entry of list) {
        const name = String(entry.name_all ?? entry.name ?? '');
        if (keyword && !name.toLowerCase().includes(keyword.toLowerCase())) continue;
        items.push({
          id: `f:${String(entry.id ?? '')}`,
          name,
          size: parseSize(String(entry.size ?? '')),
          isDir: false,
          parentId,
          modifyTime: entry.time ? String(entry.time) : undefined
        });
      }
      if (list.length < 20) break;
    }
    return items;
  }

  /** uid / vei 每次现抓，它们与会话绑定。 */
  private async fetchUidVei(): Promise<{ uid: string; vei: string }> {
    const response = await request(this.mydiskFilesUrl, {
      headers: {
        Cookie: this.jar.header('pc.woozooo.com') || this.cookie,
        'User-Agent': UA_CHROME,
        Referer: this.mydiskUrl,
        Origin: this.pcHost
      }
    });
    this.jar.absorb('pc.woozooo.com', response.setCookies);
    const html = response.body.toString('utf8');
    const uid = /uid['"]?\s*[=:]\s*['"]?(\d{1,20})/.exec(html)?.[1] ?? '';
    const vei = /vei['"]?\s*[=:]\s*['"]?([A-Za-z0-9_\-+/=]{1,256})/.exec(html)?.[1] ?? '';
    if (!uid || !vei) {
      throw new PluginError('NEED_LOGIN', '蓝奏登录态已失效，请重新填写 Cookie');
    }
    return { uid, vei };
  }

  private async doupload(
    uid: string,
    vei: string,
    form: Record<string, string | number>,
    allowEnd = false
  ): Promise<any> {
    const response = await request(`${this.pcHost}/doupload.php?${buildQuery({ uid, vei })}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Cookie: this.jar.header('pc.woozooo.com') || this.cookie,
        'User-Agent': UA_CHROME,
        Referer: this.mydiskUrl,
        Origin: this.pcHost,
        'X-Requested-With': 'XMLHttpRequest'
      },
      body: buildQuery(form)
    });
    this.jar.absorb('pc.woozooo.com', response.setCookies);
    const json = JSON.parse(response.body.toString('utf8') || '{}');
    const zt = Number(json?.zt ?? 0);
    if (zt === 1) return json;
    if (zt === 2 && allowEnd) return json;
    if (zt === 9) throw new PluginError('NEED_LOGIN', '蓝奏登录态已失效，请重新填写 Cookie');
    if (zt === 4) throw new PluginError('PAN_ERROR', '蓝奏请求过于频繁，请稍后重试');
    throw new PluginError('PAN_ERROR', `蓝奏接口失败：${String(json?.info ?? zt).replace(/<[^>]+>/g, '')}`);
  }

  /**
   * 取下载直链。
   *
   * 分享内文件走完整匿名链路；个人盘文件没有官方取链接口，
   * 蓝奏的做法是先建分享再走同一套链路。
   */
  async downloadUrl(item: DriveItem): Promise<DownloadTarget> {
    let shareUrl = item.path ?? '';
    let password = item.shareToken ?? item.token ?? '';

    if (!item.shareId) {
      // 个人盘：先建临时分享。
      const created = await this.createShareLink(item.id);
      shareUrl = created.url;
      password = created.password;
    }
    if (!shareUrl.startsWith('http')) {
      throw new PluginError('PAN_ERROR', '蓝奏文件缺少页面地址，请重新解析分享');
    }

    let page = await this.fetchFollowing(shareUrl);
    if (isLockedPage(page.html) && password) {
      page = await this.unlock(shareUrl, password);
    }

    // 文件夹分享要先进这个文件自己的页面。
    if (!RE_IFRAME.test(page.html)) {
      const fileKey = item.id.replace(/^f:/, '');
      if (page.html.includes('filemoreajax') && fileKey) {
        const origin = new URL(page.finalUrl).origin;
        page = await this.fetchFollowing(`${origin}/${fileKey}`);
      }
    }

    const iframeSrc = RE_IFRAME.exec(page.html)?.[1] ?? '';
    let referer = page.finalUrl;
    let sourceHtml = page.html;
    let host = new URL(page.finalUrl).hostname;
    if (iframeSrc) {
      const iframeUrl = absolutize(page.finalUrl, iframeSrc);
      const iframeHost = new URL(iframeUrl).hostname;
      if (iframeHost !== host) {
        throw new PluginError('PAN_ERROR', '蓝奏下载页面地址异常');
      }
      const iframe = await this.fetchFollowing(iframeUrl);
      sourceHtml = iframe.html;
      referer = iframe.finalUrl;
      host = iframeHost;
    }

    const fileId =
      /(?:ajaxm|ajaxfile)\.php\?file=(\d+)/.exec(sourceHtml)?.[1] ??
      /<input name="file" value="(\d+)"/.exec(sourceHtml)?.[1] ??
      /\b(?:f_id|fid)\s*=\s*['"]?(\d+)['"]?/i.exec(sourceHtml)?.[1] ??
      /file=(\d+)/.exec(sourceHtml)?.[1];
    if (!fileId) throw new PluginError('PAN_ERROR', '蓝奏文件页缺少文件标识');

    const origin = new URL(page.finalUrl).origin;
    const domain1 = jsVarValue(sourceHtml, 'domain1');
    const domain2 = jsVarValue(sourceHtml, 'domain2');
    const ajaxUrl =
      (domain1.includes('/ajax') ? domain1 : '') ||
      (domain2.includes('/ajax') ? domain2 : '') ||
      /https?:\/\/[^'"\s]+\/(?:ajaxm|ajaxfiles?)\.php\?file=\d+/.exec(sourceHtml)?.[0] ||
      `${origin}${/(\/ajax(?:m|files?)\.php(?:\?file=\d+\b)?)/i.exec(sourceHtml)?.[1] ?? `/ajaxm.php?file=${fileId}`}`;

    const cleaned = stripNotes(sourceHtml);
    const form = parseFormObject(cleaned) ?? parseFormObject(sourceHtml);
    const withPwd = Boolean(password) && !iframeSrc;

    let body: string;
    if (form) {
      const fields = { ...form };
      if (withPwd) {
        // 页面里的 p/kd 是空占位，必须覆盖成真实值。
        fields.p = password;
        fields.kd = '1';
      }
      body = buildQuery(fields);
    } else {
      const sign = jsParam(sourceHtml, 'wp_sign') || jsParam(sourceHtml, 'sign') || jsParam(sourceHtml, 'ajaxdata');
      const signs = jsParam(sourceHtml, 'signs') || jsParam(sourceHtml, 'ajaxdata') || jsParam(sourceHtml, 'websignkey');
      body = buildQuery({
        action: 'downprocess',
        sign,
        signs,
        websignkey: jsParam(sourceHtml, 'ajaxdata') || jsParam(sourceHtml, 'websignkey'),
        websign: jsParam(sourceHtml, 'websign'),
        kd: jsParam(sourceHtml, 'kdns') || '1',
        ves: '1'
      });
    }

    const ajax = await this.postAjax(ajaxUrl, body, referer, origin);
    const dom = String(ajax?.dom ?? '');
    const relative = String(ajax?.url ?? '').replace(/^\//, '');
    if (Number(ajax?.zt ?? 0) !== 1 || !dom || !relative || relative.includes('://')) {
      throw new PluginError('PAN_ERROR', `蓝奏取链失败：${String(ajax?.inf ?? '未知原因').replace(/<[^>]+>/g, '')}`);
    }
    const jump = `${new URL(dom).origin}/file/${relative}`;

    const finalUrl = await this.probe(jump, origin, host);
    return {
      url: finalUrl,
      headers: { 'User-Agent': UA_CHROME, Referer: `${origin}/` }
    };
  }

  /** 404/405/407 时换一个 ajax 接口重试一次。 */
  private async postAjax(ajaxUrl: string, body: string, referer: string, origin: string): Promise<any> {
    const send = async (target: string): Promise<{ status: number; json: any }> => {
      const host = new URL(target.startsWith('http') ? target : `${origin}${target}`).hostname;
      const response = await request(target.startsWith('http') ? target : `${origin}${target}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': UA_CHROME,
          Referer: referer,
          Origin: origin,
          'X-Requested-With': 'XMLHttpRequest',
          Cookie: this.jar.header(host)
        },
        body
      });
      this.jar.absorb(host, response.setCookies);
      const text = response.body.toString('utf8');
      let json: any = {};
      try {
        json = JSON.parse(text);
      } catch {
        json = {};
      }
      return { status: response.status, json };
    };

    const absolute = ajaxUrl.startsWith('http') ? ajaxUrl : `${origin}${ajaxUrl}`;
    const first = await send(absolute);
    if ([404, 405, 407].includes(first.status)) {
      const fallback = /ajaxfiles?\.php/i.test(absolute)
        ? absolute.replace(/ajaxfiles?\.php/i, 'ajaxm.php')
        : absolute.replace(/ajaxm\.php/i, 'ajaxfile.php');
      if (fallback !== absolute) return (await send(fallback)).json;
    }
    return first.json;
  }

  /** HEAD 逐跳探测，直到拿到非 HTML 的最终地址；遇到验证页按规则处理。 */
  private async probe(startUrl: string, shareOrigin: string, startHost: string): Promise<string> {
    let current = startUrl;
    const seen = new Set<string>();
    for (let hop = 0; hop < MAX_REDIRECTS; hop += 1) {
      const url = new URL(current);
      const cookie = this.jar.header(url.hostname, 'down_ip=1');
      const key = `${current}|${cookie}`;
      if (seen.has(key)) throw new PluginError('PAN_ERROR', '蓝奏下载地址出现循环跳转');
      seen.add(key);

      const response = await request(current, {
        method: 'HEAD',
        headers: {
          'User-Agent': UA_CHROME,
          Referer: `${shareOrigin}/`,
          Cookie: cookie
        },
        maxRedirects: 0
      });
      this.jar.absorb(url.hostname, response.setCookies);
      const location = String(response.headers.location ?? '');
      if (response.status >= 300 && response.status < 400 && location) {
        current = absolutize(current, location);
        continue;
      }
      const contentType = String(response.headers['content-type'] ?? '');
      if (response.status === 403 || response.status === 404 || response.status === 410) {
        throw new PluginError('PAN_ERROR', '蓝奏直链已失效');
      }
      if (response.status === 429) {
        throw new PluginError('PAN_ERROR', '蓝奏请求过于频繁，请稍后重试');
      }
      if (contentType.includes('text/html') && (response.status === 200 || response.status === 206)) {
        // 验证页：读 body 判断是挑战还是「验证并下载」。
        const page = await this.fetchFollowing(current, { max: 3 });
        const arg1 = RE_ARG1.exec(page.html)?.[1];
        if (arg1 && !this.challenged.has(url.hostname)) {
          this.challenged.add(url.hostname);
          this.jar.set(url.hostname, 'acw_sc__v2', acwScV2(arg1));
          continue;
        }
        if (page.html.includes('验证并下载')) {
          const next = await this.submitVerify(page.html, page.finalUrl, shareOrigin);
          if (next) {
            current = next;
            continue;
          }
        }
        throw new PluginError('PAN_ERROR', '蓝奏下载页需要人工验证，请稍后重试');
      }
      void startHost;
      return current;
    }
    throw new PluginError('PAN_ERROR', '蓝奏下载地址跳转次数过多');
  }

  /** 「验证并下载」页：等 2 秒再提交，按钮出现后才有效。 */
  private async submitVerify(html: string, pageUrl: string, shareOrigin: string): Promise<string> {
    const file = /['"]?file['"]?\s*:\s*['"]([^'"]+)['"]/.exec(html)?.[1] ?? '';
    const sign =
      /['"]?sign['"]?\s*:\s*['"]([^'"]+)['"]/.exec(html)?.[1] ??
      /<input name="sign" value="([^"]+)"/.exec(html)?.[1] ??
      jsVarValue(html, 'sign');
    if (!file || !sign) return '';
    await sleep(2000);
    const url = new URL(pageUrl);
    const response = await request(`${url.origin}/ajax.php`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': UA_CHROME,
        Referer: pageUrl,
        Origin: url.origin,
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: this.jar.header(url.hostname)
      },
      body: buildQuery({ file, el: '2', sign })
    });
    this.jar.absorb(url.hostname, response.setCookies);
    const json = JSON.parse(response.body.toString('utf8') || '{}');
    const next = String(json?.url ?? '');
    if (Number(json?.zt ?? 0) === 1 && next && !next.startsWith('?')) {
      return absolutize(`${shareOrigin}/`, next);
    }
    return '';
  }

  /** 个人盘取链的前置：task=22 建一个带密码的分享。 */
  private async createShareLink(itemId: string): Promise<{ url: string; password: string }> {
    const result = await this.createShare(
      [{ id: itemId, name: '', size: 0, isDir: false }],
      {}
    );
    return { url: result.url, password: result.passcode };
  }

  // ---------- 写操作 ----------

  /** @internal 仅测试使用。 */
  __shareFromInfo(info: any, pathKey: string): { url: string; passcode: string } {
    return this.shareFromInfo(info, pathKey);
  }

  /** 从分享接口的 info 对象解出链接与提取码。onof 为 "0" 时提取码不可信。 */
  private shareFromInfo(info: any, pathKey: string): { url: string; passcode: string } {
    const path = String(info?.[pathKey] ?? '');
    if (!path) throw new PluginError('PAN_ERROR', '蓝奏未返回分享链接');
    const onof = String(info?.onof ?? '').trim();
    const pwdEnabled = !('onof' in (info ?? {})) || (onof !== '0' && onof.toLowerCase() !== 'false');
    const passcode = pwdEnabled ? String(info?.pwd ?? '') : '';
    const host = String(info?.is_newd ?? '');
    if (path.includes('://')) return { url: path, passcode };
    const base = host.includes('://') ? host : `https://${host || 'pan.lanzoui.com'}`;
    const url = path.startsWith('/')
      ? `${base.replace(/\/+$/, '')}${path}`
      : `${base.replace(/\/+$/, '')}/${path}`;
    return { url, passcode };
  }

  /** 新建文件夹：task=2，新目录 id 在 text 字段且是纯数字。 */
  async mkdir(parentId: string, name: string): Promise<string> {
    this.ensureLogin();
    const { uid, vei } = await this.fetchUidVei();
    const json = await this.doupload(uid, vei, {
      task: 2,
      parent_id: parentId || '-1',
      folder_name: name,
      folder_description: ''
    });
    const id = String(json?.text ?? '').trim();
    if (!/^\d+$/.test(id)) {
      throw new PluginError('PAN_ERROR', '蓝奏未返回新文件夹信息');
    }
    return id;
  }

  /** 重命名：文件 task=46，文件夹 task=4。 */
  async rename(itemId: string, newName: string, isDir = false): Promise<void> {
    this.ensureLogin();
    const { uid, vei } = await this.fetchUidVei();
    if (isDir) {
      await this.doupload(uid, vei, {
        task: 4,
        folder_id: itemId,
        folder_name: newName,
        folder_description: ''
      });
      return;
    }
    await this.doupload(uid, vei, { task: 46, file_id: itemId, file_name: newName, type: 2 });
  }

  /** 移动：只有文件版本（task=20），文件夹平台不支持。 */
  async move(itemIds: string[], destParentId: string): Promise<void> {
    this.ensureLogin();
    const { uid, vei } = await this.fetchUidVei();
    for (const itemId of itemIds) {
      await this.doupload(uid, vei, { task: 20, folder_id: destParentId || '-1', file_id: itemId });
    }
  }

  /** 删除：文件 task=6，文件夹 task=3，都只能逐个删。 */
  async remove(items: DriveItem[]): Promise<void> {
    this.ensureLogin();
    const { uid, vei } = await this.fetchUidVei();
    for (const item of items) {
      if (item.isDir) {
        await this.doupload(uid, vei, { task: 3, folder_id: item.id });
      } else {
        await this.doupload(uid, vei, { task: 6, file_id: item.id });
      }
    }
  }

  /**
   * 创建分享：文件 task=22，文件夹 task=18（字段名仍叫 file_id）。
   * 蓝奏的提取码与有效期全由服务端决定，传入的参数不生效。
   */
  async createShare(items: DriveItem[], _options: ShareOptions = {}): Promise<ShareResult> {
    this.ensureLogin();
    if (items.length === 0) throw new PluginError('PARAM_INVALID', '没有要分享的条目');
    const { uid, vei } = await this.fetchUidVei();
    const item = items[0];
    const isFolder = item.isDir || items.length > 1;
    const json = await this.doupload(uid, vei, {
      task: isFolder ? 18 : 22,
      file_id: item.id.replace(/^f:/, '')
    });
    const info = json?.info;
    if (!info) throw new PluginError('PAN_ERROR', '蓝奏未返回分享信息');
    const parsed = this.shareFromInfo(info, isFolder ? 'new_url' : 'f_id');
    return { shareId: parsed.url, url: parsed.url, passcode: parsed.passcode };
  }

  async upload(
    parentId: string,
    name: string,
    size: number,
    source: { path: string; local: boolean },
    onProgress?: (sent: number) => void
  ): Promise<{ fileId?: string; instant: boolean }> {
    this.ensureLogin();
    if (size <= 0) throw new PluginError('EMPTY_FILE', '蓝奏云不支持上传空文件');
    const { uid, vei } = await this.fetchUidVei();
    const folderId = parentId && parentId !== '0' ? parentId.replace(/^d:/, '') : ROOT_FOLDER_ID;

    const { postFormFile } = await import('./exec');
    const response = await postFormFile(
      source,
      `${this.pcHost}/html5up.php?${buildQuery({ uid, vei })}`,
      [
        ['task', '1'],
        ['vie', '2'],
        ['ve', '2'],
        ['id', 'WU_FILE_0'],
        ['name', name],
        ['folder_id_bb_n', folderId]
      ],
      name,
      size,
      undefined,
      // 蓝奏的上传字段名是 upload_file，不是 file。
      'upload_file'
    );
    onProgress?.(size);
    if (response.status === 401 || response.status === 403) {
      throw new PluginError('NEED_LOGIN', '蓝奏登录态已失效，请重新填写 Cookie');
    }
    if (response.body.trimStart().startsWith('<')) {
      throw new PluginError('UPLOAD_FAILED', '蓝奏要求先在官网通过验证，请稍后重试');
    }
    let json: any = {};
    try {
      json = JSON.parse(response.body || '{}');
    } catch {
      json = {};
    }
    const zt = Number(json?.zt ?? 0);
    if (zt !== 1) {
      const info = String(json?.info ?? '').replace(/<[^>]+>/g, '');
      throw new PluginError('UPLOAD_FAILED', `蓝奏上传失败：${info || zt}`);
    }
    const newId = String(json?.text?.[0]?.id ?? '');
    return { fileId: newId ? `f:${newId}` : undefined, instant: false };
  }
}
