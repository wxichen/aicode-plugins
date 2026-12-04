/**
 * 115 网盘客户端。
 *
 * 两条通道要分清：
 * - `webapi.115.com`：列目录、分享列表，普通 Cookie + 表单。
 * - `proapi.115.com/app/*`：取直链，请求体走 `crypto115` 的私有封装，且响应要回带 CDN Cookie。
 */

import { request, parseJson, mergeCookies } from './http';
import { UA_CHROME } from './user-agents';
import { buildQuery, sleep } from '../core/format';
import { encode115, decode115 } from './crypto115';
import { postFormFile } from './exec';
import { PluginError } from '../core/errors';
import type { DriveItem, DownloadTarget, ShareOptions, ShareResult } from './types';

const WEB_API = 'https://webapi.115.com';
const PRO_API = 'https://proapi.115.com';
const SHARE_REFERER = 'https://115cdn.com';
const APP_VERSION_URL = 'https://appversion.115.com/1/web/1.0/api/chrome';
const DEFAULT_CLIENT_VERSION = '36.0.1';

const ERRNO_HINT: Record<string, string> = {
  '990001': '登录已过期，请重新登录',
  '4100012': '需要访问码',
  '4100008': '访问码错误',
  '4100026': '分享不存在或已失效',
  '50028': '文件超出网页端大小限制，请检查登录态',
  '50029': '客户端版本过低，稍后重试即可'
};

function hint(errno: string): string {
  return ERRNO_HINT[errno] ?? '未知错误';
}

/** 115 的列表项：目录用 cid，文件用 fid，文件才有 pickcode。 */
function toItem(entry: any, platformParent: string): DriveItem {
  const fid = String(entry.fid ?? '');
  const isDir = fid === '' || fid === '0';
  return {
    id: isDir ? String(entry.cid ?? '') : fid,
    name: String(entry.n ?? ''),
    size: Number(entry.s ?? 0),
    isDir,
    token: String(entry.pc ?? ''),
    parentId: platformParent,
    modifyTime: entry.t ? String(entry.t) : undefined
  };
}

/** 从 Set-Cookie 里挑出绑定对象路径的 CDN Cookie（不能带账号 Cookie）。 */
function cdnCookie(setCookies: string[]): string {
  let fallback = '';
  for (const raw of setCookies) {
    const pair = raw.split(';')[0].trim();
    if (!pair.includes('=')) continue;
    const name = pair.slice(0, pair.indexOf('=')).toLowerCase();
    if (name === 'expires' || name === 'path' || name === 'domain') continue;
    if (!fallback) fallback = pair;
    const pathMatch = /;\s*path=([^;]+)/i.exec(raw);
    const path = pathMatch?.[1]?.trim() ?? '';
    // 直链 CDN 只认 path 绑定的那条，其余（如 WAF 的 acw_tc）不是它。
    if (path && path !== '/') return pair;
  }
  return fallback;
}

export class Pan115Client {
  private cookie: string;
  private clientVersion = '';
  /** 仅测试用。 */
  private webBase = WEB_API;
  private proBase = PRO_API;

  constructor(credential: string) {
    this.cookie = credential;
  }

  get updatedCredential(): string {
    return this.cookie;
  }

  /** @internal 仅测试使用。 */
  __setHost(web: string, pro: string): void {
    this.webBase = web;
    this.proBase = pro;
  }

  private get uid(): string {
    const match = /(?:^|;\s*)UID=([^;]+)/i.exec(this.cookie);
    return match ? match[1].trim() : '';
  }

  private ensureLogin(): void {
    if (!this.uid) {
      throw new PluginError('NO_ACCOUNT', '请先在设置页填写 115 的 Cookie（需含 UID/CID/SEID/KID）');
    }
  }

  /** 取直链必需：UA 里的客户端版本过低会被 50029 拒掉，所以动态拉一次。 */
  private async ensureClientVersion(): Promise<string> {
    if (this.clientVersion) return this.clientVersion;
    try {
      const response = await request(APP_VERSION_URL, {
        headers: { Referer: 'https://115.com/' }
      });
      const json = parseJson(response, '115 版本');
      const code = String(json?.data?.win?.version_code ?? '');
      this.clientVersion = code || DEFAULT_CLIENT_VERSION;
    } catch {
      this.clientVersion = DEFAULT_CLIENT_VERSION;
    }
    return this.clientVersion;
  }

  private async clientUA(): Promise<string> {
    return `Mozilla/5.0 115Browser/${await this.ensureClientVersion()}`;
  }

  private async getJson(url: string, referer = 'https://115.com/'): Promise<any> {
    const response = await request(url, {
      headers: {
        'User-Agent': UA_CHROME,
        Referer: referer,
        'X-Requested-With': 'XMLHttpRequest',
        Accept: 'application/json, text/plain, */*',
        ...(this.cookie ? { Cookie: this.cookie } : {})
      }
    });
    const json = parseJson(response, '115');
    this.absorb(response.setCookies);
    return json;
  }

  private async postForm(url: string, form: Record<string, string>, referer: string): Promise<any> {
    const response = await request(url, {
      method: 'POST',
      headers: {
        'User-Agent': UA_CHROME,
        Referer: referer,
        'X-Requested-With': 'XMLHttpRequest',
        Accept: 'application/json, text/plain, */*',
        'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
        ...(this.cookie ? { Cookie: this.cookie } : {})
      },
      body: buildQuery(form)
    });
    const json = parseJson(response, '115');
    this.absorb(response.setCookies);
    return json;
  }

  private absorb(setCookies: string[]): void {
    if (!setCookies.length || !this.cookie) return;
    // 只保留与登录相关的键，避免把 CDN 临时 Cookie 混进账号串。
    const merged = mergeCookies(this.cookie, setCookies);
    const keep = new Set(['uid', 'cid', 'seid', 'kid', 'phpsessid', 'gst', 'usersessionid']);
    const parts = merged
      .split(';')
      .map((part) => part.trim())
      .filter((part) => {
        const eq = part.indexOf('=');
        return eq > 0 && keep.has(part.slice(0, eq).toLowerCase());
      });
    if (parts.length) this.cookie = parts.join('; ');
  }

  private checkState(json: any, action: string): void {
    if (json?.state === true) return;
    const errno = String(json?.errno ?? json?.error ?? '');
    throw new PluginError('PAN_ERROR', `115 ${action}失败${errno ? `（${errno} ${hint(errno)}）` : ''}`);
  }

  // ---------- 写操作 ----------

  /** 新建文件夹：pid=父目录，cname=名字；返回新目录 cid。 */
  async mkdir(parentId: string, name: string): Promise<string> {
    this.ensureLogin();
    const json = await this.postForm(
      `${this.webBase}/files/add`,
      { pid: parentId || '0', cname: name },
      'https://115.com/'
    );
    this.checkState(json, '创建文件夹');
    const cid = String(json?.cid ?? json?.data?.cid ?? '');
    if (!cid) throw new PluginError('PAN_ERROR', '115 未返回新建目录的 id');
    return cid;
  }

  /** 重命名：方括号里嵌真实 id 的重复字段也要发，平台按它匹配。 */
  async rename(itemId: string, newName: string): Promise<void> {
    this.ensureLogin();
    const json = await this.postForm(
      `${this.webBase}/files/batch_rename`,
      { fid: itemId, file_name: newName, [`files_new_name[${itemId}]`]: newName },
      'https://115.com/'
    );
    this.checkState(json, '重命名');
  }

  /** 移动：fid 用下标形式传；返回 move_proid 时要等进度到 100。 */
  async move(itemIds: string[], destParentId: string): Promise<void> {
    this.ensureLogin();
    const form: Record<string, string> = { pid: destParentId || '0' };
    itemIds.forEach((id, index) => {
      form[`fid[${index}]`] = id;
    });
    const json = await this.postForm(`${this.webBase}/files/move`, form, 'https://115.com/');
    this.checkState(json, '移动');

    const proid = String(json?.move_proid ?? json?.data?.move_proid ?? '');
    // 没有 move_proid 说明已同步完成，不是失败。
    if (!proid) return;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await sleep(400);
      const progress = await this.getJson(
        `${this.webBase}/files/move_progress?move_proid=${encodeURIComponent(proid)}`
      );
      if (progress?.state !== true || !progress?.data) return;
      const percent = Number(progress.data.percent ?? 0);
      const count = Number(progress.data.count ?? 0);
      if (percent >= 100 || count <= 0) return;
    }
  }

  /** 删除：进回收站。800007 是「需二次确认」，原样重发一次即可。 */
  async remove(items: DriveItem[]): Promise<void> {
    this.ensureLogin();
    const form: Record<string, string> = { pid: items[0]?.parentId || '0', ignore_warn: '1' };
    items.forEach((item, index) => {
      form[`fid[${index}]`] = item.id;
    });
    const url = `${this.webBase}/rb/delete`;
    const json = await this.postForm(url, form, 'https://115.com/');
    if (String(json?.errno ?? '') === '800007') {
      const retry = await this.postForm(url, form, 'https://115.com/');
      this.checkState(retry, '删除');
      return;
    }
    this.checkState(json, '删除');
  }

  /**
   * 创建分享：先建分享拿 share_code，再单独设有效期。
   * 有效期档位只有 -1/1/3/5/7/15，没有 30 天，所以要向最近的档位取整。
   */
  async createShare(items: DriveItem[], options: ShareOptions = {}): Promise<ShareResult> {
    this.ensureLogin();
    const userId = this.uid.split('_')[0] ?? '';
    const fileIds = items.map((item) => item.id).join(',');

    // 建分享前先声明已阅协议；失败不阻断，平台对此宽容。
    await this.postForm(
      `${this.webBase}/user/allow_protocol`,
      { action: 'pubshare' },
      'https://115.com/'
    ).catch(() => null);

    const json = await this.postForm(
      `${this.webBase}/share/send`,
      { user_id: userId, file_ids: fileIds, ignore_warn: '1' },
      'https://115.com/'
    );
    this.checkState(json, '创建分享');
    const data = json?.data ?? json;
    const shareCode = String(data?.share_code ?? '');
    if (!shareCode) throw new PluginError('PAN_ERROR', '115 未返回分享编号');

    const days = options.expireDays ?? 0;
    const slot = days > 0 ? [1, 3, 5, 7, 15].find((value) => value >= days) ?? 15 : -1;
    await this.postForm(
      `${this.webBase}/share/updateshare`,
      { share_code: shareCode, share_duration: String(slot) },
      'https://115.com/'
    ).catch(() => null);

    return {
      shareId: shareCode,
      url: String(data?.share_url ?? `https://115.com/s/${shareCode}`),
      passcode: String(data?.receive_code ?? data?.sys_receive_code ?? '')
    };
  }

  /** 转存别人分享。不返回新文件 id，只能重新列目录确认。 */
  async transfer(
    shareId: string,
    password: string,
    items: DriveItem[],
    targetParentId: string
  ): Promise<void> {
    this.ensureLogin();
    if (items.length === 0) throw new PluginError('PARAM_INVALID', '没有要转存的条目');
    const json = await this.postForm(
      `${this.webBase}/share/receive`,
      {
        share_code: shareId,
        receive_code: password || '',
        file_id: items[0].id,
        cid: targetParentId || '0'
      },
      'https://115.com/'
    );
    this.checkState(json, '转存');
  }

  /** 校验登录态并取昵称：GET my.115.com/?ct=ajax&ac=nav。 */
  async verify(): Promise<{ nickname: string }> {
    this.ensureLogin();
    const response = await request('https://my.115.com/?ct=ajax&ac=nav', {
      headers: {
        Cookie: this.cookie,
        Referer: 'https://115.com/',
        'User-Agent': UA_CHROME
      }
    });
    const json = parseJson(response, '115');
    if (json?.state !== true || !json?.data?.user_id) {
      throw new PluginError('NEED_LOGIN', '115 登录态无效，请重新获取 Cookie');
    }
    return { nickname: String(json?.data?.user_name ?? '') };
  }

  /** 分享解析：公开分享匿名可解，带提取码时随查询串传。 */
  async resolveShare(
    shareId: string,
    password: string,
    parentId = '0'
  ): Promise<{ title: string; items: DriveItem[] }> {
    const query = buildQuery({
      share_code: shareId,
      receive_code: password,
      offset: 0,
      limit: 100,
      asc: 0,
      cid: parentId || 0,
      format: 'json'
    });
    const referer = password
      ? `${SHARE_REFERER}/s/${shareId}?password=${encodeURIComponent(password)}&`
      : `${SHARE_REFERER}/s/${shareId}`;
    const json = await this.getJson(`${this.webBase}/share/snap?${query}`, referer);
    this.checkState(json, '分享解析');
    const items: DriveItem[] = (json?.data?.list ?? []).map((entry: any) => ({
      ...toItem(entry, '0'),
      shareId,
      shareToken: password,
      userId: String(json?.data?.userinfo?.user_id ?? '')
    }));
    return { title: String(json?.data?.shareinfo?.share_title ?? ''), items };
  }

  /** 个人盘列目录：offset 是索引分页，不是页码。 */
  async listDir(parentId = '0', keyword = ''): Promise<DriveItem[]> {
    this.ensureLogin();
    const cid = parentId || '0';
    const items: DriveItem[] = [];
    for (let page = 0; page < 20; page += 1) {
      const query = buildQuery({
        aid: 1,
        cid,
        o: 'user_ptime',
        asc: 0,
        offset: page * 100,
        show_dir: 1,
        limit: 100,
        snap: 0,
        natsort: 1,
        record_open_time: 1,
        count_folders: 1,
        format: 'json'
      });
      const json = await this.getJson(`${this.webBase}/files?${query}`);
      this.checkState(json, '列目录');
      const list = json?.data ?? [];
      for (const entry of list) {
        if (keyword && !String(entry.n).toLowerCase().includes(keyword.toLowerCase())) continue;
        items.push(toItem(entry, cid));
      }
      const total = Number(json?.count ?? 0);
      if (list.length < 100 || (total > 0 && (page + 1) * 100 >= total)) break;
    }
    return items;
  }

  /** 取下载直链：走电脑端加密通道，并回带 CDN Cookie。 */
  async downloadUrl(item: DriveItem): Promise<DownloadTarget> {
    this.ensureLogin();
    const ua = await this.clientUA();
    const timestamp = Math.floor(Date.now() / 1000);

    if (item.shareId && item.shareToken !== undefined) {
      // 分享内文件：免转存直出，支持大文件。
      return this.shareDownload(item, ua, timestamp);
    }

    const pickCode = item.token ?? '';
    if (!pickCode) {
      throw new PluginError('PAN_ERROR', '115 文件缺少 pickcode，请重新列一次目录');
    }
    const { data, key } = encode115(JSON.stringify({ pickcode: pickCode }));
    const response = await request(`${this.proBase}/app/chrome/downurl?t=${timestamp}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': ua,
        Referer: 'https://115.com/',
        Cookie: this.cookie
      },
      body: `data=${encodeURIComponent(data)}`
    });
    const json = parseJson(response, '115 取链');
    this.checkState(json, '取下载链接');
    const encrypted = String(json?.data ?? '');
    if (!encrypted) throw new PluginError('PAN_ERROR', '115 未返回下载链接');
    const decoded = JSON.parse(decode115(encrypted, key)) as Record<string, any>;
    const info = Object.values(decoded).find((entry) => entry && entry.url?.url);
    const url = String(info?.url?.url ?? '');
    if (!url) throw new PluginError('PAN_ERROR', '115 未返回可用直链');

    const guest = cdnCookie(response.setCookies);
    return {
      url,
      headers: {
        // 只带 CDN Cookie，绝不能把账号 Cookie 拼进去。
        ...(guest ? { Cookie: guest } : {}),
        'User-Agent': ua,
        Referer: 'https://115.com/'
      },
      refreshedCredential: this.cookie || undefined
    };
  }

  private async shareDownload(item: DriveItem, ua: string, timestamp: number): Promise<DownloadTarget> {
    const { data, key } = encode115(
      JSON.stringify({
        share_code: item.shareId,
        receive_code: item.shareToken ?? '',
        file_id: item.id
      })
    );
    const response = await request(`${this.proBase}/app/share/downurl?t=${timestamp}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': ua,
        Referer: `${SHARE_REFERER}/s/${item.shareId}`,
        ...(this.cookie ? { Cookie: this.cookie } : {})
      },
      body: `data=${encodeURIComponent(data)}`
    });
    const json = parseJson(response, '115 分享取链');
    this.checkState(json, '分享取下载链接');
    const decoded = JSON.parse(decode115(String(json.data ?? ''), key)) as Record<string, any>;
    const url = String(decoded?.url?.url ?? decoded?.file_url_302 ?? decoded?.file_url ?? '');
    if (!url) throw new PluginError('PAN_ERROR', '115 分享未返回可用直链');
    const guest = cdnCookie(response.setCookies);
    return {
      url,
      headers: {
        ...(guest ? { Cookie: guest } : {}),
        'User-Agent': ua,
        Referer: 'https://115.com/'
      }
    };
  }

  /**
   * 上传：向 `sampleinitupload.php` 要 OSS PostObject 策略，再一次表单直传。
   *
   * 115 网页端没有分片，整个文件一次发完（单文件上限 5 GB），
   * 所以字节由执行环境读文件直接 POST，不经过插件中转。
   */
  async upload(
    parentId: string,
    name: string,
    size: number,
    source: { path: string; local: boolean },
    onProgress?: (sent: number) => void,
    signal?: AbortSignal
  ): Promise<{ fileId?: string; instant: boolean }> {
    this.ensureLogin();
    if (size <= 0) throw new PluginError('EMPTY_FILE', '115 不支持上传空文件');

    const policy = await this.postForm(
      'https://uplb.115.com/3.0/sampleinitupload.php',
      {
        filename: name,
        filesize: String(size),
        target: `U_1_${parentId || '0'}`,
        path: ''
      },
      'https://115.com/'
    );
    const host = String(policy?.host ?? '');
    const object = String(policy?.object ?? '');
    const signature = String(policy?.signature ?? '');
    const accessId = String(policy?.accessid ?? '');
    const callback = String(policy?.callback ?? '');
    if (!host || !object || !signature || !accessId) {
      throw new PluginError('UPLOAD_FAILED', '115 未返回上传策略，请稍后重试');
    }
    let target: URL;
    try {
      target = new URL(host);
    } catch {
      throw new PluginError('UPLOAD_FAILED', '115 上传地址格式异常');
    }
    if (!target.hostname.endsWith('.aliyuncs.com')) {
      throw new PluginError('UPLOAD_FAILED', '115 上传地址异常');
    }

    // OSS PostObject 的字段顺序与 file 在最后是规范要求（file 由 postFormFile 追加）。
    const fields: Array<[string, string]> = [
      ['name', name],
      ['key', object],
      ['policy', String(policy.policy ?? '')],
      ['OSSAccessKeyId', accessId],
      ['success_action_status', '200'],
      ['callback', callback],
      ['signature', signature]
    ];
    const response = await postFormFile(source, target.toString(), fields, name, size, signal);
    if (response.status >= 300) {
      throw new PluginError('UPLOAD_FAILED', `115 上传失败（HTTP ${response.status}）`);
    }
    onProgress?.(size);
    let body: any = {};
    try {
      body = JSON.parse(response.body || '{}');
    } catch {
      body = {};
    }
    const newId = String(body?.data?.file_id ?? body?.file_id ?? '') || undefined;
    return { fileId: newId, instant: false };
  }
}
