/**
 * 蓝奏云优享版客户端。
 *
 * 与蓝奏云完全不是一套协议：这里是标准 JSON API，
 * 鉴权靠 URL query 上的 `appToken` + `uuid`，取链参数要用 AES-128-ECB 加密。
 */

import { createCipheriv, createHash } from 'node:crypto';
import { request, parseJson } from './http';
import { UA_CHROME } from './user-agents';
import { buildQuery, sleep } from '../core/format';
import { hashFile } from '../core/files';
import { PluginError } from '../core/errors';
import type { DriveItem, DownloadTarget } from './types';

const APIS = 'https://apis.ilanzou.com';
const APIX = 'https://apix.ilanzou.com';
const WEB = 'https://www.ilanzou.com';
const AES_KEY = 'lanZouY-disk-app';
const PAGE_SIZE = 60;

function md5Hex(value: string): string {
  return createHash('md5').update(value, 'utf8').digest('hex');
}

/** AES-128-ECB + PKCS7，输出小写 hex；用于 timestamp 与取链参数。 */
export function encryptTimestamp(plain: string): string {
  const cipher = createCipheriv('aes-128-ecb', Buffer.from(AES_KEY, 'utf8'), null);
  return Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]).toString('hex');
}

/**
 * 凭据可以是 `{"appToken":"..","uuid":".."}`，也可以是一串 appToken。
 * 没有 uuid 时用 appToken 的 md5 前 16 位，和参考实现保持一致。
 */
export function parseCredential(raw: string): { appToken: string; uuid: string } {
  const trimmed = raw.trim().replace(/^Bearer\s+/i, '');
  if (trimmed.startsWith('{')) {
    try {
      const json = JSON.parse(trimmed) as Record<string, string>;
      const appToken = json.appToken ?? json.token ?? json.accessToken ?? '';
      if (appToken) {
        return { appToken, uuid: json.uuid || md5Hex(appToken).slice(0, 16) };
      }
    } catch {
      // 不是 JSON 按裸串处理。
    }
  }
  return { appToken: trimmed, uuid: md5Hex(trimmed).slice(0, 16) };
}

/** 与参考实现一致的浏览器式请求头；该站 WAF 对裸客户端会返回空列表。 */
function commonHeaders(): Record<string, string> {
  return {
    'User-Agent': UA_CHROME,
    Origin: WEB,
    Referer: `${WEB}/`,
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9',
    'sec-ch-ua': '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': '"Windows"',
    'sec-fetch-dest': 'empty',
    'sec-fetch-mode': 'cors',
    'sec-fetch-site': 'same-site'
  };
}

export class ILanzouClient {
  private credential: { appToken: string; uuid: string };
  private apis = APIS;
  private apix = APIX;

  constructor(raw: string) {
    this.credential = parseCredential(raw);
  }

  get updatedCredential(): string {
    if (!this.credential.appToken) return '';
    return JSON.stringify({ appToken: this.credential.appToken, uuid: this.credential.uuid });
  }

  /** @internal 仅测试使用。 */
  __setHost(apis: string, apix: string): void {
    this.apis = apis;
    this.apix = apix;
  }

  private ensureLogin(): void {
    if (!this.credential.appToken) {
      throw new PluginError('NO_ACCOUNT', '请先在设置页填写蓝奏优享版的 appToken');
    }
  }

  /** 公共 query：uuid / devCode / devModel / timestamp 缺一不可。 */
  private commonQuery(devModel: string, extra: Record<string, string | number> = {}): string {
    return buildQuery({
      uuid: this.credential.uuid,
      devType: 6,
      devCode: this.credential.uuid,
      devModel,
      devVersion: 125,
      appVersion: '',
      timestamp: encryptTimestamp(String(Date.now())),
      extra: 2,
      ...extra
    });
  }

  private checkCode(json: any, action: string): any {
    const raw = json?.code;
    // 缺 code 说明响应不是接口约定的结构（例如命中了错误页），不能当成功。
    if (raw === undefined || raw === null) {
      throw new PluginError('PAN_ERROR', `蓝奏优享${action}返回了意外响应`);
    }
    const code = Number(raw);
    if (code === 200 || code === 0) return json;
    throw new PluginError('PAN_ERROR', `蓝奏优享${action}失败（${code}）：${json?.msg ?? ''}`);
  }

  /** 校验登录态：/proved/user/account/map。 */
  async verify(): Promise<{ nickname: string }> {
    this.ensureLogin();
    const query = buildQuery({
      uuid: this.credential.uuid,
      devType: 6,
      devCode: this.credential.uuid,
      devModel: 'chrome',
      devVersion: 125,
      appVersion: '',
      timestamp: encryptTimestamp(String(Date.now())),
      appToken: this.credential.appToken.replace(/%3A/gi, ':'),
      extra: 2
    });
    const response = await request(`${this.apis}/proved/user/account/map?${query}`, {
      headers: commonHeaders()
    });
    if (response.status < 200 || response.status >= 300) {
      throw new PluginError('NEED_LOGIN', '蓝奏优享登录态无效，请重新获取 appToken');
    }
    const json = parseJson(response, '蓝奏优享');
    const nickname = String(json?.data?.nickName ?? json?.data?.nickname ?? json?.data?.account ?? '');
    return { nickname };
  }

  /** 分享解析：匿名，靠 shareId + timestamp。 */
  async resolveShare(
    shareId: string,
    password: string,
    parentId = '0'
  ): Promise<{ title: string; items: DriveItem[] }> {
    const items: DriveItem[] = [];
    for (let offset = 1; offset < 1000; offset += 1) {
      const extra: Record<string, string | number> = { shareId, offset, limit: PAGE_SIZE };
      // 子目录用 folderId，根目录不传该参数。
      if (parentId && parentId !== '0') extra.folderId = parentId.replace(/^d:/, '');
      const query = this.commonQuery('Chrome', extra);
      const response = await request(`${this.apix}/unproved/share/list?${query}`, {
        headers: {
          ...commonHeaders(),
          Referer: `${WEB}/s/${shareId}`
        }
      });
      const json = this.checkCode(parseJson(response, '蓝奏优享'), '分享解析');
      const list: any[] = json?.list ?? [];
      for (const entry of list) {
        const isDir = Number(entry.fileType) === 2;
        const id = isDir ? `d:${entry.folderId}` : `f:${entry.fileId}`;
        const name = String(isDir ? entry.folderName : entry.fileName);
        // 列表里的 fileSize 单位是 KiB。
        const size = isDir ? 0 : Math.round(Number(entry.fileSize ?? 0) * 1024);
        if (!id || id.endsWith(':undefined')) continue;
        items.push({
          id,
          name,
          size,
          isDir,
          token: password,
          shareId,
          shareToken: this.credential.uuid,
          parentId: '0'
        });
      }
      const totalPage = Number(json?.totalPage ?? 0);
      if (list.length < PAGE_SIZE || (totalPage > 0 && offset >= totalPage)) break;
      offset += 1;
    }
    return { title: '', items };
  }

  /** 个人盘列目录：同一个接口按 folderId 进子目录。 */
  async listDir(parentId = '0', keyword = ''): Promise<DriveItem[]> {
    this.ensureLogin();
    const folderId = parentId && parentId !== '0' ? parentId.replace(/^d:/, '') : '0';
    const items: DriveItem[] = [];
    for (let offset = 1; offset < 1000; offset += 1) {
      const query = this.commonQuery('chrome', {
        appToken: this.credential.appToken,
        folderId,
        offset,
        limit: PAGE_SIZE
      });
      const response = await request(`${this.apis}/proved/record/file/list?${query}`, {
        headers: commonHeaders()
      });
      const json = this.checkCode(parseJson(response, '蓝奏优享'), '读取目录');
      const list: any[] = json?.list ?? [];
      for (const entry of list) {
        const isDir = Number(entry.fileType) === 2;
        const name = String(isDir ? entry.folderName : entry.fileName);
        if (keyword && !name.toLowerCase().includes(keyword.toLowerCase())) continue;
        items.push({
          id: isDir ? `d:${entry.folderId}` : `f:${entry.fileId}`,
          name,
          size: isDir ? 0 : Math.round(Number(entry.fileSize ?? 0) * 1024),
          isDir,
          parentId
        });
      }
      const totalPage = Number(json?.totalPage ?? 0);
      if (list.length < PAGE_SIZE || (totalPage > 0 && offset >= totalPage)) break;
    }
    return items;
  }

  /** 取下载直链：downloadId / auth 都要 AES 加密，响应再跟一次跳转。 */
  async downloadUrl(item: DriveItem): Promise<DownloadTarget> {
    const rawId = item.id.replace(/^f:/, '').replace(/^d:/, '');
    const now = Date.now();
    const query = buildQuery({
      downloadId: encryptTimestamp(`${rawId}|`),
      enable: 1,
      devType: 6,
      uuid: item.shareToken ?? this.credential.uuid,
      timestamp: encryptTimestamp(String(now)),
      auth: encryptTimestamp(`${rawId}|${now}`),
      shareId: item.shareId ?? ''
    });
    const response = await request(`${this.apix}/unproved/file/redirect?${query}`, {
      headers: { 'User-Agent': UA_CHROME, Referer: `${WEB}/` },
      maxRedirects: 5
    });
    // 直链可能直接是重定向终点，也可能是 JSON 里给的地址。
    if (response.status < 300 || response.status >= 400) {
      const text = response.body.toString('utf8').trim();
      if (text.startsWith('{')) {
        const json = parseJson(response, '蓝奏优享');
        const url = String(
          json?.data?.downloadUrl ?? json?.data?.url ?? json?.downloadUrl ?? json?.url ?? ''
        );
        if (url) {
          return { url, headers: { 'User-Agent': UA_CHROME, Referer: `${WEB}/` } };
        }
      }
    }
    const location = String(response.headers.location ?? '');
    const url = location || response.body.toString('utf8').trim();
    if (!/^https?:\/\//i.test(url)) {
      throw new PluginError('PAN_ERROR', '蓝奏优享未返回有效下载地址');
    }
    return { url, headers: { 'User-Agent': UA_CHROME, Referer: `${WEB}/` } };
  }

  /** 上传：取七牛上传凭证 → 一次性表单直传（token 为 `-1` 表示秒传）。 */
  async upload(
    parentId: string,
    name: string,
    size: number,
    source: { path: string; local: boolean },
    onProgress?: (sent: number) => void,
    signal?: AbortSignal
  ): Promise<{ fileId?: string; instant: boolean }> {
    this.ensureLogin();
    if (size <= 0) throw new PluginError('EMPTY_FILE', '蓝奏优享不支持上传空文件');

    const folderId = parentId && parentId !== '0' ? parentId.replace(/^d:/, '') : '-1';
    const digests = await hashFile(source.path, source.local);
    const query = this.commonQuery('chrome', { appToken: this.credential.appToken });
    const response = await request(`${this.apis}/proved/7n/getUpToken?${query}`, {
      method: 'POST',
      headers: { ...commonHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileId: '',
        fileName: name,
        fileSize: Math.max(1, Math.ceil(size / 1024)),
        folderId,
        md5: digests.md5,
        type: 1
      })
    });
    const json = this.checkCode(parseJson(response, '蓝奏优享'), '获取上传凭证');
    const upToken = String(json?.data?.upToken ?? json?.upToken ?? '');
    if (upToken === '-1') {
      onProgress?.(size);
      return { instant: true };
    }
    if (!upToken) throw new PluginError('UPLOAD_FAILED', '蓝奏优享未返回上传凭证');

    const { postFormFile } = await import('./exec');
    const now = new Date();
    const pad = (value: number) => String(value).padStart(2, '0');
    const key =
      `disk/${now.getFullYear()}/${pad(now.getMonth() + 1)}/${pad(now.getDate())}/` +
      `${this.credential.uuid}/${now.getTime()}.rar`;
    const uploaded = await postFormFile(
      source,
      'https://upload.qiniup.com/',
      [
        ['token', upToken],
        ['key', key],
        ['fname', name]
      ],
      name,
      size,
      signal
    );
    if (uploaded.status >= 300) {
      throw new PluginError('UPLOAD_FAILED', `蓝奏优享七牛上传失败（HTTP ${uploaded.status}）`);
    }
    onProgress?.(size);
    return { fileId: key || undefined, instant: false };
  }

  // ---------- 写操作 ----------

  /** 统一发一个带签名的 JSON 请求。 */
  private async post(path: string, body: Record<string, unknown>, action: string): Promise<any> {
    const query = this.commonQuery('chrome', { appToken: this.credential.appToken });
    const response = await request(`${this.apis}${path}?${query}`, {
      method: 'POST',
      headers: {
        ...commonHeaders(),
        'Content-Type': 'application/json; charset=utf-8'
      },
      body: JSON.stringify(body)
    });
    if (response.status === 401) {
      throw new PluginError('NEED_LOGIN', '蓝奏优享登录态已失效，请重新获取 appToken');
    }
    return this.checkCode(parseJson(response, '蓝奏优享'), action);
  }

  /** 新建文件夹。新目录 id 在顶层 list 数组里，不在 data 下。 */
  async mkdir(parentId: string, name: string): Promise<string> {
    this.ensureLogin();
    const json = await this.post(
      '/proved/file/folder/save',
      { folderDesc: '', folderId: parentId || '0', folderName: name },
      '创建文件夹'
    );
    const entry = json?.list?.[0];
    const id = String(entry?.id ?? '');
    if (!id || id === '0') {
      throw new PluginError('PAN_ERROR', '蓝奏优享未返回新文件夹信息，请刷新确认');
    }
    return id;
  }

  /** 重命名：文件夹与文件是两个端点。 */
  async rename(itemId: string, newName: string, isDir = false): Promise<void> {
    this.ensureLogin();
    if (isDir) {
      await this.post(
        '/proved/file/folder/edit',
        { folderDesc: '', folderId: itemId, folderName: newName },
        '重命名文件夹'
      );
      return;
    }
    await this.post(
      '/proved/file/edit',
      { fileDesc: '', fileId: itemId, fileName: newName },
      '重命名文件'
    );
  }

  /** 移动：文件夹与文件合并到同一端点，id 是逗号连接的字符串。 */
  async move(itemIds: string[], destParentId: string, fileIds: string[] = []): Promise<void> {
    this.ensureLogin();
    await this.post(
      '/proved/file/folder/move',
      {
        folderIds: itemIds.join(','),
        fileIds: fileIds.join(','),
        targetId: destParentId || '0'
      },
      '移动'
    );
  }

  /** 删除：文件夹与文件合并，`status` 固定 0。 */
  async remove(items: DriveItem[]): Promise<void> {
    this.ensureLogin();
    const folderIds = items.filter((item) => item.isDir).map((item) => item.id);
    const fileIds = items.filter((item) => !item.isDir).map((item) => item.id);
    await this.post(
      '/proved/file/delete',
      { folderIds: folderIds.join(','), fileIds: fileIds.join(','), status: 0 },
      '删除'
    );
  }

  /**
   * 转存别人分享到自己盘。
   * 名字里带 `target*` 的字段是分享内的源，`folderId` 才是自己的目标目录。
   */
  async transfer(
    shareId: string,
    _password: string,
    items: DriveItem[],
    targetParentId: string
  ): Promise<void> {
    this.ensureLogin();
    if (items.length === 0) throw new PluginError('PARAM_INVALID', '没有要转存的条目');
    const folderIds = items.filter((item) => item.isDir).map((item) => item.id);
    const fileIds = items.filter((item) => !item.isDir).map((item) => item.id);
    const json = await this.post(
      '/proved/file/transfer',
      {
        targetFileId: fileIds.join(','),
        targetFolderId: folderIds.join(','),
        folderId: targetParentId || '0',
        shareId
      },
      '转存'
    );

    const transferKey = String(
      json?.data?.transferKey ?? json?.map?.transferKey ?? json?.transferKey ?? ''
    );
    // transferKey 为空说明已经同步完成，不需要轮询。
    if (!transferKey) return;

    for (let attempt = 0; attempt < 30; attempt += 1) {
      await sleep(500);
      const query = this.commonQuery('chrome', {
        appToken: this.credential.appToken,
        transferKey
      });
      const response = await request(`${this.apis}/proved/file/transfer/num?${query}`, {
        headers: commonHeaders()
      });
      const progress = this.checkCode(parseJson(response, '蓝奏优享'), '查询转存进度');
      if (Number(progress?.map?.num ?? 0) === 1) return;
    }
    throw new PluginError('PAN_ERROR', '蓝奏优享等待转存完成超时');
  }
}
