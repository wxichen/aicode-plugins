/**
 * 百度网盘客户端。
 *
 * 百度的取链分三级：SAPI 签名参数 + locatedownload → 普通 locatedownload →
 * filemetas?dlink=1。分享文件还要先静默转存到临时目录，路径才可用于取链。
 */

import { createHash } from 'node:crypto';
import { request, parseJson, replaceCookie, readCookie } from './http';
import { UA_BAIDU_APP, UA_BAIDU_SAPI, UA_CHROME } from './user-agents';
import { buildQuery, sortedForm, sleep } from '../core/format';
import { baiduDigests } from '../core/files';
import { sendRange } from './exec';
import { PluginError } from '../core/errors';
import type { DriveItem, DownloadTarget, ShareOptions, ShareResult } from './types';

const APP_ID = '250528';
const APP_VERSION = '13.15.4';
const SAPI_KEY = '0c2d71b9d3aee3947c59a7480df05e85';
const TEMP_DIR = '/YunGet_Temp';
const BLOCK_SIZE = 4 * 1024 * 1024;

const ERRNO_HINT: Record<string, string> = {
  '-6': '登录已失效',
  '-12': '提取码错误',
  '12': '批量转存受限或目标位置已存在同名文件',
  '8888': '接口触发校验限制',
  '9013': '账号风控，建议稍后重试',
  '31023': '参数校验失败',
  '31066': '文件不存在或分享已失效'
};

function errnoHint(code: number): string {
  return ERRNO_HINT[String(code)] ?? '未知错误';
}

function md5Hex(input: string | Buffer): string {
  return createHash('md5').update(input).digest('hex');
}

function sha1Hex(input: string): string {
  return createHash('sha1').update(input).digest('hex');
}

/** RC4 解密：report/user 返回的 uinfo 用它还原出签名密钥。 */
function rc4(key: string, data: Buffer): Buffer {
  const state = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) state[i] = i;
  const keyBytes = Buffer.from(key, 'utf8');
  let j = 0;
  for (let i = 0; i < 256; i += 1) {
    j = (j + state[i] + keyBytes[i % keyBytes.length]) & 0xff;
    const tmp = state[i];
    state[i] = state[j];
    state[j] = tmp;
  }
  const out = Buffer.alloc(data.length);
  let i = 0;
  j = 0;
  for (let n = 0; n < data.length; n += 1) {
    i = (i + 1) & 0xff;
    j = (j + state[i]) & 0xff;
    const tmp = state[i];
    state[i] = state[j];
    state[j] = tmp;
    out[n] = data[n] ^ state[(state[i] + state[j]) & 0xff];
  }
  return out;
}

function isAllowedDownloadUrl(value: string): boolean {
  if (!value) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (url.username || url.password || url.hash) return false;
  const host = url.hostname.toLowerCase();
  return ['baidu.com', 'baidupcs.com', 'baidubce.com'].some(
    (suffix) => host === suffix || host.endsWith(`.${suffix}`)
  );
}

interface TransferResult {
  fsId: string;
  path: string;
}

/** 默认域名；测试时整体替换成替身服务。 */
const HOSTS = {
  pan: 'https://pan.baidu.com',
  pcs: 'https://d.pcs.baidu.com',
  passport: 'https://passport.baidu.com',
  /** 重命名接口只在 yun.baidu.com 上可用。 */
  yun: 'https://yun.baidu.com'
};

/** 百度分享必须带 4 位提取码，未指定时随机生成一个。 */
function randomPasscode(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from({ length: 4 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('');
}

export class BaiduClient {
  private cookie: string;
  private hosts = { ...HOSTS };

  constructor(credential: string) {
    this.cookie = credential;
  }

  /** 上传节点由接口下发，测试时把它改写到替身服务上。 */
  private uploadBase = '';

  /** @internal 仅测试使用。 */
  __setHost(pan: string, pcs: string): void {
    // yun 跟着 pan 走：两者在真实环境是一个域名的两个入口，替身服务也只有一个。
    this.hosts = { pan, pcs, passport: this.hosts.passport, yun: pan };
    this.uploadBase = pcs;
  }

  get updatedCredential(): string {
    return this.cookie;
  }

  private get bduss(): string {
    return readCookie(this.cookie, 'bduss');
  }

  private ensureLogin(): void {
    if (!this.bduss) {
      throw new PluginError('NO_ACCOUNT', '请先在设置页填写百度网盘 BDUSS');
    }
  }

  private appParams(bdstoken: string): Record<string, string> {
    const devId = `${md5Hex(`yunx|${this.bduss}`).toUpperCase()}|0`;
    return {
      devuid: devId,
      cuid: devId,
      freeisp: '0',
      queryfree: '2',
      apn_id: '0_0',
      app_id: APP_ID,
      clienttype: '1',
      version: APP_VERSION,
      channel: '',
      bdstoken
    };
  }

  private async appGet(
    endpoint: string,
    params: Record<string, string>,
    allowMissingStatus = false
  ): Promise<any> {
    const url = `${endpoint}?${sortedForm(params)}`;
    const response = await request(url, {
      headers: { Cookie: this.cookie, 'User-Agent': UA_BAIDU_APP }
    });
    if (response.status === 401) {
      throw new PluginError('NEED_LOGIN', '百度登录已失效，请重新填写 BDUSS');
    }
    const json = parseJson(response, '百度网盘');
    const errno = Number(json?.errno ?? json?.error_code ?? Number.NaN);
    if (Number.isFinite(errno) && errno !== 0) {
      throw new PluginError('PAN_ERROR', `百度接口失败（errno=${errno} ${errnoHint(errno)}）`);
    }
    if (!allowMissingStatus && json?.errno === undefined && json?.error_code === undefined) {
      throw new PluginError('PAN_ERROR', '百度接口响应缺少状态码');
    }
    return json;
  }

  /** 校验登录态：GET /api/quota。 */
  async verify(): Promise<{ nickname: string }> {
    this.ensureLogin();
    const response = await request(
      `${this.hosts.pan}/api/quota?checkfree=1&checkexpire=1`,
      { headers: { Cookie: this.cookie, 'User-Agent': UA_CHROME, Referer: 'https://pan.baidu.com/disk/main' } }
    );
    const json = parseJson(response, '百度网盘');
    if (Number(json?.errno ?? -1) !== 0) {
      const code = Number(json?.errno);
      throw new PluginError('NEED_LOGIN', `百度登录态无效（errno=${code} ${errnoHint(code)}）`);
    }
    return { nickname: '' };
  }

  /** 分享解析：校验提取码 → 逐页拉列表。 */
  async resolveShare(
    shareId: string,
    password: string,
    parentId = '/'
  ): Promise<{ title: string; items: DriveItem[] }> {
    let sekey = '';
    const referer = `https://pan.baidu.com/s/1${shareId}`;
    if (password) {
      const response = await request(`${this.hosts.pan}/share/verify?surl=${encodeURIComponent(shareId)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': UA_CHROME,
          Referer: referer,
          ...(this.cookie ? { Cookie: this.cookie } : {})
        },
        body: `pwd=${encodeURIComponent(password)}&vcode_str=&vcode=`
      });
      const json = parseJson(response, '百度网盘');
      if (Number(json?.errno ?? 0) !== 0) {
        const code = Number(json?.errno);
        throw new PluginError('PAN_ERROR', `百度提取码校验失败（errno=${code} ${errnoHint(code)}）`);
      }
      sekey = String(json?.randsk ?? '');
    }

    const authCookie = sekey ? replaceCookie(this.cookie, 'BDCLND', sekey) : this.cookie;
    const items: DriveItem[] = [];
    let uk = '';
    let realShareId = shareId;

    for (let page = 1; page <= 20; page += 1) {
      const query = buildQuery({
        method: 'list',
        shorturl: shareId,
        page,
        num: 100,
        root: 1,
        dir: parentId || '/',
        sekey: sekey || undefined
      });
      const response = await request(`${this.hosts.pan}/rest/2.0/xpan/share?${query}`, {
        headers: {
          'User-Agent': UA_CHROME,
          Referer: referer,
          ...(authCookie ? { Cookie: authCookie } : {})
        }
      });
      const json = parseJson(response, '百度网盘');
      if (Number(json?.errno ?? 0) !== 0) {
        const code = Number(json?.errno);
        throw new PluginError('PAN_ERROR', `百度分享解析失败（errno=${code} ${errnoHint(code)}）`);
      }
      realShareId = String(json?.share_id ?? realShareId);
      uk = uk || String(json?.uk ?? '');
      const list = json?.list ?? [];
      for (const entry of list) {
        const fsId = String(entry.fs_id);
        items.push({
          id: fsId,
          name: String(entry.server_filename),
          size: Number(entry.size ?? 0),
          isDir: String(entry.isdir) === '1',
          path: String(entry.path ?? ''),
          token: fsId,
          shareId: realShareId,
          shareToken: sekey,
          userId: uk
        });
      }
      if (list.length < 100) break;
    }

    return { title: '', items };
  }

  /** 个人网盘列目录 / 搜索。 */
  async listDir(parentId = '/', keyword = ''): Promise<DriveItem[]> {
    this.ensureLogin();
    const dir = parentId || '/';
    const items: DriveItem[] = [];
    for (let page = 1; page <= 20; page += 1) {
      const url = keyword
        ? `${this.hosts.pan}/rest/2.0/xpan/file?` +
          buildQuery({ method: 'search', recursion: 1, key: keyword, page, num: 100 })
        : `${this.hosts.pan}/api/list?` +
          buildQuery({
            channel: 'chunlei',
            clienttype: 0,
            app_id: APP_ID,
            order: 'time',
            desc: 1,
            showempty: 0,
            web: 1,
            page,
            num: 100,
            dir
          });
      const response = await request(url, {
        headers: {
          Cookie: this.cookie,
          'User-Agent': UA_CHROME,
          Referer: 'https://pan.baidu.com/disk/main'
        }
      });
      const json = parseJson(response, '百度网盘');
      if (Number(json?.errno ?? 0) !== 0) {
        const code = Number(json?.errno);
        throw new PluginError('PAN_ERROR', `百度目录加载失败（errno=${code} ${errnoHint(code)}）`);
      }
      const list = json?.list ?? [];
      for (const entry of list) {
        items.push({
          id: String(entry.fs_id),
          name: String(entry.server_filename),
          size: Number(entry.size ?? 0),
          isDir: String(entry.isdir) === '1',
          path: String(entry.path ?? ''),
          parentId: dir
        });
      }
      if (list.length < 100 || keyword) break;
    }
    return items;
  }

  private async bdstoken(): Promise<string> {
    const url =
      `${this.hosts.pan}/api/gettemplatevariable?clienttype=0&app_id=250528&web=1&fields=` +
      encodeURIComponent('["bdstoken"]');
    try {
      const response = await request(url, {
        headers: { Cookie: this.cookie, 'User-Agent': UA_CHROME }
      });
      const json = parseJson(response, '百度网盘');
      const token = String(json?.result?.bdstoken ?? '');
      if (token) return token;
    } catch {
      // 接口失败时退回 Cookie 里已有的 token。
    }
    const fallback = readCookie(this.cookie, 'bdstoken');
    if (fallback) return fallback;
    throw new PluginError('PAN_ERROR', '获取百度 bdstoken 失败，请重新登录');
  }

  private async ensureTempDir(token: string): Promise<string> {
    const listUrl = `${this.hosts.pan}/api/list?` +
      buildQuery({
        channel: 'chunlei',
        clienttype: 0,
        app_id: APP_ID,
        order: 'time',
        desc: 1,
        showempty: 0,
        web: 1,
        page: 1,
        num: 100,
        dir: '/'
      });
    const response = await request(listUrl, {
      headers: {
        Cookie: this.cookie,
        'User-Agent': UA_CHROME,
        Referer: 'https://pan.baidu.com/disk/main'
      }
    });
    const json = parseJson(response, '百度网盘');
    const exists = (json?.list ?? []).some(
      (entry: any) => String(entry.isdir) === '1' && entry.path === TEMP_DIR
    );
    if (exists) return TEMP_DIR;

    const createResponse = await request(
      `${this.hosts.pan}/api/create?a=commit&channel=chunlei&web=1&app_id=${APP_ID}&clienttype=0&bdstoken=${encodeURIComponent(token)}`,
      {
        method: 'POST',
        headers: {
          Cookie: this.cookie,
          'User-Agent': UA_BAIDU_APP,
          Referer: 'https://yun.baidu.com/disk/main',
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8'
        },
        body: `path=${encodeURIComponent(TEMP_DIR)}&isdir=1&size&block_list=%5B%5D&method=post&dataType=json`
      }
    );
    const createJson = parseJson(createResponse, '百度网盘');
    return Number(createJson?.errno ?? 0) === 0 ? TEMP_DIR : '/';
  }

  private async transferShare(
    item: DriveItem,
    toDir: string,
    token: string
  ): Promise<TransferResult> {
    const fsId = item.token || item.id;
    if (!fsId || !item.userId) {
      throw new PluginError('PAN_ERROR', '百度分享项缺少转存所需的 share_id / uk / fs_id');
    }
    const params: Record<string, string | number> = {
      shareid: item.shareId ?? '',
      from: item.userId,
      channel: 'chunlei',
      ondup: 'newcopy',
      web: 1,
      app_id: APP_ID,
      bdstoken: token
    };
    if (item.shareToken) params.sekey = item.shareToken;
    const url = `${this.hosts.pan}/share/transfer?${buildQuery(params)}`;
    const cookie = item.shareToken ? replaceCookie(this.cookie, 'BDCLND', item.shareToken) : this.cookie;

    const response = await request(url, {
      method: 'POST',
      headers: {
        Cookie: cookie,
        'User-Agent': UA_CHROME,
        Origin: 'https://pan.baidu.com',
        Referer: 'https://pan.baidu.com/s/',
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8'
      },
      body: `fsidlist=${encodeURIComponent(JSON.stringify([fsId]))}&path=${encodeURIComponent(toDir)}`
    });
    const json = parseJson(response, '百度网盘');
    if (Number(json?.errno ?? 0) !== 0) {
      const code = Number(json?.errno);
      throw new PluginError('PAN_ERROR', `百度转存失败（errno=${code} ${errnoHint(code)}）`);
    }
    const extra = json?.extra?.list?.[0];
    const newPath = String(extra?.to ?? `${toDir.replace(/\/+$/, '')}/${item.name}`);
    return { fsId: String(extra?.to_fs_id ?? fsId), path: newPath };
  }

  private async sapiExtra(
    devId: string,
    base: Record<string, string>,
    vipType: string
  ): Promise<Record<string, string> | null> {
    const form: Record<string, string> = {
      bduss: this.bduss,
      client: 'android',
      tpl: 'netdisk',
      appid: '1',
      app_version: APP_VERSION,
      sdk_version: '9.0.0.0.3',
      sdkversion: '9.0.0.0.3',
      clientid: devId,
      cuid: devId
    };
    const sig = md5Hex(`${sortedForm(form)}&sign_key=${SAPI_KEY}`);
    form.sig = sig;

    const response = await request(`${this.hosts.passport}/v2/sapi/center/getuinfo`, {
      method: 'POST',
      headers: {
        Cookie: this.cookie,
        'User-Agent': UA_BAIDU_SAPI,
        'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8'
      },
      body: sortedForm(form)
    });
    const json = parseJson(response, '百度账号');
    const uid = String(json?.uid ?? json?.userid ?? '');
    if (!uid) return null;

    const reportParams: Record<string, string> = {
      ...base,
      channel: 'android_16_piano_bd-netdisk_1',
      action: 'ANDROID_ACTIVE_FRONTDESK',
      timestamp: String(Date.now()),
      ...(vipType ? { vip: vipType } : {})
    };
    const report = await this.appGet(`${this.hosts.pan}/api/report/user`, reportParams, true);
    const uinfo = String(report?.uinfo ?? '');
    if (!uinfo) return null;

    const secret = rc4(uid, Buffer.from(uinfo, 'base64')).toString('utf8');
    const stamp = String(Math.floor(Date.now() / 1000));
    const rand = sha1Hex(`${sha1Hex(this.bduss)}${uid}${secret}${stamp}${devId}`);
    return {
      channel: 'android_16_piano_bd-netdisk_1',
      time: stamp,
      rand,
      use: '1',
      ...(vipType ? { vip: vipType } : {})
    };
  }

  /** 取下载直链；分享文件会先转存并按体积延迟清理。 */
  async downloadUrl(item: DriveItem): Promise<DownloadTarget> {
    this.ensureLogin();
    let target: DriveItem = { ...item };
    let cleanupPath = '';
    let cleanupToken = '';

    if (item.shareId) {
      const token = await this.bdstoken();
      const tempDir = await this.ensureTempDir(token);
      const transferred = await this.transferShare(item, tempDir, token);
      target = { ...item, id: transferred.fsId, path: transferred.path, shareId: undefined };
      cleanupPath = transferred.path;
      cleanupToken = token;
    }

    const devId = `${md5Hex(`yunx|${this.bduss}`).toUpperCase()}|0`;
    const appToken = md5Hex(this.bduss);
    const base = this.appParams(appToken);

    let vipType = '';
    try {
      const member = await this.appGet(`${this.hosts.pan}/rest/2.0/xpan/nas`, {
        ...base,
        method: 'uinfo'
      });
      const value = String(member?.vip_type ?? '');
      if (value === '0' || value === '1' || value === '2') vipType = value;
    } catch {
      // 会员信息只是加速参数，取不到就走降级链。
    }

    const locate = async (extra: Record<string, string>): Promise<string | null> => {
      const json = await this.appGet(
        `${this.hosts.pcs}/rest/2.0/pcs/file`,
        {
          ...base,
          method: 'locatedownload',
          ver: '2.0',
          check_blue: '1',
          esl: '1',
          dtype: '0',
          ehps: '1',
          path: target.path ?? '',
          ...extra
        },
        true
      );
      const urls: any[] = Array.isArray(json?.urls) ? json.urls : [];
      let fallback = '';
      for (const entry of urls) {
        if (entry?.encrypt !== undefined && String(entry.encrypt) !== '0') continue;
        const url = String(entry?.url ?? '');
        if (!isAllowedDownloadUrl(url)) continue;
        if (url.startsWith('https://')) return url;
        if (!fallback) fallback = url;
      }
      return fallback || null;
    };

    const headers = {
      'User-Agent': UA_BAIDU_APP,
      Referer: 'https://pan.baidu.com/',
      'Accept-Encoding': 'identity',
      Cookie: this.cookie
    };

    const finish = (url: string): DownloadTarget => {
      if (cleanupPath) scheduleCleanup(this.hosts.pan, this.cookie, cleanupPath, cleanupToken);
      return { url, headers, refreshedCredential: this.cookie };
    };

    let lastError: unknown = null;
    if ((target.path ?? '').startsWith('/')) {
      try {
        const extra = await this.sapiExtra(devId, base, vipType);
        if (extra) {
          const url = await locate(extra);
          if (url) return finish(url);
        }
      } catch (error) {
        lastError = error;
      }
      try {
        const url = await locate(vipType ? { vip: vipType } : {});
        if (url) return finish(url);
      } catch (error) {
        lastError = error;
      }
    }

    if (target.id) {
      try {
        const json = await this.appGet(`${this.hosts.pan}/api/filemetas`, {
          ...base,
          dlink: '1',
          fsids: JSON.stringify([target.id])
        });
        const url = String(json?.info?.[0]?.dlink ?? '');
        if (isAllowedDownloadUrl(url)) return finish(url);
      } catch (error) {
        lastError = error;
      }
    }

    if (lastError instanceof Error) throw lastError;
    throw new PluginError('PAN_ERROR', '百度文件缺少路径，请先转存到个人网盘后再下载');
  }

  /**
   * 上传：precreate（含秒传）→ 逐块 superfile2 → commit。
   *
   * 分块摘要必须一次性算完再开始传，服务端按 `block_list` 指定要传哪几块。
   */
  async upload(
    parentPath: string,
    name: string,
    size: number,
    source: { path: string; local: boolean },
    onProgress?: (sent: number) => void,
    signal?: AbortSignal
  ): Promise<{ fsId?: string; instant: boolean }> {
    this.ensureLogin();
    if (size <= 0) throw new PluginError('EMPTY_FILE', '百度网盘不支持上传空文件');

    const token = await this.bdstoken();
    const remotePath = `${(parentPath || '/').replace(/\/+$/, '')}/${name}`;
    const digests = await baiduDigests(source.path, source.local, size, BLOCK_SIZE);
    const blockJson = JSON.stringify(digests.blocks);
    const query = `channel=chunlei&web=1&app_id=${APP_ID}&clienttype=0&bdstoken=${encodeURIComponent(token)}`;
    const commonHeaders = {
      Cookie: this.cookie,
      'User-Agent': UA_BAIDU_APP,
      Referer: 'https://pan.baidu.com/disk/main',
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8'
    };

    const preBody = [
      `path=${encodeURIComponent(remotePath)}`,
      'isdir=0',
      `size=${size}`,
      'autoinit=1',
      'rtype=0',
      `block_list=${encodeURIComponent(blockJson)}`,
      `content-md5=${digests.contentMd5}`,
      `slice-md5=${digests.sliceMd5}`
    ].join('&');
    const preResponse = await request(`${this.hosts.pan}/api/precreate?${query}`, {
      method: 'POST',
      headers: commonHeaders,
      body: preBody
    });
    const pre = parseJson(preResponse, '百度网盘');
    if (Number(pre?.errno ?? 0) !== 0) {
      const code = Number(pre.errno);
      throw new PluginError('PAN_ERROR', `百度创建上传任务失败（errno=${code} ${errnoHint(code)}）`);
    }
    if (Number(pre?.return_type) === 2) {
      onProgress?.(size);
      return { fsId: String(pre?.info?.fs_id ?? '') || undefined, instant: true };
    }

    const uploadId = String(pre?.uploadid ?? '');
    if (!uploadId) throw new PluginError('PAN_ERROR', '百度未创建上传任务');
    const needed: number[] = Array.isArray(pre?.block_list) ? pre.block_list.map(Number) : [];

    let server = '';
    if (needed.length > 0) {
      const locateUrl =
        `${this.hosts.pcs}/rest/2.0/pcs/file?${query}` +
        `&method=locateupload&upload_version=2.0` +
        (pre?.uploadsign ? `&uploadsign=${encodeURIComponent(String(pre.uploadsign))}` : '');
      const locateResponse = await request(locateUrl, {
        headers: { Cookie: this.cookie, 'User-Agent': UA_BAIDU_APP }
      });
      const json = parseJson(locateResponse, '百度网盘');
      const candidates: string[] = [];
      for (const array of [json?.servers, json?.bak_servers]) {
        if (!Array.isArray(array)) continue;
        for (const entry of array) {
          const value = String(entry?.server ?? '');
          try {
            const parsed = new URL(value);
            if (parsed.protocol !== 'https:' || !parsed.hostname.endsWith('.pcs.baidu.com')) continue;
            candidates.push(`https://${parsed.hostname}`);
          } catch {
            continue;
          }
        }
      }
      const host = String(json?.host ?? '');
      if (candidates.length === 0 && host.endsWith('.pcs.baidu.com')) {
        candidates.push(`https://${host}`);
      }
      server = this.uploadBase || candidates[0] || '';
      if (!server) throw new PluginError('PAN_ERROR', '百度未返回可用上传节点，请稍后重试');
    }

    let sent = 0;
    for (const index of needed) {
      if (signal?.aborted) throw new PluginError('CANCELLED', '已取消上传');
      if (!Number.isInteger(index) || index < 0 || index >= digests.blocks.length) {
        throw new PluginError('PAN_ERROR', '百度返回的上传分段序号无效');
      }
      const start = index * BLOCK_SIZE;
      const stop = Math.min(size, start + BLOCK_SIZE);
      const partUrl =
        `${server}/rest/2.0/pcs/superfile2?${query}` +
        `&method=upload&type=tmpfile&path=${encodeURIComponent(remotePath)}` +
        `&uploadid=${uploadId}&partseq=${index}`;
      const partResponse = await sendRange(source, {
        url: partUrl,
        method: 'POST',
        headers: { Cookie: this.cookie, 'User-Agent': UA_BAIDU_APP },
        start,
        stop
      });
      if (partResponse.status < 200 || partResponse.status >= 300) {
        throw new PluginError('UPLOAD_FAILED', `文件上传失败（HTTP ${partResponse.status}）`);
      }
      const part = JSON.parse(partResponse.body || '{}');
      const remoteMd5 = String(part?.md5 ?? '');
      if (remoteMd5.toLowerCase() !== digests.blocks[index].toLowerCase()) {
        throw new PluginError('UPLOAD_FAILED', '百度上传分段校验失败，请重试');
      }
      sent = stop;
      onProgress?.(sent);
    }

    const commitBody = [
      `path=${encodeURIComponent(remotePath)}`,
      'isdir=0',
      `size=${size}`,
      `uploadid=${encodeURIComponent(uploadId)}`,
      `block_list=${encodeURIComponent(blockJson)}`,
      'rtype=0',
      `local_mtime=${Math.floor(Date.now() / 1000)}`
    ].join('&');
    const commitResponse = await request(`${this.hosts.pan}/api/create?a=commit&${query}`, {
      method: 'POST',
      headers: { ...commonHeaders, Referer: 'https://yun.baidu.com/disk/main' },
      body: commitBody
    });
    const commit = parseJson(commitResponse, '百度网盘');
    if (Number(commit?.errno ?? 0) !== 0) {
      const code = Number(commit.errno);
      throw new PluginError('PAN_ERROR', `百度合并上传分段失败（errno=${code} ${errnoHint(code)}）`);
    }
    onProgress?.(size);
    return { fsId: String(commit?.fs_id ?? '') || undefined, instant: false };
  }

  // ---------- 写操作 ----------

  /** 百度所有写操作以绝对路径定位，这里统一拼路径。 */
  private pathOf(item: DriveItem): string {
    return item.path || item.name;
  }

  private async fileManager(
    opera: string,
    form: string,
    options: { host?: string; contentType?: string; referer?: string; extraQuery?: Record<string, number> } = {}
  ): Promise<any> {
    const token = await this.bdstoken();
    const query: Record<string, string | number> = {
      async: opera === 'rename' ? 0 : 2,
      onnest: 'fail',
      opera,
      bdstoken: token,
      clienttype: 0,
      app_id: APP_ID,
      web: 1,
      ...(options.extraQuery ?? {})
    };
    const host = options.host ?? this.hosts.pan;
    const response = await request(`${host}/api/filemanager?${buildQuery(query)}`, {
      method: 'POST',
      headers: {
        Cookie: this.cookie,
        'User-Agent': UA_BAIDU_APP,
        'Content-Type': options.contentType ?? 'application/x-www-form-urlencoded',
        ...(options.referer ? { Referer: options.referer } : {})
      },
      body: form
    });
    const json = parseJson(response, '百度网盘');
    if (Number(json?.errno ?? 0) !== 0) {
      const code = Number(json.errno);
      throw new PluginError('PAN_ERROR', `百度操作失败（errno=${code} ${errnoHint(code)}）`);
    }
    return json;
  }

  /**
   * 新建文件夹。
   * 不能用 `filemanager?opera=mkdir`，纯 Cookie 认证下它恒返回 errno=2。
   */
  async mkdir(parentId: string, name: string): Promise<string> {
    this.ensureLogin();
    const token = await this.bdstoken();
    const parent = parentId || '/';
    const path = parent.endsWith('/') ? `${parent}${name}` : `${parent}/${name}`;
    const response = await request(
      `${this.hosts.pan}/api/create?a=commit&channel=chunlei&web=1&app_id=${APP_ID}&clienttype=0&bdstoken=${encodeURIComponent(token)}`,
      {
        method: 'POST',
        headers: {
          Cookie: this.cookie,
          'User-Agent': UA_BAIDU_APP,
          Referer: 'https://yun.baidu.com/disk/main',
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8'
        },
        body: `path=${encodeURIComponent(path)}&isdir=1&size&block_list=%5B%5D&method=post&dataType=json`
      }
    );
    const json = parseJson(response, '百度网盘');
    if (Number(json?.errno ?? 0) !== 0) {
      const code = Number(json.errno);
      throw new PluginError('PAN_ERROR', `百度创建文件夹失败（errno=${code} ${errnoHint(code)}）`);
    }
    // 百度以路径为身份，没有返回 id。
    return path;
  }

  /** 重命名：主机是 yun.baidu.com，content-type 不带 charset。 */
  async rename(itemId: string, newName: string): Promise<void> {
    this.ensureLogin();
    const filelist = JSON.stringify([{ path: itemId, newname: newName }]);
    await this.fileManager('rename', `filelist=${encodeURIComponent(filelist)}`, {
      host: this.hosts.yun,
      referer: 'https://yun.baidu.com/disk/main'
    });
  }

  /** 移动：`newname` 必须填原名，否则会被当重命名处理。 */
  async move(itemIds: string[], destParentId: string): Promise<void> {
    this.ensureLogin();
    const dest = destParentId || '/';
    const items = itemIds.map((path) => ({
      path,
      dest,
      newname: path.split('/').pop() ?? ''
    }));
    await this.fileManager(
      'move',
      `filelist=${encodeURIComponent(JSON.stringify(items))}`,
      { referer: 'https://yun.baidu.com/disk/main' }
    );
  }

  /** 删除：`newVerify=1` 跳过二次确认，`filelist` 是字符串数组。 */
  async remove(items: DriveItem[]): Promise<void> {
    this.ensureLogin();
    const paths = items.map((item) => this.pathOf(item));
    await this.fileManager(
      'delete',
      `filelist=${encodeURIComponent(JSON.stringify(paths))}`,
      {
        contentType: 'application/x-www-form-urlencoded; charset=UTF-8',
        referer: 'https://yun.baidu.com/disk/main',
        extraQuery: { newVerify: 1 }
      }
    );
  }

  /** 创建分享：`fid_list` 用 fs_id，百度提取码必填。 */
  async createShare(items: DriveItem[], options: ShareOptions = {}): Promise<ShareResult> {
    this.ensureLogin();
    const token = await this.bdstoken();
    const fsIds = items.map((item) => item.token || item.id);
    const passcode = options.passcode || randomPasscode();
    const period = Math.min(options.expireDays ?? 0, 30);
    const body =
      `fid_list=${encodeURIComponent(JSON.stringify(fsIds))}` +
      `&schannel=4&channel_list=%5B%5D&period=${period}&pwd=${encodeURIComponent(passcode)}`;
    const response = await request(
      `${this.hosts.pan}/share/set?channel=chunlei&web=1&app_id=${APP_ID}&bdstoken=${encodeURIComponent(token)}&clienttype=0`,
      {
        method: 'POST',
        headers: {
          Cookie: this.cookie,
          'User-Agent': UA_BAIDU_APP,
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          Referer: 'https://yun.baidu.com/disk/main'
        },
        body
      }
    );
    const json = parseJson(response, '百度网盘');
    if (Number(json?.errno ?? 0) !== 0) {
      const code = Number(json.errno);
      throw new PluginError('PAN_ERROR', `百度创建分享失败（errno=${code} ${errnoHint(code)}）`);
    }
    const short = String(json?.shorturl ?? json?.link ?? '').replace(/^\/+/, '');
    const shareId = String(json?.shareid ?? '');
    if (!short && !shareId) throw new PluginError('PAN_ERROR', '百度未返回分享链接');
    return {
      shareId: shareId || short,
      url: short ? `https://pan.baidu.com/s/${short}` : `https://pan.baidu.com/s/1${shareId}`,
      passcode
    };
  }

  /** 转存分享：沿用取链时已有的单文件转存，这里改成批量。 */
  async transfer(
    shareId: string,
    _password: string,
    items: DriveItem[],
    targetParentId: string
  ): Promise<void> {
    this.ensureLogin();
    if (items.length === 0) throw new PluginError('PARAM_INVALID', '没有要转存的条目');
    const token = await this.bdstoken();
    const sekey = items[0].shareToken ?? '';
    const params: Record<string, string | number> = {
      shareid: items[0].shareId ?? shareId,
      from: items[0].userId ?? '',
      channel: 'chunlei',
      ondup: 'newcopy',
      web: 1,
      app_id: APP_ID,
      bdstoken: token
    };
    if (sekey) params.sekey = sekey;
    const fsIds = items.map((item) => item.token || item.id);
    // 必须先把登录 Cookie 里的历史 BDCLND 剔掉再写入本次 sekey，否则会 errno=2。
    const cookie = sekey ? replaceCookie(this.cookie, 'BDCLND', sekey) : this.cookie;
    const response = await request(`${this.hosts.pan}/share/transfer?${buildQuery(params)}`, {
      method: 'POST',
      headers: {
        Cookie: cookie,
        'User-Agent': UA_CHROME,
        Origin: 'https://pan.baidu.com',
        Referer: 'https://pan.baidu.com/s/',
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8'
      },
      body: `fsidlist=${encodeURIComponent(JSON.stringify(fsIds))}&path=${encodeURIComponent(targetParentId || '/')}`
    });
    const json = parseJson(response, '百度网盘');
    if (Number(json?.errno ?? 0) !== 0) {
      const code = Number(json.errno);
      throw new PluginError('PAN_ERROR', `百度转存失败（errno=${code} ${errnoHint(code)}）`);
    }
  }
}

/** 转存的临时文件要等下载器取完字节才能删，按体积给足时间。 */
function scheduleCleanup(host: string, cookie: string, path: string, token: string): void {
  const seconds = 15;
  void (async () => {
    await sleep(seconds * 1000);
    try {
      await request(
        `${host}/api/filemanager?async=2&onnest=fail&opera=delete&bdstoken=${encodeURIComponent(token)}&newVerify=1&clienttype=0&app_id=${APP_ID}&web=1`,
        {
          method: 'POST',
          headers: {
            Cookie: cookie,
            'User-Agent': UA_BAIDU_APP,
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8'
          },
          body: `filelist=${encodeURIComponent(JSON.stringify([path]))}`
        }
      );
    } catch {
      // 清理失败不影响取链结果，下次转存会覆盖同名路径。
    }
  })();
}
