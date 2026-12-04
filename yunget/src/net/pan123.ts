/**
 * 123 网盘客户端。
 *
 * 与另两家不同：业务请求要带 `auth-key` / `auth-value` 签名（CRC32 + 时间偏移），
 * 上传走服务端预签名 URL，客户端不参与 OSS/S3 签名。
 */

import { request, parseJson, type Headers } from './http';
import { UA_123_DART, UA_CHROME } from './user-agents';
import { buildQuery, crc32Hex, guessMime } from '../core/format';
import { hashFile } from '../core/files';
import { sendRange } from './exec';
import { s3Multipart } from './s3';
import { PluginError } from '../core/errors';
import type { DriveItem, DownloadTarget, ShareOptions, ShareResult } from './types';

const HOST = 'https://yun.123pan.cn';
const SIGN_TABLE = 'adefghlmyijnopkqrstubcvwsz';
const SIGN_OFFSET = 57600;
const PART_SIZE = 16 * 1024 * 1024;

/** 平台签名：把 (时间 + 偏移) 的分钟数字映射成字母表，再对拼接串取 CRC32。 */
export function makeSign(apiPath: string, timestamp = Math.floor(Date.now() / 1000)): {
  authKey: string;
  authValue: string;
} {
  const shifted = new Date((timestamp + SIGN_OFFSET) * 1000);
  const digits =
    String(shifted.getUTCFullYear()).padStart(4, '0') +
    String(shifted.getUTCMonth() + 1).padStart(2, '0') +
    String(shifted.getUTCDate()).padStart(2, '0') +
    String(shifted.getUTCHours()).padStart(2, '0') +
    String(shifted.getUTCMinutes()).padStart(2, '0');
  const mapped = digits
    .split('')
    .map((char) => SIGN_TABLE[Number(char)] ?? '')
    .join('');
  const authKey = crc32Hex(mapped);
  const random = Math.floor(Math.random() * 10_000_000);
  const payload = `${timestamp}|${random}|${apiPath}|web|3|${authKey}`;
  return { authKey, authValue: `${timestamp}-${random}-${crc32Hex(payload)}` };
}

interface UploadPlan {
  key: string;
  bucket: string;
  uploadId: string;
  storageNode: unknown;
  fileId: string;
  presigned: boolean;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
  endpoint: string;
}

export class Pan123Client {
  private token: string;
  private readonly deviceUuid: string;
  /** 仅测试用：把接口域名指向替身服务。 */
  private host = HOST;

  constructor(credential: string) {
    this.token = credential;
    this.deviceUuid = Array.from({ length: 32 }, () =>
      '0123456789abcdef'[Math.floor(Math.random() * 16)]
    ).join('');
  }

  get updatedCredential(): string {
    return this.token;
  }

  /** @internal 仅测试使用。 */
  __setHost(host: string): void {
    this.host = host;
  }

  private headers(apiPath: string, withAuth = true): Headers {
    const headers: Headers = {
      platform: 'web',
      'app-version': '3',
      Origin: this.host,
      Referer: `${this.host}/`,
      'User-Agent': UA_CHROME
    };
    const { authKey, authValue } = makeSign(apiPath);
    headers['auth-key'] = authKey;
    headers['auth-value'] = authValue;
    if (withAuth && this.token) {
      headers.Authorization = this.token.startsWith('Bearer ') || /^bearer/i.test(this.token)
        ? this.token
        : `Bearer ${this.token}`;
    }
    return headers;
  }

  private ensureOk(json: any, action: string): any {
    const code = json?.code;
    if (code === 0 || code === 200) return json?.data;
    if (code === 401 || code === 20101) {
      throw new PluginError('NEED_LOGIN', `123 网盘登录已失效，请重新填写令牌（${json?.message ?? code}）`);
    }
    throw new PluginError('PAN_ERROR', `123 网盘${action}失败（code=${code} ${json?.message ?? ''}）`);
  }

  /** 校验登录态并取昵称：GET /b/api/user/info（带签名）。 */
  async verify(): Promise<{ nickname: string }> {
    if (!this.token) throw new PluginError('NO_ACCOUNT', '请先填写 123 网盘令牌');
    const apiPath = '/b/api/user/info';
    const response = await request(`${this.host}${apiPath}`, { headers: this.headers(apiPath) });
    const data = this.ensureOk(parseJson(response, '123 网盘'), '校验登录');
    return { nickname: String(data?.Nickname ?? '') };
  }

  /** 分享解析：无需登录，也不带签名。 */
  async resolveShare(
    shareId: string,
    password: string,
    parentId = '0'
  ): Promise<{ title: string; items: DriveItem[] }> {
    const items: DriveItem[] = [];
    let next = '0';
    for (let page = 1; page <= 10; page += 1) {
      const query = buildQuery({
        limit: 100,
        next,
        orderBy: 'file_name',
        orderDirection: 'asc',
        shareKey: shareId,
        ParentFileId: Number.parseInt(parentId || '0', 10) || 0,
        Page: page,
        SharePwd: password || undefined
      });
      const response = await request(`${this.host}/b/api/share/get?${query}`, {
        headers: { 'User-Agent': UA_123_DART }
      });
      const data = this.ensureOk(parseJson(response, '123 网盘'), '分享解析');
      if (data?.Expired === true) {
        throw new PluginError('PAN_ERROR', '123 网盘分享已失效');
      }
      for (const entry of data?.InfoList ?? []) {
        items.push({
          id: String(entry.FileId),
          name: String(entry.FileName),
          size: Number(entry.Size ?? 0),
          isDir: Number(entry.Type) === 1,
          token: `${entry.S3KeyFlag ?? ''}|${entry.Etag ?? ''}`,
          shareId,
          parentId: '0'
        });
      }
      const cursor = data?.Next;
      if (cursor === undefined || cursor === null || String(cursor) === '-1' || String(cursor) === '') break;
      next = String(cursor);
    }
    return { title: '', items };
  }

  /** 个人网盘列目录 / 搜索。 */
  async listDir(parentId = '0', keyword = ''): Promise<DriveItem[]> {
    if (!this.token) throw new PluginError('NO_ACCOUNT', '请先在设置页填写 123 网盘令牌');
    const apiPath = '/b/api/file/list/new';
    const pdir = parentId || '0';
    const items: DriveItem[] = [];
    let next = '0';
    for (let page = 1; page <= 10; page += 1) {
      const query = buildQuery({
        driveId: 0,
        limit: 100,
        next,
        orderBy: 'file_name',
        orderDirection: 'asc',
        parentFileId: pdir,
        trashed: 'false',
        SearchData: keyword,
        Page: page
      });
      const response = await request(`${this.host}${apiPath}?${query}`, {
        headers: this.headers(apiPath)
      });
      const data = this.ensureOk(parseJson(response, '123 网盘'), '读取目录');
      for (const entry of data?.InfoList ?? []) {
        items.push({
          id: String(entry.FileId),
          name: String(entry.FileName),
          size: Number(entry.Size ?? 0),
          isDir: Number(entry.Type) === 1,
          parentId: pdir,
          token: `${entry.S3KeyFlag ?? ''}|${entry.Etag ?? ''}`,
          modifyTime: entry.UpdateAt ? String(entry.UpdateAt) : undefined
        });
      }
      const cursor = data?.Next;
      if (keyword || cursor === undefined || cursor === null || String(cursor) === '-1' || String(cursor) === '') break;
      next = String(cursor);
    }
    return items;
  }

  /** 取下载直链，并把 download-v2 的 base64 `params` 解出来。 */
  async downloadUrl(item: DriveItem): Promise<DownloadTarget> {
    const [s3KeyFlag, etag] = (item.token ?? '').split('|');
    const fileId = Number.parseInt(item.id, 10);
    const apiPath = item.shareId ? '/b/api/share/download/info' : '/api/file/download_info';
    const body = item.shareId
      ? {
          ShareKey: item.shareId,
          FileID: fileId,
          S3keyFlag: s3KeyFlag ?? '',
          Size: item.size,
          Etag: etag ?? ''
        }
      : {
          driveId: 0,
          etag: etag ?? '',
          fileId,
          s3keyFlag: s3KeyFlag ?? '',
          type: 0,
          fileName: item.name,
          size: item.size
        };

    const response = await request(`${this.host}${apiPath}`, {
      method: 'POST',
      headers: {
        ...this.headers(apiPath, Boolean(this.token)),
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    });
    const data = this.ensureOk(parseJson(response, '123 网盘'), '获取下载链接');
    let url = String(data?.DownloadUrl ?? data?.DownloadURL ?? '');
    if (!url) throw new PluginError('PAN_ERROR', '123 网盘未返回下载链接');

    if (url.toLowerCase().includes('download-v2')) {
      const params = new URL(url).searchParams.get('params');
      if (!params) throw new PluginError('PAN_ERROR', '123 网盘下载链接缺少 params 参数');
      const decoded = Buffer.from(params, 'base64').toString('utf8').trim();
      if (!/^https?:\/\//i.test(decoded)) throw new PluginError('PAN_ERROR', '123 网盘下载链接解码失败');
      url = decoded;
    }

    // auto_redirect=0 的地址需要自己跟一跳才能拿到真实文件。
    for (let hop = 0; hop < 3 && url.includes('auto_redirect=0'); hop += 1) {
      const probe = await request(url, {
        headers: { Referer: 'https://www.123pan.com/', 'User-Agent': UA_123_DART }
      });
      const json = parseJson(probe, '123 网盘跳转');
      const next = String(json?.data?.redirect_url ?? '');
      if (!/^https?:\/\//i.test(next)) break;
      url = next;
    }

    return {
      url,
      headers: { Referer: 'https://www.123pan.com/', 'User-Agent': UA_123_DART }
    };
  }

  /**
   * 上传：upload_request → 预签名分片 → upload_complete。
   *
   * 123 的 `upload_request` 同时承担秒传判定；`Reuse=true` 时不传字节。
   */
  async upload(
    parentId: string,
    name: string,
    size: number,
    source: { path: string; local: boolean },
    onProgress?: (sent: number) => void,
    signal?: AbortSignal
  ): Promise<{ fileId?: string; instant: boolean }> {
    if (!this.token) throw new PluginError('NO_ACCOUNT', '请先在设置页填写 123 网盘令牌');
    if (size <= 0) throw new PluginError('EMPTY_FILE', '123 网盘不支持上传空文件');

    const digests = await hashFile(source.path, source.local);
    const plan = await this.requestUpload({
      fileName: name,
      size,
      etag: digests.md5,
      parentFileId: Number.parseInt(parentId || '0', 10) || 0
    });

    if (plan.instant) return { fileId: plan.fileId, instant: true };

    if (!plan.presigned) {
      // 服务端没给 uploadId 时才走 S3 直传：客户端自己签名，分片完还需调不带 /v2 的合并接口。
      if (!plan.accessKeyId || !plan.secretAccessKey || !plan.endpoint) {
        throw new PluginError('UPLOAD_FAILED', '123 网盘未返回上传凭据，请稍后重试');
      }
      await s3Multipart(
        {
          endpoint: plan.endpoint,
          bucket: plan.bucket,
          objectKey: plan.key,
          accessKey: plan.accessKeyId,
          secretKey: plan.secretAccessKey,
          securityToken: plan.sessionToken,
          region: '123pan'
        },
        { path: source.path, local: source.local, size, mime: guessMime(name) },
        onProgress,
        signal
      );
      const legacyPath = '/b/api/file/upload_complete';
      const legacy = await request(`${this.host}${legacyPath}`, {
        method: 'POST',
        headers: { ...this.headers(legacyPath), 'Content-Type': 'application/json;charset=UTF-8' },
        body: JSON.stringify({ fileId: Number.parseInt(plan.fileId || '0', 10) || 0 })
      });
      this.ensureOk(parseJson(legacy, '123 网盘'), '合并上传分段');
      return { fileId: plan.fileId, instant: false };
    }

    const count = Math.max(1, Math.ceil(size / PART_SIZE));
    let sent = 0;
    if (count === 1) {
      const url = await this.presignSingle(plan, 1);
      await this.putPart(source, url, 0, size, signal);
      sent = size;
      onProgress?.(sent);
    } else {
      for (let index = 0; index < count; index += 1) {
        if (signal?.aborted) throw new PluginError('CANCELLED', '已取消上传');
        const start = index * PART_SIZE;
        const stop = Math.min(size, start + PART_SIZE);
        const url = await this.presignPart(plan, index + 1);
        await this.putPart(source, url, start, stop, signal);
        sent = stop;
        onProgress?.(sent);
      }
    }

    const completePath = '/b/api/file/upload_complete/v2';
    const completeResponse = await request(`${this.host}${completePath}`, {
      method: 'POST',
      headers: { ...this.headers(completePath), 'Content-Type': 'application/json;charset=UTF-8' },
      body: JSON.stringify({
        StorageNode: plan.storageNode,
        bucket: plan.bucket,
        key: plan.key,
        uploadId: plan.uploadId,
        fileId: Number.parseInt(plan.fileId || '0', 10) || 0,
        fileSize: size,
        isMultipart: count > 1
      })
    });
    const completeData = this.ensureOk(parseJson(completeResponse, '123 网盘'), '合并上传分段');
    const fileId = String(completeData?.file_info?.FileId ?? completeData?.file_info?.fileId ?? plan.fileId);
    return { fileId: fileId === '0' ? undefined : fileId, instant: false };
  }

  private async requestUpload(input: {
    fileName: string;
    size: number;
    etag: string;
    parentFileId: number;
  }): Promise<UploadPlan & { instant: boolean }> {
    const apiPath = '/b/api/file/upload_request';
    const response = await request(`${this.host}${apiPath}`, {
      method: 'POST',
      headers: { ...this.headers(apiPath), 'Content-Type': 'application/json;charset=UTF-8' },
      body: JSON.stringify({
        driveId: 0,
        duplicate: 1,
        etag: input.etag,
        fileName: input.fileName,
        parentFileId: input.parentFileId,
        size: input.size,
        type: 0
      })
    });
    const data = this.ensureOk(parseJson(response, '123 网盘'), '创建上传任务');
    const fileId = String(data?.Info?.FileId ?? data?.FileId ?? data?.fileId ?? '');
    const validFileId = fileId && fileId !== '0' ? fileId : '';
    if (!validFileId) throw new PluginError('PAN_ERROR', '123 网盘未返回上传文件标识');
    const instant = data?.Reuse === true;
    return {
      instant,
      fileId: validFileId,
      key: String(data?.Key ?? ''),
      bucket: String(data?.Bucket ?? ''),
      uploadId: String(data?.UploadId ?? ''),
      storageNode: data?.StorageNode ?? null,
      presigned: Boolean(data?.UploadId),
      accessKeyId: String(data?.AccessKeyId ?? ''),
      secretAccessKey: String(data?.SecretAccessKey ?? ''),
      sessionToken: String(data?.SessionToken ?? ''),
      endpoint: String(data?.EndPoint ?? '')
    };
  }

  private async presignSingle(plan: UploadPlan, partNumber: number): Promise<string> {
    const apiPath = '/b/api/file/s3_upload_object/auth';
    const response = await request(`${this.host}${apiPath}`, {
      method: 'POST',
      headers: { ...this.headers(apiPath), 'Content-Type': 'application/json;charset=UTF-8' },
      body: JSON.stringify({
        StorageNode: plan.storageNode,
        bucket: plan.bucket,
        key: plan.key,
        uploadId: plan.uploadId,
        partNumberStart: partNumber,
        partNumberEnd: partNumber + 1
      })
    });
    const data = this.ensureOk(parseJson(response, '123 网盘'), '获取上传地址');
    const url = data?.presignedUrls?.[String(partNumber)] ?? data?.presignedUrls?.[partNumber];
    if (!url) throw new PluginError('UPLOAD_FAILED', '123 网盘未返回分片上传地址');
    return String(url);
  }

  private async presignPart(plan: UploadPlan, partNumber: number): Promise<string> {
    const apiPath = '/b/api/file/s3_repare_upload_parts_batch';
    const response = await request(`${this.host}${apiPath}`, {
      method: 'POST',
      headers: { ...this.headers(apiPath), 'Content-Type': 'application/json;charset=UTF-8' },
      body: JSON.stringify({
        StorageNode: plan.storageNode,
        bucket: plan.bucket,
        key: plan.key,
        uploadId: plan.uploadId,
        partNumberStart: partNumber,
        partNumberEnd: partNumber + 1
      })
    });
    const data = this.ensureOk(parseJson(response, '123 网盘'), '获取分片上传地址');
    const url = data?.presignedUrls?.[String(partNumber)] ?? data?.presignedUrls?.[partNumber];
    if (!url) throw new PluginError('UPLOAD_FAILED', '123 网盘未返回分片上传地址');
    return String(url);
  }

  private async putPart(
    source: { path: string; local: boolean },
    url: string,
    start: number,
    stop: number,
    signal?: AbortSignal
  ): Promise<void> {
    void signal;
    const response = await sendRange(source, { url, method: 'PUT', headers: {}, start, stop });
    if (response.status < 200 || response.status >= 300) {
      throw new PluginError('UPLOAD_FAILED', `上传失败（HTTP ${response.status}）`);
    }
  }

  /**
   * 账号密码登录。
   *
   * 三点容易踩：登录走 user.123pan.cn（与个人盘 API 不同域）；成功判定是 `code == 200`；
   * 密码按原值提交（trim 会误伤密码里带空格的用户），只有账号才 trim。
   */
  async loginWithPassword(
    passport: string,
    password: string
  ): Promise<{ token: string; nickname: string }> {
    const account = passport.trim();
    if (!account || !password) {
      throw new PluginError('PARAM_INVALID', '请输入账号和密码');
    }
    const response = await request('https://user.123pan.cn/api/user/sign_in', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        platform: 'web',
        'app-version': '132',
        loginuuid: this.deviceUuid,
        Origin: 'https://user.123pan.cn',
        Referer: 'https://user.123pan.cn/',
        'User-Agent': UA_CHROME
      },
      body: JSON.stringify({ passport: account, password, remember: false })
    });
    const json = parseJson(response, '123 网盘登录');
    const code = Number(json?.code ?? -1);
    if (code !== 200) {
      throw new PluginError('LOGIN_FAILED', describeLoginFailure(response.status, code, String(json?.message ?? '')));
    }
    const token = String(json?.data?.token ?? '');
    if (!token) throw new PluginError('LOGIN_FAILED', '123 网盘登录未返回令牌');
    this.token = token;
    const nickname = await this.fetchNickname();
    return { token, nickname };
  }

  /** 成功登录后取昵称与空间；取不到不影响登录本身。 */
  private async fetchNickname(): Promise<string> {
    try {
      const apiPath = '/b/api/user/info';
      const response = await request(`${this.host}${apiPath}`, { headers: this.headers(apiPath) });
      const json = parseJson(response, '123 网盘');
      return String(json?.data?.Nickname ?? '');
    } catch {
      return '';
    }
  }

  // ---------- 写操作 ----------

  private requireLogin(): void {
    if (!this.token) throw new PluginError('NO_ACCOUNT', '请先在设置页填写 123 网盘令牌');
  }

  private async post(apiPath: string, body: Record<string, unknown>, action: string): Promise<any> {
    const response = await request(`${this.host}${apiPath}`, {
      method: 'POST',
      headers: { ...this.headers(apiPath), 'Content-Type': 'application/json;charset=UTF-8' },
      body: JSON.stringify(body)
    });
    return this.ensureOk(parseJson(response, '123 网盘'), action);
  }

  /** 新建文件夹：123 没有独立建目录端点，复用上传预创建的 `type=1`。 */
  async mkdir(parentId: string, name: string): Promise<string> {
    this.requireLogin();
    const data = await this.post(
      '/b/api/file/upload_request',
      {
        driveId: 0,
        parentFileId: Number.parseInt(parentId || '0', 10) || 0,
        fileName: name,
        size: 0,
        type: 1,
        etag: '',
        duplicate: 1,
        NotReuse: true,
        RequestSource: null
      },
      '创建文件夹'
    );
    return String(data?.Info?.FileId ?? data?.FileId ?? data?.fileId ?? '');
  }

  /** 重命名。 */
  async rename(itemId: string, newName: string): Promise<void> {
    this.requireLogin();
    await this.post(
      '/b/api/file/rename',
      {
        driveId: 0,
        fileId: Number.parseInt(itemId, 10) || 0,
        fileName: newName,
        duplicate: 1,
        event: 'fileRename',
        operatePlace: 'right',
        RequestSource: null
      },
      '重命名'
    );
  }

  /** 移动。 */
  async move(itemIds: string[], destParentId: string): Promise<void> {
    this.requireLogin();
    await this.post(
      '/b/api/file/mod_pid',
      {
        fileIdList: itemIds.map((id) => ({ FileId: Number.parseInt(id, 10) || 0 })),
        parentFileId: Number.parseInt(destParentId || '0', 10) || 0,
        event: 'fileMove',
        operatePlace: 1,
        RequestSource: null
      },
      '移动'
    );
  }

  /**
   * 删除：进回收站而不是直接抹除。
   * `fileTrashInfoList` 每项要求完整的文件元数据，缺 S3KeyFlag/Etag 会被拒。
   */
  async remove(items: DriveItem[]): Promise<void> {
    this.requireLogin();
    await this.post(
      '/b/api/file/trash',
      {
        driveId: 0,
        fileTrashInfoList: items.map((item) => {
          const [s3KeyFlag, etag] = (item.token ?? '').split('|');
          return {
            FileId: Number.parseInt(item.id, 10) || 0,
            FileName: item.name,
            Type: item.isDir ? 1 : 0,
            Size: item.size,
            S3KeyFlag: s3KeyFlag ?? '',
            Etag: etag ?? ''
          };
        }),
        operation: true,
        event: 'intoRecycle',
        operatePlace: 1,
        safeBox: false
      },
      '删除'
    );
  }

  /**
   * 创建分享。`expiration` 是 ISO 绝对时间，不是天数。
   * 单个文件时 `fileIdList` 是标量，多个时才是数组——平台两种形态都见过，按数量区分。
   */
  async createShare(items: DriveItem[], options: ShareOptions = {}): Promise<ShareResult> {
    this.requireLogin();
    const days = options.expireDays ?? 0;
    const expiration = days > 0 ? isoAt(days) : '2099-12-12T08:00:00+08:00';
    const passcode = options.passcode ?? '';
    const itemIds = items.map((item) => item.id);
    const numeric = itemIds.map((id) => Number.parseInt(id, 10) || 0);
    const data = await this.post(
      '/b/api/share/create',
      {
        driveId: 0,
        expiration,
        fileIdList: numeric.length === 1 ? numeric[0] : numeric,
        shareName: options.title || '分享文件',
        event: 'shareCreate',
        fileNum: itemIds.length,
        shareModality: 4,
        trafficLimitSwitch: 1,
        trafficLimit: 0,
        trafficSwitch: 1,
        fillPwdSwitch: 0,
        ...(passcode ? { sharePwd: passcode } : {})
      },
      '创建分享'
    );
    const shareKey = String(data?.ShareKey ?? '');
    if (!shareKey) throw new PluginError('PAN_ERROR', '123 网盘未返回 ShareKey');
    const list = data?.shareLinkList?.list?.[0] ?? data?.shareLinkList?.standBy ?? '';
    return {
      shareId: shareKey,
      url: String(list) || `https://www.123pan.com/s/${shareKey}`,
      passcode
    };
  }

  /**
   * 转存分享到自己网盘。
   *
   * 走的是 mshare 子域的 copy/save：子域数字取自条目 S3KeyFlag 的 `-` 前缀，
   * 不是分享码，也不走本客户端的 auth-key 签名体系。语义是分享转存，不是网盘内复制。
   */
  async transfer(
    shareId: string,
    password: string,
    items: DriveItem[],
    targetParentId: string
  ): Promise<void> {
    this.requireLogin();
    if (items.length === 0) throw new PluginError('PARAM_INVALID', '没有要转存的条目');
    const hostOf = (id: string) => {
      const s3KeyFlag = id.split('|')[0] ?? '';
      const sub = s3KeyFlag.split('-')[0] ?? '';
      if (!sub) {
        throw new PluginError('PAN_ERROR', '无法识别分享 ID（条目缺少 S3KeyFlag）');
      }
      return `https://${sub}.mshare.123pan.cn`;
    };
    const host = hostOf(items[0].token ?? '');
    const toParent = Number.parseInt(targetParentId || '0', 10) || 0;
    const fileList = items.map((item) => {
      const [s3KeyFlag, etag, storageNode] = (item.token ?? '').split('|');
      const fileId = Number.parseInt(item.id, 10) || 0;
      // 平台同时接受两种大小写，参考实现两套都发，这里保持一致。
      return {
        fileID: fileId,
        fileId,
        size: item.size,
        etag: etag ?? '',
        type: item.isDir ? 1 : 0,
        parentFileID: toParent,
        parentFileId: toParent,
        fileName: item.name,
        driveID: 0,
        driveId: 0,
        s3keyFlag: s3KeyFlag ?? '',
        S3KeyFlag: s3KeyFlag ?? '',
        StorageNode: storageNode ?? ''
      };
    });
    const auth = this.token.startsWith('Bearer ') ? this.token : `Bearer ${this.token}`;
    const savePath = '/b/api/restful/goapi/v1/file/copy/save';
    const response = await request(`${host}${savePath}`, {
      method: 'POST',
      headers: {
        Authorization: auth,
        loginuuid: this.deviceUuid,
        platform: 'web',
        'Content-Type': 'application/json;charset=UTF-8',
        'User-Agent': UA_123_DART
      },
      body: JSON.stringify({
        fileList,
        shareKey: shareId,
        // 无提取码也必须发空串，不能省略也不能用 null。
        sharePwd: password || '',
        currentLevel: 1,
        superAdmin: null
      })
    });
    const data = this.ensureOk(parseJson(response, '123 网盘'), '转存');
    const taskId = String(data?.taskID ?? data?.taskId ?? '');
    if (!taskId) return;

    for (let attempt = 0; attempt < 15; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const poll = await request(
        `${host}/b/api/restful/goapi/v1/file/copy/save/get?taskID=${encodeURIComponent(taskId)}`,
        {
          headers: {
            Authorization: auth,
            loginuuid: this.deviceUuid,
            platform: 'web',
            'User-Agent': UA_123_DART
          }
        }
      );
      const json = parseJson<any>(poll, '123 网盘');
      const code = Number(json?.code ?? -1);
      if (code !== 0) {
        const message = String(json?.message ?? '');
        if (message) throw new PluginError('PAN_ERROR', `123 网盘转存失败：${message}`);
        continue;
      }
      const result = json?.data;
      if (!result) continue;
      const status = Number(result.status ?? -1);
      const state = String(result.state ?? '').toLowerCase();
      const done =
        result.finished === true ||
        status === 2 ||
        status === 3 ||
        ['success', 'done', '2'].includes(state) ||
        result.fileId !== undefined ||
        result.FileId !== undefined ||
        result.newFileId !== undefined;
      if (done) return;
    }
    throw new PluginError('PAN_ERROR', '123 网盘等待转存完成超时');
  }
}

/** 把「从现在起 N 天」写成 123 要求的形式：ISO 绝对时间带 +08:00。 */
function isoAt(days: number): string {
  const target = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  const pad = (value: number) => String(value).padStart(2, '0');
  const offsetMinutes = -target.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  return (
    `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}` +
    `T${pad(target.getHours())}:${pad(target.getMinutes())}:${pad(target.getSeconds())}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

/** 把登录失败翻译成一句可读提示；不透传服务端原文，避免回显账号。 */
function describeLoginFailure(httpStatus: number, code: number, serverMessage: string): string {
  const text = serverMessage.toLowerCase();
  if (httpStatus === 429 || code === 429 || /频繁|频率|次数|稍后/.test(text)) {
    return '123 登录请求过于频繁，请稍后重试';
  }
  if (httpStatus >= 300 && httpStatus < 400) {
    return '123 登录接口发生变化，请稍后重试';
  }
  if (httpStatus >= 500) {
    return '123 登录服务暂时不可用，请稍后重试';
  }
  if (/验证码|滑块|安全验证|验证失败|captcha|verify/.test(text)) {
    return '123 要求额外安全验证，请改用粘贴令牌的方式登录';
  }
  if (/冻结|封禁|限制/.test(text)) {
    return '123 账号暂时不可登录，请先在官方客户端检查账号状态';
  }
  return '123 登录失败，请检查账号和密码后重试';
}
