/**
 * 139 网盘（和彩云）客户端。
 *
 * 两个 host 两套鉴权，不能混用：
 * - `share-kd-njs.yun.139.com`：分享流程，请求体 AES-CBC 加密，移动端 UA；
 * - `personal-kd-njs.yun.139.com`：个人盘，明文 JSON + Authorization + mcloud-sign。
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { request, parseJson, type HttpResponse } from './http';
import { PluginError } from '../core/errors';
import { sleep } from '../core/format';
import { sendRange } from './exec';
import type { DriveItem, DownloadTarget, ShareOptions, ShareResult } from './types';

const SHARE_HOST = 'https://share-kd-njs.yun.139.com';
const PERSONAL_HOST = 'https://personal-kd-njs.yun.139.com';
/** 分享接口的固定 16 字节密钥。 */
const SHARE_KEY = Buffer.from('PVGDwmcvfs1uV3d1', 'utf8');
const UA_MOBILE =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const UA_PC =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const PART_SIZE = 100 * 1024 * 1024;

function md5Hex(value: string): string {
  return createHash('md5').update(value, 'utf8').digest('hex');
}

/** AES-CBC + PKCS7，输出 `base64(IV || ciphertext)`。 */
function encryptBody(plain: string, key: Buffer): string {
  const iv = randomBytes(16);
  const cipher = createCipheriv(`aes-${key.length * 8}-cbc`, key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, encrypted]).toString('base64');
}

/** 解密响应：可能是密文，也可能被网关明文透传（以 `{` 开头时直接用）。 */
function decryptBody(raw: string, key: Buffer): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) return trimmed;
  const data: Buffer = Buffer.from(trimmed, 'base64');
  if (data.length < 32 || (data.length - 16) % 16 !== 0) {
    throw new PluginError('PAN_ERROR', '139 响应密文长度异常');
  }
  const decipher = createDecipheriv(`aes-${key.length * 8}-cbc`, key, data.subarray(0, 16));
  let plain: Buffer = Buffer.concat([decipher.update(data.subarray(16)), decipher.final()]);
  // 部分响应还套了一层 gzip。
  if (plain.length > 2 && plain[0] === 0x1f && plain[1] === 0x8b) {
    plain = gunzipSync(plain);
  }
  return plain.toString('utf8');
}

/** 139 的百分号编码：空格用 %20，`!'()*` 不编码。 */
function encode139(value: string): string {
  return encodeURIComponent(value)
    .replace(/%20/g, '%20')
    .replace(/%21/g, '!')
    .replace(/%27/g, "'")
    .replace(/%28/g, '(')
    .replace(/%29/g, ')')
    .replace(/%2A/g, '*');
}

/**
 * mcloud-sign：对**明文** body 计算。
 * 先百分号编码，再把字符按 ASCII 升序排序，base64 后取 md5 双拼，最后转大写。
 */
export function mcloudSign(plain: string): string {
  const encoded = encode139(plain);
  const sorted = encoded.split('').sort((a, b) => a.charCodeAt(0) - b.charCodeAt(0)).join('');
  const base64 = Buffer.from(sorted, 'utf8').toString('base64');
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  const ts =
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
    `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  const pool = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const random = Array.from({ length: 16 }, () => pool[Math.floor(Math.random() * pool.length)]).join('');
  const sign = (md5Hex(md5Hex(base64) + md5Hex(`${ts}:${random}`)) as string).toUpperCase();
  return `${ts},${random},${sign}`;
}

/** Cookie 里的 authorization 可能被 URL 编码，先解码再用。 */
function authorizationOf(cookie: string): string {
  const trimmed = cookie.trim();
  if (/^Basic\s/i.test(trimmed)) return trimmed;
  const match = /(?:^|;\s*)authorization=([^;]+)/i.exec(cookie);
  if (match) {
    const value = match[1].trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  const token = /(?:^|;\s*)auth_token=([^;]+)/i.exec(cookie)?.[1]?.trim() ?? '';
  if (token) {
    let account = '';
    const encrypted = /(?:^|;\s*)orches-i-account-encrypt=([^;]+)/i.exec(cookie)?.[1]?.trim();
    if (encrypted) {
      try {
        account = Buffer.from(decodeURIComponent(encrypted), 'base64').toString('utf8').trim();
      } catch {
        account = '';
      }
    }
    if (!account) {
      account = /(?:^|;\s*)login_usernumber=([^;]+)/i.exec(cookie)?.[1]?.trim() ?? '';
    }
    if (account) {
      return `Basic ${Buffer.from(`pc:${account}:${token}`, 'utf8').toString('base64')}`;
    }
  }
  return trimmed;
}

/** 分享取链要传完整手机号，从 Cookie 里解出来。 */
function accountOf(cookie: string): string {
  const encrypted = /(?:^|;\s*)orches-i-account-encrypt=([^;]+)/i.exec(cookie)?.[1]?.trim();
  if (encrypted) {
    try {
      const value = Buffer.from(decodeURIComponent(encrypted), 'base64').toString('utf8').trim();
      if (value) return value;
    } catch {
      // 解码失败继续用后面的兜底。
    }
  }
  return /(?:^|;\s*)login_usernumber=([^;]+)/i.exec(cookie)?.[1]?.trim() ?? '';
}

const SHARE_HEADERS = {
  'Content-Type': 'application/json;charset=UTF-8',
  'hcy-cool-flag': '1',
  'x-deviceinfo': '||3|12.27.0|||||chrome 150.0.0.0|360X444|zh-cn|||',
  'x-huawei-channelsrc': '10245500',
  'x-mm-source': '0002',
  'User-Agent': UA_MOBILE,
  Origin: 'https://yun.139.com',
  Referer: 'https://yun.139.com/',
  Accept: 'application/json, text/plain, */*'
};

export class C139Client {
  private cookie: string;
  private shareBase = SHARE_HOST;
  private personalBase = PERSONAL_HOST;

  constructor(credential: string) {
    this.cookie = credential;
  }

  get updatedCredential(): string {
    return this.cookie;
  }

  /** @internal 仅测试使用。 */
  __setHost(share: string, personal: string): void {
    this.shareBase = share;
    this.personalBase = personal;
  }

  private ensureLogin(): void {
    if (!authorizationOf(this.cookie)) {
      throw new PluginError('NO_ACCOUNT', '请先在设置页填写 139 网盘 Cookie（需含 authorization 或 auth_token）');
    }
  }

  private async shareCall(
    path: string,
    payload: Record<string, unknown>,
    withSign: boolean
  ): Promise<any> {
    const plain = JSON.stringify(payload);
    const encrypted = encryptBody(plain, SHARE_KEY);
    const headers: Record<string, string> = {
      ...SHARE_HEADERS,
      ...(withSign ? { 'mcloud-sign': mcloudSign(plain) } : {})
    };
    if (withSign) {
      const auth = authorizationOf(this.cookie);
      if (auth) headers.Authorization = auth;
    }
    const response = await request(`${this.shareBase}${path}`, {
      method: 'POST',
      headers,
      body: encrypted
    });
    const text = decryptBody(response.body.toString('utf8'), SHARE_KEY);
    const json = parseJson({ ...response, body: Buffer.from(text, 'utf8') } as HttpResponse, '139');
    const code = String(json?.resultCode ?? '0');
    if (code !== '0') {
      throw new PluginError('PAN_ERROR', `139 接口失败（${code}）：${json?.desc ?? ''}`);
    }
    return json;
  }

  /** 个人盘请求：明文 JSON + 全套渠道头。 */
  private async personalCall(path: string, payload: Record<string, unknown>): Promise<any> {
    this.ensureLogin();
    const plain = JSON.stringify(payload);
    const response = await request(`${this.personalBase}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json;charset=UTF-8',
        Authorization: authorizationOf(this.cookie),
        'mcloud-sign': mcloudSign(plain),
        'mcloud-version': '7.17.9',
        'mcloud-client': '10701',
        'mcloud-channel': '1000101',
        'mcloud-route': '001',
        'x-yun-module-type': '100',
        'x-yun-api-version': 'v1',
        'x-yun-svc-type': '1',
        'x-SvcType': '1',
        'x-yun-channel-source': '10000034',
        'x-yun-app-channel': '10000034',
        'x-huawei-channelSrc': '10000034',
        caller: 'web',
        'x-inner-ntwk': '2',
        'CMS-DEVICE': 'default',
        'x-m4c-src': '10002',
        'x-m4c-caller': 'PC',
        'X-Deviceinfo': '||9|7.17.9|chrome|116.0.0.0|2cdaf7ada9e353c70eba99092e177991||windows 10||zh-CN|||',
        'x-yun-client-info':
          '||9|7.17.9|chrome|116.0.0.0|2cdaf7ada9e353c70eba99092e177991||windows 10||zh-CN|||dW5kZWZpbmVk||',
        'INNER-HCY-ROUTER-HTTPS': '1',
        'X-Requested-With': 'mark.via',
        'User-Agent': UA_PC,
        Origin: 'https://yun.139.com',
        Referer: 'https://yun.139.com/'
      },
      body: plain
    });
    const json = parseJson(response, '139');
    const code = String(json?.code ?? '0000');
    if (json?.success === false || (code !== '0000' && code !== '0')) {
      throw new PluginError('PAN_ERROR', `139 接口失败（${code}）：${json?.message ?? ''}`);
    }
    return json;
  }

  /** 校验登录态：用个人盘列目录接口（它带全套鉴权头，失败即未登录）。 */
  async verify(): Promise<{ nickname: string }> {
    this.ensureLogin();
    await this.personalCall('/hcy/file/list', {
      pageInfo: { pageSize: 1, pageCursor: null },
      orderBy: 'updated_at',
      orderDirection: 'DESC',
      parentFileId: '/'
    });
    return { nickname: '' };
  }

  /** 分享解析：先匿名取标题与明文提取码，再分页列目录。 */
  async resolveShare(
    shareId: string,
    password: string,
    parentId = 'root'
  ): Promise<{ title: string; items: DriveItem[] }> {
    let passwd = password.trim();
    let title = '';
    if (!passwd) {
      try {
        const general = await this.shareCall(
          '/yun-share/richlifeApp/devapp/IOutLink/getOutLinkGeneral',
          { getOutLinkGeneralReq: { linkID: shareId, isPasswd: 1, account: '' } },
          false
        );
        const entry = general?.data?.getOutLinkGeneralResp?.outLinkGeneral?.[0];
        title = String(entry?.lkName ?? '');
        passwd = String(entry?.passwd ?? '');
      } catch {
        // 取不到是一回事，下面列目录会给出真正的错误。
      }
    }

    const items: DriveItem[] = [];
    let begin = 1;
    for (let page = 0; page < 20; page += 1) {
      const json = await this.shareCall(
        '/yun-share/richlifeApp/devapp/IOutLink/getOutLinkInfoV6',
        {
          getOutLinkInfoReq: {
            account: '',
            linkID: shareId,
            passwd,
            caSrt: 1,
            coSrt: 1,
            srtDr: 0,
            bNum: begin,
            pCaID: parentId || 'root',
            eNum: begin + 199
          }
        },
        false
      );
      // 文件夹与文件分别放在 caLst / coLst，只读一个会漏掉顶层文件夹。
      for (const folder of json?.data?.caLst ?? []) {
        items.push({
          id: String(folder.caID),
          name: String(folder.caName),
          size: 0,
          isDir: true,
          shareId,
          shareToken: passwd,
          parentId: 'root'
        });
      }
      const files: any[] = json?.data?.coLst ?? [];
      for (const file of files) {
        items.push({
          id: String(file.coID),
          name: String(file.coName),
          size: Number(file.coSize ?? 0),
          isDir: Number(file.coType) === 2,
          shareId,
          shareToken: passwd,
          parentId: 'root'
        });
      }
      if (files.length < 200) break;
      begin += 200;
    }
    return { title, items };
  }

  /** 个人盘列目录：游标分页，`null` 即末页。 */
  async listDir(parentId = '/', keyword = ''): Promise<DriveItem[]> {
    const dir = parentId || '/';
    const items: DriveItem[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 20; page += 1) {
      const json = await this.personalCall('/hcy/file/list', {
        pageInfo: { pageSize: 100, pageCursor: cursor },
        orderBy: 'updated_at',
        orderDirection: 'DESC',
        parentFileId: dir
      });
      for (const entry of json?.data?.items ?? []) {
        if (keyword && !String(entry.name).toLowerCase().includes(keyword.toLowerCase())) continue;
        items.push({
          id: String(entry.fileId),
          name: String(entry.name),
          size: Number(entry.size ?? 0),
          isDir: entry.type === 'folder',
          parentId: dir,
          modifyTime: entry.updatedAt ? String(entry.updatedAt) : undefined
        });
      }
      const next = json?.data?.nextPageCursor;
      if (!next || next === cursor) break;
      cursor = String(next);
    }
    return items;
  }

  async downloadUrl(item: DriveItem): Promise<DownloadTarget> {
    const headers = { 'User-Agent': UA_PC, Referer: 'https://yun.139.com/' };

    if (item.shareId) {
      const json = await this.shareCall(
        '/yun-share/richlifeApp/devapp/IOutLink/dlFromOutLinkV3',
        {
          dlFromOutLinkReqV3: {
            account: accountOf(this.cookie),
            linkID: item.shareId,
            coIDLst: { item: [item.id] },
            commonAccountInfo: { account: accountOf(this.cookie), accountType: 1 }
          }
        },
        true
      );
      const url = String(json?.data?.redrUrl ?? '');
      if (!url) throw new PluginError('PAN_ERROR', '139 分享未返回有效直链');
      return { url, headers };
    }

    const json = await this.personalCall('/hcy/file/getDownloadUrl', { fileId: item.id });
    const url = String(json?.data?.url ?? '');
    if (!url) throw new PluginError('PAN_ERROR', '139 网盘取链失败');
    return { url, headers, refreshedCredential: this.cookie || undefined };
  }

  // ---------- 写操作 ----------

  /** 新建文件夹：与上传预创建共用端点，靠 `type` 区分。 */
  async mkdir(parentId: string, name: string): Promise<string> {
    this.ensureLogin();
    const json = await this.personalCall('/hcy/file/create', {
      parentFileId: parentId || '/',
      name,
      description: '',
      type: 'folder',
      fileRenameMode: 'force_rename'
    });
    const fileId = String(json?.data?.fileId ?? '');
    if (!fileId) throw new PluginError('PAN_ERROR', '139 网盘未返回新建目录的 id');
    return fileId;
  }

  /** 重命名：只看整体成功标志，不校验 data。 */
  async rename(itemId: string, newName: string): Promise<void> {
    this.ensureLogin();
    await this.personalCall('/hcy/file/update', { fileId: itemId, name: newName, description: '' });
  }

  /** 移动：返回 taskId，要轮询到 Succeed 或进度满。 */
  async move(itemIds: string[], destParentId: string): Promise<void> {
    this.ensureLogin();
    const json = await this.personalCall('/hcy/file/batchMove', {
      fileIds: itemIds,
      toParentFileId: destParentId || '/'
    });
    await this.waitTask(String(json?.data?.taskId ?? ''), '移动');
  }

  /** 删除：进回收站，不需要传父目录。 */
  async remove(items: DriveItem[]): Promise<void> {
    this.ensureLogin();
    const json = await this.personalCall('/hcy/recyclebin/batchTrash', {
      fileIds: items.map((item) => item.id)
    });
    await this.waitTask(String(json?.data?.taskId ?? ''), '删除');
  }

  /**
   * 等待批处理任务完成。
   * 成功条件是状态 Succeed 或进度 100%；任一子项 errCode 非 0000 即失败。
   */
  private async waitTask(taskId: string, action: string): Promise<void> {
    if (!taskId) return;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      await sleep(attempt === 0 ? 500 : 800);
      const json = await this.personalCall('/hcy/task/get', { taskId });
      const info = json?.data?.taskInfo;
      const status = String(info?.status ?? '');
      const progress = Number(info?.progress ?? 0);
      const results: any[] = json?.data?.batchFileResults ?? [];
      const failed = results.find(
        (item) => item?.errCode !== undefined && item?.errCode !== null && String(item.errCode) !== '0000'
      );
      if (failed) {
        throw new PluginError('PAN_ERROR', `139 ${action}失败（${failed.errCode}）`);
      }
      if (status === 'Succeed' || progress >= 100) return;
    }
    throw new PluginError('PAN_ERROR', `139 等待${action}完成超时`);
  }

  /**
   * 创建分享。提取码由服务端生成，不能指定。
   * `period` 是天数，永久时字段要整个省略，而不是发 0 或 -1。
   * body 被包在 `getOutLinkReq` 下，签名按这个完整外层算。
   */
  async createShare(items: DriveItem[], options: ShareOptions = {}): Promise<ShareResult> {
    this.ensureLogin();
    const account = accountOf(this.cookie);
    const days = options.expireDays ?? 0;
    const request: Record<string, unknown> = {
      subLinkType: 0,
      encrypt: 1,
      coIDLst: items.filter((item) => !item.isDir).map((item) => item.id),
      caIDLst: items.filter((item) => item.isDir).map((item) => item.id),
      pubType: 1,
      dedicatedName: options.title || '分享文件',
      periodUnit: 1,
      viewerLst: [],
      extInfo: { isWatermark: 0, shareChannel: '3001' },
      commonAccountInfo: { account, accountType: 1 }
    };
    if (days > 0) request.period = Math.min(days, 30);

    const json = await this.personalCall('/orchestration/personalCloud-rebuild/outlink/v1.0/getOutLink', {
      getOutLinkReq: request
    });
    const entry = json?.data?.getOutLinkRes?.getOutLinkResSet?.[0];
    const url = String(entry?.linkUrl ?? '');
    if (!url) throw new PluginError('PAN_ERROR', '139 网盘未返回分享链接');
    return {
      shareId: String(entry?.linkID ?? ''),
      url,
      passcode: String(entry?.passwd ?? '')
    };
  }

  /**
   * 转存别人分享：先建批处理任务，再轮询任务详情。
   * `contentInfoList` 的元素要加前导 `/`，`catalogInfoList` 不加。
   */
  async transfer(
    shareId: string,
    _password: string,
    items: DriveItem[],
    targetParentId: string
  ): Promise<void> {
    this.ensureLogin();
    if (items.length === 0) throw new PluginError('PARAM_INVALID', '没有要转存的条目');
    const account = accountOf(this.cookie);
    const taskInfo = {
      contentInfoList: items.filter((item) => !item.isDir).map((item) => `/${item.id}`),
      catalogInfoList: items.filter((item) => item.isDir).map((item) => item.id),
      newCatalogID: targetParentId || '/',
      linkID: shareId,
      newCatalogName: '手机图片',
      needPassword: true
    };
    const created = await this.shareCall(
      '/yun-share/richlifeApp/devapp/IBatchOprTask/createOuterLinkBatchOprTask',
      {
        createOuterLinkBatchOprTaskReq: {
          msisdn: account,
          ownerAccount: '',
          taskType: 1,
          taskInfo,
          linkID: shareId,
          needPassword: true
        },
        commonAccountInfo: { account, accountType: 1 }
      },
      true
    );
    const taskId = String(created?.data?.taskID ?? '');
    if (!taskId) return;

    for (let attempt = 0; attempt < 30; attempt += 1) {
      await sleep(attempt === 0 ? 500 : 1000);
      const json = await this.shareCall(
        '/yun-share/richlifeApp/devapp/IBatchOprTask/queryBatchOprTaskDetail',
        {
          queryBatchOprTaskDetailReq: { taskID: taskId, msisdn: account },
          commonAccountInfo: { account, accountType: 1 }
        },
        true
      );
      const task = json?.data?.batchOprTask;
      const progress = Number(task?.progress ?? 0);
      if (progress >= 100 && Number(task?.taskStatus ?? 0) === 2) return;
    }
    throw new PluginError('PAN_ERROR', '139 等待转存完成超时');
  }

  /**
   * 上传：create（含秒传判定）→ 分批取分片地址 → 逐片 PUT → complete。
   *
   * 分片地址自带签名，PUT 时不能带账号凭证，但必须带 Origin/Referer。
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
    if (size <= 0) throw new PluginError('EMPTY_FILE', '139 网盘不支持上传空文件');

    const partSize = size > 30 * 1024 * 1024 * 1024 ? 512 * 1024 * 1024 : PART_SIZE;
    const count = Math.max(1, Math.ceil(size / partSize));
    const contentHash = await wholeSha256(source, size);

    const partInfos = Array.from({ length: Math.min(count, 100) }, (_, index) => ({
      partNumber: index + 1,
      partSize: Math.min(partSize, size - index * partSize),
      parallelHashCtx: { partOffset: index * partSize }
    }));
    const created = await this.personalCall('/hcy/file/create', {
      contentHash,
      contentHashAlgorithm: 'SHA256',
      contentType: 'application/octet-stream',
      parallelUpload: false,
      partInfos,
      size,
      parentFileId: parentId || '/',
      name,
      type: 'file',
      fileRenameMode: 'auto_rename'
    });
    const fileId = String(created?.data?.fileId ?? '');
    if (created?.data?.exist === true) {
      throw new PluginError('UPLOAD_FAILED', `139 网盘已有同名文件：${name}，请改名后重试`);
    }
    if (created?.data?.rapidUpload === true) {
      onProgress?.(size);
      return { fileId, instant: true };
    }
    const uploadId = String(created?.data?.uploadId ?? '');
    if (!fileId || !uploadId) throw new PluginError('UPLOAD_FAILED', '139 网盘未创建上传任务');

    const urls = new Map<number, string>();
    for (const info of created?.data?.partInfos ?? []) {
      urls.set(Number(info.partNumber), String(info.uploadUrl ?? ''));
    }
    for (let batch = 100; batch < count; batch += 100) {
      const requestParts = Array.from({ length: Math.min(100, count - batch) }, (_, index) => {
        const partNumber = batch + index + 1;
        const offset = (partNumber - 1) * partSize;
        return {
          partNumber,
          partSize: Math.min(partSize, size - offset),
          parallelHashCtx: { partOffset: offset }
        };
      });
      const json = await this.personalCall('/hcy/file/getUploadUrl', {
        fileId,
        uploadId,
        partInfos: requestParts
      });
      for (const info of json?.data?.partInfos ?? []) {
        urls.set(Number(info.partNumber), String(info.uploadUrl ?? ''));
      }
    }

    let sent = 0;
    for (let partNumber = 1; partNumber <= count; partNumber += 1) {
      if (signal?.aborted) throw new PluginError('CANCELLED', '已取消上传');
      const url = urls.get(partNumber);
      if (!url) throw new PluginError('UPLOAD_FAILED', `139 网盘未返回第 ${partNumber} 片的上传地址`);
      const start = (partNumber - 1) * partSize;
      const stop = Math.min(size, start + partSize);
      const response = await sendRange(source, {
        url,
        method: 'PUT',
        // 地址已自带签名，只带必要来源头；多带账号凭证会被拒。
        headers: { 'Content-Type': 'application/octet-stream', Origin: 'https://yun.139.com', Referer: 'https://yun.139.com/' },
        start,
        stop
      });
      if (response.status < 200 || response.status >= 300) {
        throw new PluginError('UPLOAD_FAILED', `139 上传失败（HTTP ${response.status}）`);
      }
      sent = stop;
      onProgress?.(sent);
    }

    await this.personalCall('/hcy/file/complete', {
      contentHash,
      contentHashAlgorithm: 'SHA256',
      fileId,
      uploadId
    });
    onProgress?.(size);
    return { fileId, instant: false };
  }
}

/** 整文件 SHA-256：本地流式、远端用 sha256sum。 */
async function wholeSha256(source: { path: string; local: boolean }, size: number): Promise<string> {
  if (source.local) {
    const { createReadStream } = await import('node:fs');
    return new Promise<string>((resolve, reject) => {
      const hash = createHash('sha256');
      const stream = createReadStream(source.path);
      stream.on('data', (chunk) => hash.update(chunk as Buffer));
      stream.on('end', () => resolve(hash.digest('hex')));
      stream.on('error', reject);
    });
  }
  const { hostCall } = await import('@jieapi/plugin-sdk');
  const quoted = `'${source.path.replace(/'/g, `'\\''`)}'`;
  const result = await hostCall<{ output: string; exitCode: number | null }>('host.bash', {
    command: `sha256sum -- ${quoted} | cut -d' ' -f1`,
    timeout: Math.min(300, Math.max(60, Math.ceil(size / (10 * 1024 * 1024))))
  });
  const value = result.output.trim().split(/\s+/)[0] ?? '';
  if (!/^[0-9a-f]{64}$/i.test(value)) {
    throw new PluginError('HASH_FAILED', '139 上传无法计算文件摘要');
  }
  return value.toLowerCase();
}
