/**
 * 光鸭云盘客户端。
 *
 * 业务接口都要带 `did` / `dt` / `traceparent` 三个头，缺了会被当成裸客户端拒掉。
 * 短信登录是四步：captcha/init → 发短信 → 校验 → signin。
 * 若 captcha/init 返回了验证页 url，纯 HTTP 无法通过，只能转用粘贴 Cookie。
 */


import { request, parseJson, type Headers } from './http';
import { UA_CHROME } from './user-agents';
import { guessMime, sleep } from '../core/format';
import { hashFile } from '../core/files';
import { s3Multipart } from './s3';
import { PluginError } from '../core/errors';
import type { DriveItem, DownloadTarget, ShareOptions, ShareResult, SmsChallenge } from './types';

const API = 'https://api.guangyapan.com';
const ACCOUNT = 'https://account.guangyapan.com';
const WEB = 'https://www.guangyapan.com';
const CLIENT_ID = 'aMe-8VSlkrbQXpUR';
const PAGE_SIZE = 100;
const PENDING_CODES = new Set(['145', '146', '147', '155', '163']);

const CODE_HINT: Record<string, string> = {
  '157': '网盘空间不足',
  '200': '分享已取消或不可访问',
  '201': '分享已过期',
  '202': '分享不可访问',
  '205': '分享下载受限，需要登录转存',
  '206': '分享下载受限，需要登录转存',
  '207': '分享者未开启免登录下载，需要登录转存',
  '209': '提取码错误或缺失',
  '504': '分享下载受限'
};

interface GuangYaCredential {
  accessToken: string;
  refreshToken: string;
  deviceId: string;
  deviceSign: string;
}

function randomHex(length: number): string {
  return Array.from({ length }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('');
}

export function newDeviceSign(deviceId: string): string {
  return `wdi10.${deviceId}${randomHex(32)}`;
}

/** X-Device-Id 取 deviceSign 里 `.` 之后的前 32 位。 */
function deviceIdFromSign(sign: string, fallback: string): string {
  const index = sign.indexOf('.');
  if (index < 0) return fallback;
  const rest = sign.slice(index + 1);
  return rest.length >= 32 ? rest.slice(0, 32) : fallback;
}

/** 11 位纯数字补 `+86 `，与服务端要求的手机号格式一致。 */
export function normalizePhone(raw: string): string {
  const value = raw.trim();
  if (/^\d{11}$/.test(value)) return `+86 ${value}`;
  if (value.startsWith('+86')) return `+86 ${value.slice(3).replace(/\D/g, '')}`;
  return value;
}

export function parseCredential(raw: string): GuangYaCredential {
  const trimmed = raw.trim().replace(/^Bearer\s+/i, '');
  if (trimmed.startsWith('{')) {
    try {
      const json = JSON.parse(trimmed) as Record<string, string>;
      return {
        accessToken: json.access_token ?? json.accessToken ?? '',
        refreshToken: json.refresh_token ?? json.refreshToken ?? '',
        deviceId: json.device_id ?? json.deviceId ?? '',
        deviceSign: json.device_sign ?? json.deviceSign ?? ''
      };
    } catch {
      // 不是 JSON 就按裸 token 处理。
    }
  }
  return { accessToken: trimmed, refreshToken: '', deviceId: '', deviceSign: '' };
}

/** 业务接口公共头：`did`/`dt`/`traceparent` 缺一不可。 */
function businessHeaders(deviceId: string, token?: string): Headers {
  const headers: Headers = {
    Accept: 'application/json, text/plain, */*',
    'Content-Type': 'application/json',
    'User-Agent': UA_CHROME,
    Origin: WEB,
    Referer: `${WEB}/`,
    dt: '4',
    traceparent: `00-${randomHex(32)}-${randomHex(16)}-01`,
    did: deviceId
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

function pickId(entry: any): string {
  for (const key of ['fileId', 'file_id', 'id', 'resId', 'resourceId']) {
    const value = entry?.[key];
    if (value !== undefined && value !== null && String(value) !== '') return String(value);
  }
  return '';
}

function pickName(entry: any): string {
  for (const key of ['fileName', 'name', 'filename', 'dirName', 'title']) {
    const value = entry?.[key];
    if (value !== undefined && value !== null && String(value) !== '') return String(value);
  }
  return '';
}

function pickSize(entry: any): number {
  for (const key of ['fileSize', 'size', 'file_size']) {
    const value = Number(entry?.[key]);
    if (Number.isFinite(value) && value > 0) return value;
  }
  return 0;
}

/** 目录判定：`resType` 优先，其次是一堆布尔与类型字段。 */
function isFolder(entry: any, name: string): boolean {
  const resType = String(entry?.resType ?? '');
  if (resType === '2') return true;
  if (resType === '1') return false;
  for (const key of ['isDir', 'isdir', 'dir', 'isFolder', 'folder']) {
    if (typeof entry?.[key] === 'boolean') return entry[key];
  }
  const type = String(entry?.type ?? entry?.fileType ?? '');
  if (['folder', 'dir', 'directory', '0'].includes(type)) return true;
  if (entry?.dirName) return true;
  return !name.includes('.') && String(entry?.dirType ?? '') === '1';
}

export class GuangYaClient {
  private credential: GuangYaCredential;
  private deviceId: string;
  private deviceSign: string;
  private apiBase = API;
  private accountBase = ACCOUNT;

  constructor(raw: string) {
    this.credential = parseCredential(raw);
    this.deviceId = this.credential.deviceId || randomHex(32);
    this.deviceSign = this.credential.deviceSign || newDeviceSign(this.deviceId);
  }

  get updatedCredential(): string {
    if (!this.credential.accessToken) return '';
    return JSON.stringify({
      access_token: this.credential.accessToken,
      refresh_token: this.credential.refreshToken,
      device_id: this.deviceId,
      device_sign: this.deviceSign
    });
  }

  /** @internal 仅测试使用。 */
  __setHost(api: string, account: string): void {
    this.apiBase = api;
    this.accountBase = account;
  }

  private ensureLogin(): void {
    if (!this.credential.accessToken) {
      throw new PluginError('NO_ACCOUNT', '请先在设置页登录光鸭账号');
    }
  }

  private async call(path: string, body: unknown, token?: string): Promise<any> {
    const response = await request(`${this.apiBase}${path}`, {
      method: 'POST',
      headers: businessHeaders(this.deviceId, token),
      body: JSON.stringify(body ?? {})
    });
    const json = parseJson(response, '光鸭');
    return json;
  }

  /** 业务码是字符串；`156`（秒传）要单独放行。 */
  private checkBusiness(json: any, action: string, allow: string[] = []): any {
    const code = String(json?.code ?? '');
    if (json?.success === false && json?.error) {
      throw new PluginError('PAN_ERROR', `光鸭${action}失败：${json.error}`);
    }
    if (code === '' || code === '0' || allow.includes(code)) return json?.data;
    if (code === '207') {
      throw new PluginError('SHARE_RESTRICTED', '分享者未开启免登录下载，需要登录后转存');
    }
    throw new PluginError(
      'PAN_ERROR',
      `光鸭${action}失败（${code}${CODE_HINT[code] ? ` ${CODE_HINT[code]}` : ''}）`
    );
  }

  /** 校验登录态：GET /v1/user/me。 */
  async verify(): Promise<{ nickname: string }> {
    this.ensureLogin();
    const response = await request(`${this.accountBase}/v1/user/me`, {
      headers: this.accountHeaders()
    });
    const json = parseJson(response, '光鸭账号');
    const data = json?.data ?? json;
    const nickname = String(data?.name ?? data?.nickname ?? data?.username ?? '');
    if (!nickname && json?.error) {
      throw new PluginError('NEED_LOGIN', `光鸭登录态无效：${json.error}`);
    }
    return { nickname };
  }

  /** 分享解析：提取码换访问令牌 → 游标翻页。 */
  async resolveShare(
    shareId: string,
    password: string,
    parentId = ''
  ): Promise<{ title: string; items: DriveItem[] }> {
    const tokenJson = await this.call('/userres/v1/get_share_access_token', {
      shareId,
      code: password || ''
    });
    const accessToken = String(
      tokenJson?.data?.accessToken ?? tokenJson?.data?.access_token ?? ''
    );
    if (!accessToken) {
      throw new PluginError('PAN_ERROR', '光鸭分享链接无效或提取码错误');
    }

    let title = '';
    try {
      const summary = await this.call('/userres/v1/get_share_summary', { shareId });
      title = String(summary?.data?.title ?? summary?.data?.shareName ?? '');
    } catch {
      // 标题只是展示用，取不到不影响列目录。
    }

    const items: DriveItem[] = [];
    let cursor: string | number | null = null;
    let previous: string | null = null;
    for (let page = 0; page < 1000; page += 1) {
      const body: Record<string, unknown> = {
        parentId: parentId || '',
        pageSize: PAGE_SIZE,
        orderBy: 0,
        sortType: 0,
        accessToken
      };
      if (cursor !== null) body.cursor = /^\d+$/.test(String(cursor)) ? Number(cursor) : cursor;
      const json = await this.call('/userres/v1/get_share_page_files_list', body);
      this.checkBusiness(json, '读取分享列表');
      const data = json?.data ?? {};
      const list: any[] =
        data.list ?? data.items ?? data.files ?? data.records ?? data.content ?? [];
      for (const entry of list) {
        const name = pickName(entry);
        const id = pickId(entry);
        if (!id) continue;
        items.push({
          id,
          name,
          size: pickSize(entry),
          isDir: isFolder(entry, name),
          token: accessToken,
          shareId,
          shareToken: accessToken,
          parentId: ''
        });
      }
      const next = data.cursor;
      const hasMore =
        data.hasMore !== undefined
          ? Boolean(data.hasMore)
          : next !== undefined && next !== null && String(next) !== previous;
      if (!hasMore || next === undefined || next === null || String(next) === previous) break;
      previous = String(next);
      cursor = next;
    }
    return { title, items };
  }

  /** 个人盘列目录：`page` 从 0 递增。 */
  async listDir(parentId = '', keyword = ''): Promise<DriveItem[]> {
    this.ensureLogin();
    const items: DriveItem[] = [];
    for (let page = 0; page < 100; page += 1) {
      const json = await this.call(
        '/userres/v1/file/get_file_list',
        { parentId: parentId || '', page, pageSize: PAGE_SIZE, orderBy: 0, sortType: 0 },
        this.credential.accessToken
      );
      const data = this.checkBusiness(json, '读取目录');
      const list: any[] = data?.list ?? data?.items ?? data?.files ?? [];
      for (const entry of list) {
        const name = pickName(entry);
        if (keyword && !name.toLowerCase().includes(keyword.toLowerCase())) continue;
        const id = pickId(entry);
        if (!id) continue;
        items.push({
          id,
          name,
          size: pickSize(entry),
          isDir: isFolder(entry, name),
          parentId: parentId || ''
        });
      }
      const total = Number(data?.total ?? 0);
      if (list.length < PAGE_SIZE || (total > 0 && (page + 1) * PAGE_SIZE >= total)) break;
    }
    return items;
  }

  async downloadUrl(item: DriveItem): Promise<DownloadTarget> {
    const headers = { 'User-Agent': UA_CHROME, Referer: `${WEB}/` };

    const readUrl = (data: any): string => {
      for (const key of ['signedURL', 'signedUrl', 'downloadUrl', 'download_url', 'url', 'cdnUrl']) {
        const value = data?.[key];
        if (value && typeof value === 'string') return value;
      }
      return '';
    };

    if (item.shareId) {
      const json = await this.call('/userres/v1/get_share_download_url', {
        fileId: item.id,
        accessToken: item.shareToken ?? item.token ?? ''
      });
      const data = this.checkBusiness(json, '获取分享下载链接');
      const url = readUrl(data);
      if (!url) throw new PluginError('PAN_ERROR', '光鸭未返回下载地址');
      return { url, headers };
    }

    this.ensureLogin();
    const json = await this.call(
      '/userres/v1/get_res_download_url',
      { fileId: item.id },
      this.credential.accessToken
    );
    const data = this.checkBusiness(json, '获取下载链接');
    const url = readUrl(data);
    if (!url) throw new PluginError('PAN_ERROR', '光鸭未返回下载地址');
    return { url, headers, refreshedCredential: this.updatedCredential || undefined };
  }

  // ---------- 写操作 ----------

  /**
   * 等待异步任务。
   * 完成是 status=2 且内部 code=0；status=3 或 status=2 但 code 非 0 都是失败。
   */
  private async waitTask(taskId: string, action: string): Promise<void> {
    if (!taskId) return;
    for (let attempt = 0; attempt < 80; attempt += 1) {
      await sleep(750);
      const json = await this.call(
        '/userres/v1/get_task_status',
        { taskId },
        this.credential.accessToken
      );
      const data = this.checkBusiness(json, `查询${action}进度`);
      if (!data) continue;
      const status = Number(data.status ?? 0);
      const detailCode = Number(data.detail?.code ?? 0);
      if (status === 2 && detailCode === 0) return;
      if (status === 3 || (status === 2 && detailCode !== 0)) {
        throw new PluginError(
          'PAN_ERROR',
          `光鸭${action}失败${data.detail?.msg ? `：${data.detail.msg}` : ''}`
        );
      }
    }
    throw new PluginError('PAN_ERROR', `光鸭等待${action}完成超时`);
  }

  /** 新建文件夹。根目录 parentId 是空串。 */
  async mkdir(parentId: string, name: string): Promise<string> {
    this.ensureLogin();
    const json = await this.call(
      '/userres/v1/file/create_dir',
      { parentId: parentId || '', dirName: name, failIfNameExist: true },
      this.credential.accessToken
    );
    const data = this.checkBusiness(json, '新建文件夹');
    const id = String(data?.fileId ?? data?.id ?? '');
    // resType "1" 表示平台返回的是同名文件，等于没建成目录。
    if (!id || String(data?.resType ?? '') === '1') {
      throw new PluginError('PAN_ERROR', '光鸭未创建文件夹，请检查是否存在同名文件');
    }
    return id;
  }

  /** 重命名。文件与文件夹同一个端点。 */
  async rename(itemId: string, newName: string): Promise<void> {
    this.ensureLogin();
    const json = await this.call(
      '/userres/v1/file/rename',
      { fileId: itemId, newName },
      this.credential.accessToken
    );
    const data = this.checkBusiness(json, '重命名');
    await this.waitTask(String(data?.taskId ?? ''), '重命名');
  }

  /** 移动。 */
  async move(itemIds: string[], destParentId: string): Promise<void> {
    this.ensureLogin();
    const json = await this.call(
      '/userres/v1/file/move_file',
      { fileIds: itemIds, parentId: destParentId || '' },
      this.credential.accessToken
    );
    const data = this.checkBusiness(json, '移动');
    await this.waitTask(String(data?.taskId ?? ''), '移动');
  }

  /** 删除。 */
  async remove(items: DriveItem[]): Promise<void> {
    this.ensureLogin();
    const json = await this.call(
      '/userres/v1/file/delete_file',
      { fileIds: items.map((item) => item.id) },
      this.credential.accessToken
    );
    const data = this.checkBusiness(json, '删除');
    await this.waitTask(String(data?.taskId ?? ''), '删除');
  }

  /** 创建分享。`validateDuration` 0 表示永久；有无提取码靠 `shareType` 区分。 */
  async createShare(items: DriveItem[], options: ShareOptions = {}): Promise<ShareResult> {
    this.ensureLogin();
    const code = options.passcode ?? '';
    const json = await this.call(
      '/userres/v1/share_file',
      {
        fileIds: items.map((item) => item.id),
        title: options.title || '分享文件',
        validateDuration: Math.min(options.expireDays ?? 0, 30),
        shareType: code ? 1 : 0,
        code,
        autoFillCode: false,
        trafficLimit: '0',
        maxRestoreCount: 0,
        downloadType: 1
      },
      this.credential.accessToken
    );
    const data = this.checkBusiness(json, '创建分享');
    const shareId = String(data?.shareId ?? data?.id ?? '');
    const url = String(data?.shareUrl ?? '') || (shareId ? `${WEB}/s/${shareId}` : '');
    if (!url) throw new PluginError('PAN_ERROR', '光鸭未返回分享链接');
    return { shareId, url, passcode: String(data?.code ?? code) };
  }

  /**
   * 转存别人分享。
   * body 里的 `accessToken` 是分享访问令牌，与 Authorization 的账号令牌不是一回事。
   */
  async transfer(
    _shareId: string,
    password: string,
    items: DriveItem[],
    targetParentId: string
  ): Promise<void> {
    this.ensureLogin();
    if (items.length === 0) throw new PluginError('PARAM_INVALID', '没有要转存的条目');
    const shareToken = String(items[0].shareToken ?? items[0].token ?? password ?? '');
    const json = await this.call(
      '/userres/v1/restore_share',
      {
        accessToken: shareToken,
        fileIds: items.map((item) => item.id),
        parentId: targetParentId || ''
      },
      this.credential.accessToken
    );
    const data = this.checkBusiness(json, '转存');
    await this.waitTask(String(data?.taskId ?? ''), '转存');
  }

  /**
   * 上传：建任务（含秒传）→ OSS 分片 → 轮询 taskId 直到落库。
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
    if (size <= 0) throw new PluginError('EMPTY_FILE', '光鸭云盘不支持上传空文件');

    const digests = await hashFile(source.path, source.local);
    const created = await this.call(
      '/nd.bizuserres.s/v1/get_res_center_token',
      {
        capacity: 2,
        name,
        parentId: parentId || '',
        res: { fileSize: size, md5: digests.md5 }
      },
      this.credential.accessToken
    );
    // 156 表示秒传命中，同样算成功。
    const data = this.checkBusiness(created, '创建上传任务', ['156']);
    const taskId = String(data?.taskId ?? '');
    if (!taskId) throw new PluginError('UPLOAD_FAILED', '光鸭未返回上传任务');
    const instant = String(created?.code ?? '') === '156';

    const creds = data?.creds ?? data;
    const endpoint = String(creds?.fullEndPoint ?? creds?.endPoint ?? '');
    const bucket = String(creds?.bucketName ?? '');
    const objectKey = String(creds?.objectPath ?? '').replace(/^\//, '');
    const securityToken = String(creds?.sessionToken ?? '');
    const accessKey = String(creds?.accessKeyID ?? creds?.accessKeyId ?? '');
    const secretKey = String(creds?.secretAccessKey ?? '');

    if (!instant) {
      if (!endpoint || !bucket || !objectKey || !accessKey || !secretKey) {
        throw new PluginError('UPLOAD_FAILED', '光鸭未返回完整上传凭据');
      }
      const base = endpoint.startsWith('http') ? endpoint : `https://${endpoint}`;
      const host = new URL(base).host;
      const hostWithBucket = host.startsWith(`${bucket}.`) ? host : `${bucket}.${host}`;
      await s3Multipart(
        {
          endpoint: `https://${hostWithBucket}`,
          bucket,
          objectKey,
          accessKey,
          secretKey,
          securityToken,
          region: ''
        },
        { path: source.path, local: source.local, size, mime: guessMime(name) },
        onProgress,
        signal
      );
    }

    // 落库有几秒延迟，按 taskId 轮询。
    for (let attempt = 0; attempt < 180; attempt += 1) {
      await sleep(1000);
      const info = await this.call(
        '/nd.bizuserres.s/v1/file/get_info_by_task_id',
        { taskId },
        this.credential.accessToken
      );
      const code = String(info?.code ?? '');
      if (PENDING_CODES.has(code)) continue;
      const fileData = this.checkBusiness(info, '确认上传结果');
      const fileId = String(fileData?.fileId ?? '');
      if (fileId) {
        onProgress?.(size);
        return { fileId, instant };
      }
    }
    throw new PluginError('UPLOAD_FAILED', '光鸭上传确认超时，请稍后在网盘里确认');
  }

  // ---------- 短信验证码登录 ----------

  private accountHeaders(): Headers {
    return {
      'Content-Type': 'application/json',
      'X-Client-Id': CLIENT_ID,
      'X-Client-Version': '0.0.1',
      'X-Device-Id': encodeURIComponent(deviceIdFromSign(this.deviceSign, this.deviceId)),
      'X-Device-Model': 'chrome%2F131.0.0.0',
      'X-Device-Name': 'PC-Chrome',
      'X-Device-Sign': encodeURIComponent(this.deviceSign),
      'X-Os-Version': 'Win32',
      'X-Platform-Version': '1',
      'X-Protocol-Version': '301',
      'X-Sdk-Version': '9.1.3',
      Accept: 'application/json, text/plain, */*',
      'Accept-Language': 'zh-CN',
      Origin: WEB,
      Referer: `${WEB}/`,
      'User-Agent': UA_CHROME
    };
  }

  private async accountCall(path: string, body: unknown, extra?: Headers): Promise<any> {
    const response = await request(`${this.accountBase}${path}`, {
      method: 'POST',
      headers: { ...this.accountHeaders(), ...(extra ?? {}) },
      body: JSON.stringify(body ?? {})
    });
    return parseJson(response, '光鸭账号');
  }

  private async initCaptcha(action: string, meta: Record<string, string>): Promise<{ token: string; url: string }> {
    const json = await this.accountCall('/v1/shield/captcha/init', {
      client_id: CLIENT_ID,
      action,
      device_id: this.deviceId,
      captcha_token: '',
      meta
    });
    const token = String(json?.captcha_token ?? json?.data?.captcha_token ?? '');
    const url = String(json?.url ?? json?.data?.url ?? '');
    if (url) {
      throw new PluginError(
        'CAPTCHA_REQUIRED',
        '光鸭要求完成网页人机验证，插件内无法通过。请改用粘贴 Cookie 的方式登录'
      );
    }
    return { token, url };
  }

  async sendSmsCode(phone: string): Promise<SmsChallenge> {
    const normalized = normalizePhone(phone);
    if (!/^\+\d+ \d+$/.test(normalized)) {
      throw new PluginError('PARAM_INVALID', '请输入正确的手机号');
    }
    const captcha = await this.initCaptcha('POST:/v1/auth/verification', {
      phone_number: normalized
    });
    // X-Captcha-Token 必须始终存在，即使值是空串。
    const json = await this.accountCall(
      '/v1/auth/verification',
      { client_id: CLIENT_ID, phone_number: normalized, target: 'ANY' },
      { 'X-Captcha-Token': captcha.token }
    );
    const verificationId = String(json?.verification_id ?? json?.data?.verification_id ?? '');
    if (!verificationId) {
      throw new PluginError('PAN_ERROR', `光鸭发送验证码失败：${json?.error ?? json?.message ?? '未返回凭证'}`);
    }
    return {
      platform: 'guangya',
      phone: normalized,
      deviceId: this.deviceId,
      creditKey: verificationId,
      smsToken: captcha.token,
      message: json?.is_user === false ? '验证码已发送（该号码尚未注册，将自动创建账号）' : '验证码已发送',
      createdAt: Date.now()
    };
  }

  async loginWithSms(challenge: SmsChallenge, code: string): Promise<{ credential: string; nickname: string }> {
    const value = code.trim();
    if (!/^\d{4,8}$/.test(value)) {
      throw new PluginError('PARAM_INVALID', '请输入收到的验证码');
    }
    const verified = await this.accountCall('/v1/auth/verification/verify', {
      client_id: CLIENT_ID,
      verification_id: challenge.creditKey,
      verification_code: value
    });
    const verificationToken = String(
      verified?.verification_token ?? verified?.data?.verification_token ?? ''
    );
    if (!verificationToken) {
      throw new PluginError('LOGIN_FAILED', `光鸭验证码校验失败：${verified?.error ?? verified?.message ?? ''}`);
    }

    let captchaToken = '';
    try {
      const captcha = await this.initCaptcha('POST:/v1/auth/signin', {
        username: challenge.phone
      });
      captchaToken = captcha.token;
    } catch (error) {
      if (error instanceof PluginError && error.code === 'CAPTCHA_REQUIRED') throw error;
    }

    const signin = await this.accountCall(
      '/v1/auth/signin',
      {
        client_id: CLIENT_ID,
        username: challenge.phone,
        verification_code: value,
        verification_token: verificationToken
      },
      captchaToken ? { 'X-Captcha-Token': captchaToken } : {}
    );
    const accessToken = String(
      signin?.access_token ?? signin?.accessToken ?? signin?.data?.access_token ?? signin?.data?.accessToken ?? ''
    );
    if (!accessToken) {
      throw new PluginError(
        'LOGIN_FAILED',
        `光鸭登录失败：${signin?.error ?? signin?.message ?? '未返回访问令牌'}`
      );
    }
    this.credential = {
      accessToken,
      refreshToken: String(signin?.refresh_token ?? signin?.data?.refresh_token ?? ''),
      deviceId: this.deviceId,
      deviceSign: this.deviceSign
    };
    return { credential: this.updatedCredential, nickname: challenge.phone };
  }
}
