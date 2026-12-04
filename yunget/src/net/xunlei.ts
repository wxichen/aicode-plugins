/**
 * 迅雷云盘客户端。
 *
 * 迅雷的接口全部要求「设备指纹 + 验证码令牌」：每个业务请求前先调一次
 * captcha/init 换 `X-Captcha-Token`（GET 用 `GET:/path`，POST 用 `POST:/path`）。
 * 短信验证码登录也走同一套 captcha 初始化。
 */

import { createHash } from 'node:crypto';
import { request, parseJson, type Headers } from './http';
import { UA_CHROME } from './user-agents';
import { buildQuery, guessMime, sleep } from '../core/format';
import { PluginError } from '../core/errors';
import { s3Multipart } from './s3';
import type { DriveItem, DownloadTarget, ShareOptions, ShareResult, SmsChallenge } from './types';

const API = 'https://api-pan.xunlei.com';
const CAPTCHA_API = 'https://xluser-ssl.xunlei.com';
const CLIENT_ID = 'Xp6vsxz_7IYVw2BB';
const CLIENT_VERSION = '8.31.0.9726';
const PACKAGE_NAME = 'com.xunlei.downloadprovider';
const APP_ID = '40';
const APP_KEY = '34a062aaa22f906fca4fefe9fb3a3021';
const APP_UA = 'android-ok-http-client/xl-acc-sdk/version-5.0.12.512000';

/** 迅雷 captcha_sign 的十段盐，顺序不能变。 */
const CAPTCHA_SALTS = [
  '9uJNVj/wLmdwKrJaVj/omlQ',
  'Oz64Lp0GigmChHMf/6TNfxx7O9PyopcczMsnf',
  'Eb+L7Ce+Ej48u',
  'jKY0',
  'ASr0zCl6v8W4aidjPK5KHd1Lq3t+vBFf41dqv5+fnOd',
  'wQlozdg6r1qxh0eRmt3QgNXOvSZO6q/GXK',
  'gmirk+ciAvIgA/cxUUCema47jr/YToixTT+Q6O',
  '5IiCoM9B1/788ntB',
  'P07JH0h6qoM6TSUAK2aL9T5s2QBVeY9JWvalf',
  '+oK0AN'
];

function md5Hex(input: string): string {
  return createHash('md5').update(input, 'utf8').digest('hex');
}

function sha1Hex(input: string): string {
  return createHash('sha1').update(input, 'utf8').digest('hex');
}

function randomHex(length: number): string {
  const hex = '0123456789abcdef';
  return Array.from({ length }, () => hex[Math.floor(Math.random() * 16)]).join('');
}

/** devicesign：`div101.{deviceId}{md5(sha1(deviceId+package+appid+appkey))}`。 */
export function buildDeviceSign(deviceId: string): string {
  return `div101.${deviceId}${md5Hex(sha1Hex(deviceId + PACKAGE_NAME + APP_ID + APP_KEY))}`;
}

/** captcha_sign：client + version + package + deviceId + ts 依次套十次 md5，前缀 `1.`。 */
export function buildCaptchaSign(deviceId: string, timestampMs: string): string {
  let hash = CLIENT_ID + CLIENT_VERSION + PACKAGE_NAME + deviceId + timestampMs;
  for (const salt of CAPTCHA_SALTS) hash = md5Hex(hash + salt);
  return `1.${hash}`;
}

interface XunleiCredential {
  accessToken: string;
  refreshToken: string;
  deviceId: string;
  userId: string;
}

/**
 * 凭据既可以是裸 token，也可以是 JSON（含 access_token / device_id / refresh_token）。
 * 短信登录后写入的就是 JSON 形式，便于后续续期。
 */
export function parseCredential(raw: string): XunleiCredential {
  const trimmed = raw.trim().replace(/^Bearer\s+/i, '');
  if (trimmed.startsWith('{')) {
    try {
      const json = JSON.parse(trimmed) as Record<string, string>;
      return {
        accessToken: json.access_token ?? json.accessToken ?? '',
        refreshToken: json.refresh_token ?? json.refreshToken ?? '',
        deviceId: json.device_id ?? json.deviceId ?? '',
        userId: json.user_id ?? json.sub ?? ''
      };
    } catch {
      // 解析失败按裸 token 处理。
    }
  }
  return { accessToken: trimmed, refreshToken: '', deviceId: '', userId: '' };
}

export function serializeCredential(credential: XunleiCredential): string {
  return JSON.stringify({
    access_token: credential.accessToken,
    refresh_token: credential.refreshToken,
    device_id: credential.deviceId,
    user_id: credential.userId
  });
}

export class XunleiClient {
  private credential: XunleiCredential;
  /** 进程内稳定的设备指纹；没有历史凭据时随机生成一组。 */
  private readonly deviceId: string;

  constructor(raw: string) {
    this.credential = parseCredential(raw);
    // 设备指纹必须与 token 绑定：复用凭据里记录的那个，否则接口会报设备校验失败。
    this.deviceId = this.credential.deviceId || randomHex(32);
  }

  get updatedCredential(): string {
    if (!this.credential.accessToken) return '';
    const enriched = { ...this.credential, deviceId: this.deviceId };
    return serializeCredential(enriched);
  }

  /** @internal 仅测试使用。 */
  private apiBase = API;
  private captchaBase = CAPTCHA_API;

  __setHost(api: string, captcha: string): void {
    this.apiBase = api;
    this.captchaBase = captcha;
  }

  private ensureLogin(): void {
    if (!this.credential.accessToken) {
      throw new PluginError('NO_ACCOUNT', '请先在设置页登录迅雷账号');
    }
  }

  /** 换一个验证码令牌；失败不阻断请求，迅雷对部分接口不强制。 */
  private async captchaToken(action: string): Promise<string> {
    const timestamp = String(Date.now());
    const response = await request(`${this.captchaBase}/v1/shield/captcha/init`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Client-Id': CLIENT_ID,
        'X-Device-Id': this.deviceId
      },
      body: JSON.stringify({
        action,
        captcha_token: '',
        client_id: CLIENT_ID,
        device_id: this.deviceId,
        meta: {
          client_version: CLIENT_VERSION,
          package_name: PACKAGE_NAME,
          timestamp,
          captcha_sign: buildCaptchaSign(this.deviceId, timestamp)
        },
        redirect_uri: 'xlaccsdk01://xunlei.com/callback?state=harbor'
      })
    }).catch(() => null);
    if (!response) return '';
    const json = parseJson(response, '迅雷验证码');
    return String(json?.captcha_token ?? '');
  }

  private async call(
    path: string,
    input: { method?: string; action: string; body?: unknown; query?: Record<string, string> } 
  ): Promise<any> {
    const token = await this.captchaToken(input.action);
    const headers: Headers = {
      'User-Agent': UA_CHROME,
      'X-Client-Id': CLIENT_ID,
      'X-Client-Version': CLIENT_VERSION,
      'X-Device-Id': this.deviceId,
      Origin: 'https://pan.xunlei.com',
      Referer: 'https://pan.xunlei.com/'
    };
    if (token) headers['X-Captcha-Token'] = token;
    if (this.credential.accessToken) {
      headers.Authorization = `Bearer ${this.credential.accessToken}`;
    }
    if (input.body !== undefined) headers['Content-Type'] = 'application/json';

    const query = input.query ? `?${buildQuery(input.query)}` : '';
    const response = await request(`${this.apiBase}${path}${query}`, {
      method: input.method ?? 'GET',
      headers,
      body: input.body === undefined ? undefined : JSON.stringify(input.body)
    });
    if (response.status === 401) {
      throw new PluginError('NEED_LOGIN', '迅雷登录已失效，请重新登录');
    }
    const json = parseJson(response, '迅雷');
    if (json?.error || json?.error_description) {
      throw new PluginError(
        'PAN_ERROR',
        `迅雷接口失败：${json.error_description ?? json.error}`
      );
    }
    return json;
  }

  /** 校验登录态：拉一页文件列表，401 即失效。 */
  async verify(): Promise<{ nickname: string }> {
    this.ensureLogin();
    await this.listDir('0', '');
    return { nickname: this.credential.userId };
  }

  /** 分享解析：免登录也能列文件，但需要 pass_code。 */
  async resolveShare(
    shareId: string,
    password: string,
    parentId = '0'
  ): Promise<{ title: string; items: DriveItem[] }> {
    const json = await this.call('/drive/v1/share', {
      action: 'GET:/drive/v1/share',
      query: {
        share_id: shareId,
        pass_code: password,
        limit: '100',
        page_token: '',
        thumbnail_size: 'SIZE_SMALL',
        // 迅雷用 parent_id 进子目录，根目录传 0。
        ...(parentId && parentId !== '0' ? { parent_id: parentId } : {})
      }
    });
    const status = String(json?.share_status ?? '');
    if (status === 'PASS_CODE_EMPTY' || status === 'PASS_CODE_NEED') {
      throw new PluginError('PAN_ERROR', '迅雷分享需要提取码，请填写后重试');
    }
    if (status === 'PASS_CODE_ERROR') {
      throw new PluginError('PAN_ERROR', '迅雷分享提取码错误');
    }
    const passCodeToken = String(json?.pass_code_token ?? '');
    const items: DriveItem[] = (json?.files ?? []).map((entry: any) => ({
      id: String(entry.id),
      name: String(entry.name),
      size: Number(entry.size ?? 0),
      isDir: entry.kind === 'drive#folder',
      token: passCodeToken,
      shareId,
      shareToken: passCodeToken,
      parentId: '0'
    }));
    return { title: String(json?.title ?? ''), items };
  }

  /** 个人盘列目录：按 next_page_token 翻页。 */
  async listDir(parentId = '0', keyword = ''): Promise<DriveItem[]> {
    this.ensureLogin();
    const items: DriveItem[] = [];
    let pageToken = '';
    for (let page = 0; page < 30; page += 1) {
      const json = await this.call('/drive/v1/files', {
        action: 'GET:/drive/v1/files',
        query: {
          limit: '100',
          parent_id: parentId || '0',
          filters: JSON.stringify({ trashed: { eq: false } }),
          page_token: pageToken
        }
      });
      for (const entry of json?.files ?? []) {
        if (keyword && !String(entry.name).toLowerCase().includes(keyword.toLowerCase())) continue;
        items.push({
          id: String(entry.id),
          name: String(entry.name),
          size: Number(entry.size ?? 0),
          isDir: entry.kind === 'drive#folder',
          parentId: parentId || '0'
        });
      }
      const next = String(json?.next_page_token ?? '');
      if (!next || next === pageToken) break;
      pageToken = next;
    }
    return items;
  }

  /** 取下载直链：files/{id}?_magic=2021&usage=PLAY。 */
  async downloadUrl(item: DriveItem): Promise<DownloadTarget> {
    this.ensureLogin();
    const json = await this.call(`/drive/v1/files/${encodeURIComponent(item.id)}`, {
      action: `GET:/drive/v1/files/${item.id}`,
      query: { _magic: '2021', usage: 'PLAY' }
    });
    const links = json?.links ?? {};
    const url =
      String(links['application/octet-stream']?.url ?? '') || String(json?.web_content_link ?? '');
    if (!url) throw new PluginError('PAN_ERROR', '迅雷未返回文件直链');
    return {
      url,
      headers: { 'User-Agent': APP_UA },
      refreshedCredential: this.updatedCredential || undefined
    };
  }

  /**
   * 上传：先按 gcid 建任务，服务端返回 S3 临时凭据，再走 SigV4 分片。
   *
   * gcid 的算法是「每块 SHA-1 的原始字节按序拼接后再 SHA-1」，不是把十六进制串拼起来。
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
    if (size <= 0) throw new PluginError('EMPTY_FILE', '迅雷云盘不支持上传空文件');

    // 块大小随文件增长，保证块数不超过 512。
    let blockSize = 0x40000;
    while (size / blockSize > 0x200 && blockSize < 0x200000) blockSize *= 2;
    const gcid = await computeGcid(source, size, blockSize, signal);

    const task = await this.call('/drive/v1/files', {
      method: 'POST',
      action: 'POST:/drive/v1/files',
      body: {
        kind: 'drive#file',
        parent_id: parentId || '0',
        name,
        size,
        hash: gcid,
        upload_type: 'UPLOAD_TYPE_RESUMABLE',
        space: ''
      }
    });

    const params = task?.resumable?.params;
    const fileId = String(task?.file?.id ?? task?.id ?? '') || undefined;
    if (params && params.endpoint && params.bucket && params.key) {
      await s3Multipart(
        {
          endpoint: String(params.endpoint),
          bucket: String(params.bucket),
          objectKey: String(params.key),
          accessKey: String(params.access_key_id ?? ''),
          secretKey: String(params.access_key_secret ?? ''),
          securityToken: String(params.security_token ?? ''),
          region: 'xunlei'
        },
        { path: source.path, local: source.local, size, mime: guessMime(name) },
        onProgress,
        signal
      );
    }
    onProgress?.(size);
    return { fileId, instant: !params };
  }

  // ---------- 写操作 ----------

  /** 响应可能是 `{data:{...}}` 或直接把业务字段放顶层，两种都认。 */
  private unwrap(json: any): any {
    return json?.data && typeof json.data === 'object' ? json.data : json;
  }

  /** 新建文件夹。`space` 必须是空字符串，传数字会被 400 拒绕。 */
  async mkdir(parentId: string, name: string): Promise<string> {
    this.ensureLogin();
    const json = await this.call('/drive/v1/files', {
      method: 'POST',
      action: 'POST:/drive/v1/files',
      body: { kind: 'drive#folder', name, parent_id: parentId || '', space: '' }
    });
    const data = this.unwrap(json);
    const id = String(data?.file?.id ?? data?.id ?? '');
    if (!id) throw new PluginError('PAN_ERROR', '迅雷未返回新建目录的 id');
    return id;
  }

  /** 重命名。迅雷是全库唯一用 PATCH 的写操作，action 里要带真实文件 id。 */
  async rename(itemId: string, newName: string): Promise<void> {
    this.ensureLogin();
    const path = `/drive/v1/files/${encodeURIComponent(itemId)}`;
    const json = await this.call(path, {
      method: 'PATCH',
      action: `PATCH:/drive/v1/files/${itemId}`,
      body: { name: newName }
    });
    if (!this.unwrap(json)?.id) {
      throw new PluginError('PAN_ERROR', '迅雷重命名未确认');
    }
  }

  /** 移动：返回 task_id，参考实现不轮询，这里也不阻塞。 */
  async move(itemIds: string[], destParentId: string): Promise<void> {
    this.ensureLogin();
    await this.call('/drive/v1/files:batchMove', {
      method: 'POST',
      action: 'POST:/drive/v1/files:batchMove',
      body: { ids: itemIds, to: { parent_id: destParentId || '', space: '' }, space: '' }
    });
  }

  /** 删除：进回收站。 */
  async remove(items: DriveItem[]): Promise<void> {
    this.ensureLogin();
    await this.call('/drive/v1/files:batchTrash', {
      method: 'POST',
      action: 'POST:/drive/v1/files:batchTrash',
      body: { ids: items.map((item) => item.id), space: '' }
    });
  }

  /**
   * 创建分享。字段类型全部是字符串，布尔也发 "true"/"false"。
   * `params` 里两个键大小写两版都要发，是抓包还原的请求特征。
   */
  async createShare(items: DriveItem[], options: ShareOptions = {}): Promise<ShareResult> {
    this.ensureLogin();
    const days = options.expireDays ?? 0;
    const passcode = options.passcode ?? '';
    const params: Record<string, string> = { subscribe_push: 'false' };
    if (passcode) {
      params.WithPassCodeInLink = 'true';
      params.with_pass_code_in_link = 'true';
      params.pass_code = passcode;
    }
    const json = await this.call('/drive/v1/share', {
      method: 'POST',
      action: 'POST:/drive/v1/share',
      body: {
        file_ids: items.map((item) => item.id),
        share_to: 'copy',
        params,
        title: options.title || '分享文件',
        restore_limit: '-1',
        expiration_days: days > 0 ? String(Math.min(days, 30)) : '-1'
      }
    });
    const data = this.unwrap(json);
    const url = String(data?.share_url ?? '');
    const shareId = String(data?.share_id ?? '');
    if (!url) throw new PluginError('PAN_ERROR', '迅雷未返回分享链接');
    return { shareId, url, passcode: String(data?.pass_code ?? passcode) };
  }

  /**
   * 转存别人分享到自己盘。
   * `pass_code_token` 不是提取码，而是分享列表响应里的令牌；
   * `trace_file_ids` 是一个 JSON 字符串，需要再解析一次。
   */
  async transfer(
    shareId: string,
    password: string,
    items: DriveItem[],
    targetParentId: string
  ): Promise<void> {
    this.ensureLogin();
    if (items.length === 0) throw new PluginError('PARAM_INVALID', '没有要转存的条目');
    const passCodeToken = String(items[0].token ?? password ?? '');
    await this.call('/drive/v1/share/restore', {
      method: 'POST',
      action: 'POST:/drive/v1/share/restore',
      body: {
        share_id: shareId,
        pass_code_token: passCodeToken,
        parent_id: targetParentId || '',
        ancestor_ids: [],
        file_ids: items.map((item) => item.id),
        specify_parent_id: true
      }
    });
  }

  /** 发送短信验证码：先拿 captcha，再请求 sendsms。 */
  async sendSmsCode(phone: string): Promise<SmsChallenge> {
    const value = phone.trim();
    if (!/^\d{6,15}$/.test(value)) {
      throw new PluginError('PARAM_INVALID', '请输入正确的手机号');
    }
    const deviceId = md5Hex(`${value}yunget-xunlei`);
    const response = await request(`${this.captchaBase}/xluser.core.login/v3/sendsms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': APP_UA },
      body: JSON.stringify({
        clientVersion: '8.31.0.9726',
        packageName: PACKAGE_NAME,
        deviceModel: 'YunGet',
        deviceName: 'YunGet',
        OSVersion: '14',
        devicesign: buildDeviceSign(deviceId),
        platformVersion: '10',
        providerName: 'NONE',
        protocolVersion: '301',
        clientID: CLIENT_ID,
        appName: 'ANDROID-com.xunlei.downloadprovider',
        isCompressed: '0',
        sdkVersion: '231500',
        creditkey: '',
        mobile: value,
        register: '0'
      })
    });
    const json = parseJson(response, '迅雷短信');
    const errorCode = Number(json?.errorCode ?? 0);
    const creditKey = String(json?.creditkey ?? '');
    if (errorCode !== 0 && !creditKey) {
      throw new PluginError('PAN_ERROR', `迅雷发送短信失败：${json?.errorDesc ?? errorCode}`);
    }
    return {
      platform: 'xunlei',
      phone: value,
      deviceId,
      creditKey,
      smsToken: String(json?.token ?? ''),
      message: String(json?.errorDesc ?? '') || '短信验证码已发送',
      createdAt: Date.now()
    };
  }

  /** 用短信验证码换 access_token。 */
  async loginWithSms(challenge: SmsChallenge, code: string): Promise<{ credential: string; nickname: string }> {
    const value = code.trim();
    if (!/^\d{4,8}$/.test(value)) {
      throw new PluginError('PARAM_INVALID', '请输入收到的短信验证码');
    }
    const response = await request(`${this.captchaBase}/xluser.core.login/v3/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': APP_UA },
      body: JSON.stringify({
        clientVersion: '8.31.0.9726',
        packageName: PACKAGE_NAME,
        deviceModel: 'YunGet',
        deviceName: 'YunGet',
        OSVersion: '14',
        devicesign: buildDeviceSign(challenge.deviceId),
        platformVersion: '10',
        providerName: 'NONE',
        protocolVersion: '301',
        clientID: CLIENT_ID,
        appName: 'ANDROID-com.xunlei.downloadprovider',
        isCompressed: '0',
        sdkVersion: '231500',
        creditkey: challenge.creditKey,
        mobile: challenge.phone,
        verifyCode: value
      })
    });
    const json = parseJson(response, '迅雷登录');
    const token = String(json?.token ?? '');
    const accessToken = String(json?.access_token ?? json?.tokenInfo?.access_token ?? json?.creditkey ?? '');
    if (!accessToken) {
      throw new PluginError(
        'LOGIN_FAILED',
        `迅雷登录失败：${json?.errorDesc ?? json?.error_description ?? json?.errorCode ?? '未返回令牌'}`
      );
    }
    const credential: XunleiCredential = {
      accessToken,
      refreshToken: String(json?.refresh_token ?? json?.tokenInfo?.refresh_token ?? ''),
      deviceId: challenge.deviceId,
      userId: String(json?.sub ?? json?.user_id ?? '')
    };
    this.credential = credential;
    void token;
    return { credential: serializeCredential(credential), nickname: credential.userId || challenge.phone };
  }
}

/** gcid：各块 SHA-1 的原始字节拼接后再取一次 SHA-1，转大写。 */
async function computeGcid(
  source: { path: string; local: boolean },
  size: number,
  blockSize: number,
  signal?: AbortSignal
): Promise<string> {
  const hashes: Buffer[] = [];
  const count = Math.max(1, Math.ceil(size / blockSize));
  const { readChunk } = await import('../core/files');
  for (let index = 0; index < count; index += 1) {
    if (signal?.aborted) throw new PluginError('CANCELLED', '已取消上传');
    const start = index * blockSize;
    const stop = Math.min(size, start + blockSize);
    const bytes = await readChunk(source.path, source.local, start, stop - start, signal);
    hashes.push(createHash('sha1').update(bytes).digest());
  }
  return createHash('sha1').update(Buffer.concat(hashes)).digest('hex').toUpperCase();
}

/** 一些接口在高峰期限流，重试一次再放弃。 */
export async function xunleiRetry<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    await sleep(800);
    return action();
  }
}
