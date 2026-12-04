/**
 * 夸克 / UC 网盘客户端：分享解析、取直链、列目录、上传。
 *
 * 两家接口路径、签名串与 OSS 授权流程完全一致，只有域名、`pr` 与 UA 不同，
 * 所以合成一个类，用 `isUC` 切换常量。
 */

import { createHash } from 'node:crypto';
import { request, parseJson, mergeCookies, type Headers } from './http';
import { UA_CHROME, UA_QUARK_DL, UA_UC_DL } from './user-agents';
import { buildQuery, guessMime, sleep, xmlError } from '../core/format';
import { hashFile } from '../core/files';
import { sendRange } from './exec';
import { PluginError } from '../core/errors';
import { log } from '@jieapi/plugin-sdk';
import type { DriveItem, DownloadTarget, ShareOptions, ShareResult } from './types';

const OSS_AGENT = 'aliyun-sdk-js/6.6.1 Chrome 98.0.4758.80 on Windows 10 64-bit';
const DEFAULT_PART_SIZE = 8 * 1024 * 1024;
const TEMP_DIR_NAME = 'YunGet临时转存';

interface QuarkConfig {
  apiBase: string;
  product: string;
  origin: string;
  referer: string;
  downloadUA: string;
  downloadVe: string;
  label: string;
}

const QUARK: QuarkConfig = {
  apiBase: 'https://drive-pc.quark.cn',
  product: 'ucpro',
  origin: 'https://pan.quark.cn',
  referer: 'https://pan.quark.cn/',
  downloadUA: UA_QUARK_DL,
  downloadVe: '3.23.2',
  label: '夸克'
};

const UC: QuarkConfig = {
  apiBase: 'https://pc-api.uc.cn',
  product: 'UCBrowser',
  origin: 'https://drive.uc.cn',
  referer: 'https://drive.uc.cn/',
  downloadUA: UA_UC_DL,
  downloadVe: '1.6.1',
  label: 'UC'
};

export class QuarkClient {
  private config: QuarkConfig;
  private cookie: string;
  /** 游客态令牌，夸克 412 时需要回带。 */
  private guestCookie = '';
  /** 仅测试用：把对象存储域名指向替身服务。 */
  private ossOverride = '';

  constructor(
    private readonly platform: 'quark' | 'uc',
    credential: string
  ) {
    this.config = platform === 'uc' ? UC : QUARK;
    this.cookie = credential;
  }

  get updatedCredential(): string {
    return this.cookie;
  }

  /** @internal 仅测试使用。 */
  __setBase(base: string): void {
    this.config = { ...this.config, apiBase: base };
  }

  /** @internal 仅测试使用。 */
  __setOssBase(base: string): void {
    this.ossOverride = base;
  }

  private url(path: string): string {
    return `${this.config.apiBase}/1/clouddrive/${path}?pr=${this.config.product}&fr=pc`;
  }

  /**
   * 写操作的 URL。
   *
   * 两家的尾巴不一样：夸克的 rename/move/delete/share 要多带一个空的 `uc_param_str=`，
   * UC 不带；建目录与转存两家都不带。这些空参数属于抓包还原的请求特征，不能省。
   */
  private writeUrl(path: string): string {
    const base = `${this.config.apiBase}/1/clouddrive/${path}?pr=${this.config.product}&fr=pc`;
    if (this.platform !== 'uc' && /^(file\/(rename|move|delete)|share)$/.test(path)) {
      return `${base}&uc_param_str=`;
    }
    return base;
  }

  private absorb(setCookies: string[]): void {
    if (setCookies.length === 0) return;
    if (this.cookie) {
      this.cookie = mergeCookies(this.cookie, setCookies);
      return;
    }
    // 未登录时只需要游客令牌 `__pugs`，其余 Cookie 不必累积。
    for (const raw of setCookies) {
      const first = raw.split(';')[0] ?? '';
      if (first.startsWith('__pugs=')) this.guestCookie = first;
    }
  }

  private async call(
    path: string,
    body: unknown,
    options: { ua?: string; origin?: boolean; method?: string; write?: boolean } = {}
  ): Promise<any> {
    const headers: Headers = {
      'User-Agent': options.ua ?? (options.method ? UA_CHROME : UA_CHROME),
      'Content-Type': 'application/json'
    };
    const cookie = this.cookie || this.guestCookie;
    if (cookie) headers.Cookie = cookie;
    if (options.origin) {
      headers.Origin = this.config.origin;
      headers.Referer = this.config.referer;
    }
    const response = await request(options.write ? this.writeUrl(path) : this.url(path), {
      method: options.method ?? 'POST',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    this.absorb(response.setCookies);
    return this.ensureOk(parseJson(response, this.config.label), path);
  }

  /**
   * 校验登录态并取昵称。
   *
   * 不能用「列目录是否成功」判断登录：账号为空目录时列表就是 0 项，
   * 拿它当失败条件会把正常账号挡在门外。
   */
  async verify(): Promise<{ nickname: string }> {
    const response = await request(
      this.platform === 'uc'
        ? 'https://drive.uc.cn/account/info?fr=pc&platform=pc'
        : 'https://pan.quark.cn/account/info?fr=pc&platform=pc',
      {
        headers: {
          Cookie: this.cookie || this.guestCookie,
          'User-Agent': UA_CHROME,
          Referer: this.config.referer
        }
      }
    );
    this.absorb(response.setCookies);
    const json = parseJson(response, this.config.label);
    // 夸克对未登录请求同样返回 success: true，只是 data 为空对象，
    // 所以必须看 data 里有没有账号标识，不能只看 success。
    const data = json?.data ?? {};
    const identified = Boolean(data.nickname || data.mobilekps || data.user_id);
    if (!json?.success || !identified) {
      throw new PluginError(
        'NEED_LOGIN',
        `${this.config.label}登录态无效：请确认 Cookie 是在已登录状态下复制的（未登录时该接口也会返回成功）`
      );
    }
    return { nickname: String(data.nickname ?? '') };
  }

  private ensureOk(json: any, action: string): any {
    const status = json?.status;
    const code = json?.code;
    const ok = (status === 0 || status === 200 || status === undefined) && (code === 0 || code === undefined);
    if (!ok) {
      throw new PluginError(
        'PAN_ERROR',
        `${this.config.label}${action}失败（code=${code ?? status} ${json?.message ?? ''}）`
      );
    }
    return json?.data;
  }

  /** 分享解析：token → 文件列表。 */
  async resolveShare(
    shareId: string,
    password: string,
    parentId = '0'
  ): Promise<{ title: string; stoken: string; items: DriveItem[] }> {
    const tokenBody =
      this.platform === 'uc'
        ? { pwd_id: shareId, passcode: password, share_for_transfer: true }
        : { pwd_id: shareId, passcode: password, support_visit_limit_private_share: true };

    const tokenUrl =
      this.platform === 'uc'
        ? `${this.config.apiBase}/1/clouddrive/share/sharepage/token?pr=${this.config.product}&fr=pc`
        : `${this.config.apiBase}/1/clouddrive/share/sharepage/token?pr=${this.config.product}&fr=pc`;
    const tokenResponse = await request(tokenUrl, {
      method: 'POST',
      headers: {
        'User-Agent': UA_CHROME,
        'Content-Type': this.platform === 'uc' ? 'application/json;charset=UTF-8' : 'application/json',
        ...(this.platform === 'uc' ? { Origin: this.config.origin, Referer: this.config.referer } : {}),
        ...(this.cookie ? { Cookie: this.cookie } : {})
      },
      body: JSON.stringify(tokenBody)
    });
    this.absorb(tokenResponse.setCookies);
    const tokenJson = parseJson(tokenResponse, this.config.label);
    const tokenData = this.ensureOk(tokenJson, '分享解析');
    const stoken = String(tokenData?.stoken ?? '');
    if (!stoken) {
      throw new PluginError('PAN_ERROR', `${this.config.label}未返回分享令牌，可能是链接失效或提取码错误`);
    }
    const title = String(tokenData?.title ?? '');

    const items = await this.listShareFiles(shareId, stoken, parentId);

    return { title, stoken, items };
  }

  /**
   * 列分享内的某一层目录。
   *
   * 分享根目录的 fid 是 `0`，点进文件夹后要用它自己的 fid 作为 `pdir_fid`，
   * 否则永远只能看到第一层（分享是文件夹时尤其明显）。
   */
  async listShareFiles(shareId: string, stoken: string, parentId = '0'): Promise<DriveItem[]> {
    const pdir = parentId || '0';
    const collect = (entries: any[]): DriveItem[] =>
      entries.map((entry: any) => ({
        id: String(entry.fid),
        name: String(entry.file_name),
        size: Number(entry.size ?? 0),
        isDir: Boolean(entry.dir),
        token: String(entry.share_fid_token ?? ''),
        shareId,
        shareToken: stoken,
        parentId: pdir
      }));

    const items: DriveItem[] = [];
    for (let page = 1; page <= 20; page += 1) {
      const detailUrl =
        this.platform === 'uc'
          ? `${this.config.apiBase}/1/clouddrive/transfer_share/detail?` +
            buildQuery({
              pr: this.config.product,
              fr: 'pc',
              entry: 'ft',
              fetch_file_list: 1,
              pwd_id: shareId,
              stoken,
              pdir_fid: pdir,
              _page: page,
              _size: 100,
              _fetch_total: 1,
              _sort: 'file_type:asc,file_name:asc'
            })
          : `${this.config.apiBase}/1/clouddrive/share/sharepage/detail?` +
            buildQuery({
              pr: this.config.product,
              fr: 'pc',
              pwd_id: shareId,
              stoken,
              pdir_fid: pdir,
              force: 0,
              _page: page,
              _size: 100
            });

      const detailHeaders: Headers = { 'User-Agent': UA_CHROME };
      if (this.platform === 'uc') {
        // UC 的分享详情走 fast.uc.cn 的来源校验，与账号接口不同。
        detailHeaders.Origin = 'https://fast.uc.cn';
        detailHeaders.Referer = 'https://fast.uc.cn/';
      }
      if (this.cookie) detailHeaders.Cookie = this.cookie;

      const detailResponse = await request(detailUrl, { headers: detailHeaders });
      this.absorb(detailResponse.setCookies);
      const detailData = this.ensureOk(
        parseJson(detailResponse, this.config.label),
        '读取分享列表'
      );
      const list: any[] = detailData?.list ?? [];
      items.push(...collect(list));
      const total = Number(detailData?.metadata?._total ?? detailData?._total ?? 0);
      if (list.length < 100 || (total > 0 && items.length >= total)) break;
    }
    return items;
  }

  /** 个人网盘列目录 / 搜索。 */
  async listDir(parentId = '0', keyword = ''): Promise<DriveItem[]> {
    if (!this.cookie) {
      throw new PluginError('NO_ACCOUNT', `请先在设置页登录${this.config.label}账号`);
    }
    const pdir = parentId || '0';
    const target = keyword
      ? `${this.config.apiBase}/1/clouddrive/file/search?` +
        buildQuery({ pr: this.config.product, fr: 'pc', q: keyword, _page: 1, _size: 100 })
      : `${this.config.apiBase}/1/clouddrive/file/sort?` +
        buildQuery({ pr: this.config.product, fr: 'pc', pdir_fid: pdir, _page: 1, _size: 100, _fetch_total: 1 });

    const response = await request(target, {
      headers: { 'User-Agent': UA_CHROME, Cookie: this.cookie }
    });
    this.absorb(response.setCookies);
    const raw = parseJson(response, this.config.label);
    const data = this.ensureOk(raw, '读取目录');
    // 目录为空与「响应结构变了」要能分开：把条目数与响应的键打到宿主日志。
    log(
      `${this.config.label}列目录 parent=${pdir} entries=${Array.isArray(data?.list) ? data.list.length : 'n/a'} ` +
        `dataKeys=${data && typeof data === 'object' ? Object.keys(data).join(',') : typeof data} ` +
        `total=${data?.metadata?._total ?? data?._total ?? '?'}`
    );
    return (data?.list ?? []).map((entry: any) => ({
      id: String(entry.fid),
      name: String(entry.file_name),
      size: Number(entry.size ?? 0),
      isDir: Boolean(entry.dir),
      parentId: pdir
    }));
  }

  /** 取下载直链；分享文件登录态下先静默转存再取链。 */
  async downloadUrl(item: DriveItem, options: { cleanup?: boolean } = {}): Promise<DownloadTarget> {
    const dlBase = `${this.config.apiBase}/1/clouddrive/file/download?` +
      buildQuery({ pr: this.config.product, fr: 'pc', sys: 'win32', ve: this.config.downloadVe });

    let targetFid = item.id;
    let cleanupTarget = '';
    let tempDirFid = '';

    if (item.shareId && item.shareToken) {
      if (!this.cookie) {
        if (this.platform === 'uc') {
          throw new PluginError('NO_ACCOUNT', '下载 UC 分享文件请先登录 UC 网盘账号');
        }
      } else {
        const temp = await this.ensureTempDir();
        tempDirFid = temp.subDirFid || temp.baseDirFid;
        targetFid = await this.saveShareFile(item, tempDirFid);
        cleanupTarget = tempDirFid;
      }
    }

    const guest = Boolean(item.shareId && item.shareToken && !this.cookie);
    const body = guest
      ? {
          fids: [targetFid],
          fids_token: [item.token ?? ''],
          pwd_id: item.shareId,
          stoken: item.shareToken,
          speedup_session: '',
          token: ''
        }
      : { fids: [targetFid] };

    const headers: Headers = {
      'Content-Type': 'application/json',
      'User-Agent': this.config.downloadUA,
      Referer: this.config.referer,
      Origin: this.config.origin
    };
    if (this.cookie) headers.Cookie = this.cookie;
    else if (this.guestCookie) headers.Cookie = this.guestCookie;

    const response = await request(dlBase, { method: 'POST', headers, body: JSON.stringify(body) });
    this.absorb(response.setCookies);
    const json = parseJson(response, this.config.label);
    const statusOk = json?.status === 0 || json?.status === 200;
    if (!statusOk || json?.code !== 0 || !json?.data?.length || !json.data[0]?.download_url) {
      const code = json?.code ?? json?.status;
      const hint =
        code === 23018
          ? '（游客单文件上限约 50MB，请登录后重试）'
          : code === 31001
            ? '（需要登录账号）'
            : '';
      throw new PluginError('PAN_ERROR', `${this.config.label}取下载链接失败（code=${code}）${hint}`);
    }

    const downloadHeaders: Record<string, string> = {
      'User-Agent': this.config.downloadUA,
      Referer: this.config.referer
    };
    const cookieForDownload = this.cookie || this.guestCookie;
    if (cookieForDownload) downloadHeaders.Cookie = cookieForDownload;

    if (cleanupTarget && options.cleanup !== false) {
      // 临时文件不能立刻删：下载器还没开始取字节。
      void this.scheduleCleanup(cleanupTarget, Math.max(item.size, Number(json.data[0]?.size ?? 0)));
    }

    return {
      url: String(json.data[0].download_url),
      headers: downloadHeaders,
      refreshedCredential: this.cookie || undefined
    };
  }

  private async ensureTempDir(): Promise<{ baseDirFid: string; subDirFid: string }> {
    const listUrl = `${this.config.apiBase}/1/clouddrive/file/sort?` +
      buildQuery({
        pr: this.config.product,
        fr: 'pc',
        pdir_fid: '0',
        _page: 1,
        _size: 100,
        _sort: 'file_type:asc,updated_at:desc'
      });
    const listResponse = await request(listUrl, {
      headers: {
        Cookie: this.cookie,
        'User-Agent': this.config.downloadUA,
        Referer: this.config.referer
      }
    });
    const listData = this.ensureOk(parseJson(listResponse, this.config.label), '读取目录');
    const existing = (listData?.list ?? []).find(
      (entry: any) => entry.dir === true && entry.file_name === TEMP_DIR_NAME
    );

    let baseDirFid = existing ? String(existing.fid) : '';
    if (!baseDirFid) {
      const created = await this.call('file', {
        pdir_fid: '0',
        file_name: TEMP_DIR_NAME,
        dir_path: '',
        dir_init_lock: false
      }, { ua: this.config.downloadUA, origin: true });
      baseDirFid = String(created?.fid ?? '');
    }
    if (!baseDirFid) return { baseDirFid: '0', subDirFid: '' };

    const sub = await this.call('file', {
      pdir_fid: baseDirFid,
      file_name: `tr_${Date.now()}`,
      dir_path: '',
      dir_init_lock: false
    }, { ua: this.config.downloadUA, origin: true });

    return { baseDirFid, subDirFid: String(sub?.fid ?? '') };
  }

  private async saveShareFile(item: DriveItem, toDirFid: string): Promise<string> {
    const saved = await this.call('share/sharepage/save', {
      pwd_id: item.shareId,
      stoken: item.shareToken,
      pdir_fid: '0',
      to_pdir_fid: toDirFid,
      fid_list: [item.id],
      fid_token_list: [item.token ?? ''],
      scene: 'link'
    }, { ua: this.config.downloadUA, origin: true });

    const taskId = String(saved?.task_id ?? '');
    if (!taskId) {
      throw new PluginError('PAN_ERROR', `${this.config.label}未返回转存任务`);
    }

    for (let attempt = 0; attempt < 15; attempt += 1) {
      await sleep(600);
      const taskUrl = `${this.config.apiBase}/1/clouddrive/task?` +
        buildQuery({ pr: this.config.product, fr: 'pc', task_id: taskId, retry_index: 0 });
      const response = await request(taskUrl, {
        headers: {
          Cookie: this.cookie,
          'User-Agent': this.config.downloadUA,
          Referer: this.config.referer
        }
      });
      const data = this.ensureOk(parseJson(response, this.config.label), '查询转存进度');
      const finishedAt = Number(data?.finished_at ?? 0);
      const status = data?.status;
      const taskStatus = data?.task_status;
      if (status === 3 || taskStatus === 3) {
        throw new PluginError('PAN_ERROR', `${this.config.label}转存失败，可能是空间不足或文件受限`);
      }
      const fid = data?.save_as?.save_as_top_fids?.[0];
      if ((finishedAt > 0 || status === 2 || taskStatus === 2) && fid) {
        return String(fid);
      }
    }
    throw new PluginError('PAN_ERROR', `${this.config.label}等待转存完成超时`);
  }

  private async scheduleCleanup(fid: string, size: number): Promise<void> {
    const seconds = Math.min(30 * 60, Math.max(90, Math.floor(size / (512 * 1024))));
    await sleep(seconds * 1000).catch(() => {});
    try {
      await this.call(`file/delete?uc_param_str=`, {
        action_type: 2,
        filelist: [fid],
        exclude_fids: []
      }, { ua: this.config.downloadUA, origin: true });
    } catch {
      // 清理失败不影响取链结果，下次转存会复用临时目录。
    }
  }

  /** 上传：建任务 → 秒传登记 → 分片 PUT → OSS 合并 → finish。 */
  async upload(
    parentId: string,
    name: string,
    size: number,
    source: { path: string; local: boolean },
    onProgress?: (sent: number) => void,
    signal?: AbortSignal
  ): Promise<{ fileId?: string; instant: boolean }> {
    if (!this.cookie) {
      throw new PluginError('NO_ACCOUNT', `请先在设置页登录${this.config.label}账号`);
    }
    if (size <= 0) throw new PluginError('EMPTY_FILE', `${this.config.label}不支持上传空文件`);

    const mime = guessMime(name);
    const now = Date.now();
    const pre = await this.call('file/upload/pre', {
      ccp_hash_update: true,
      dir_name: '',
      file_name: name,
      format_type: mime,
      pdir_fid: parentId || '0',
      size,
      l_created_at: now,
      l_updated_at: now,
      same_path_reuse: false
    }, { ua: this.config.downloadUA, origin: true });

    const taskId = String(pre?.task_id ?? '');
    if (!taskId) throw new PluginError('PAN_ERROR', `${this.config.label}未返回上传任务`);

    const digests = await hashFile(source.path, source.local);
    const hashResult = await this.call('file/update/hash', {
      md5: digests.md5,
      sha1: digests.sha1,
      task_id: taskId
    }, { ua: this.config.downloadUA, origin: true });
    if (hashResult?.finish) {
      onProgress?.(size);
      return { instant: true };
    }

    const bucket = String(pre.bucket ?? '');
    const objectKey = String(pre.obj_key ?? '');
    const uploadId = String(pre.upload_id ?? '');
    if (!bucket || !objectKey || !uploadId) {
      throw new PluginError('PAN_ERROR', `${this.config.label}未返回完整上传凭据`);
    }

    const uploadHost = (() => {
      const raw = this.ossOverride || String(pre.upload_url);
      try {
        return new URL(raw).host;
      } catch {
        return '';
      }
    })();
    if (!uploadHost) throw new PluginError('PAN_ERROR', `${this.config.label}未返回上传服务器`);
    const bucketHost = uploadHost.startsWith(`${bucket}.`) ? uploadHost : `${bucket}.${uploadHost}`;
    const objectPath = objectKey
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/');
    // 测试替身按 path-style 挂 bucket，生产仍是 bucket 子域名。
    const address = this.ossOverride
      ? `${this.ossOverride}/${bucket}/${objectPath}`
      : `https://${bucketHost}/${objectPath}`;

    const declared = Number(pre?.metadata?.part_size ?? 0);
    const partSize = declared > 0 ? declared : DEFAULT_PART_SIZE;
    const count = Math.max(1, Math.ceil(size / partSize));

    const authorize = async (meta: string): Promise<string> => {
      const result = await this.call('file/upload/auth', {
        auth_info: pre.auth_info,
        auth_meta: meta,
        task_id: taskId
      }, { ua: this.config.downloadUA, origin: true });
      const key = String(result?.auth_key ?? '');
      if (!key) throw new PluginError('PAN_ERROR', `${this.config.label}未签发上传授权`);
      return key;
    };

    const etags: string[] = [];
    let sent = 0;
    for (let index = 0; index < count; index += 1) {
      if (signal?.aborted) throw new PluginError('CANCELLED', '已取消上传');
      const start = index * partSize;
      const stop = Math.min(size, start + partSize);
      const date = new Date().toUTCString();
      const meta =
        `PUT\n\n${mime}\n${date}\n` +
        `x-oss-date:${date}\nx-oss-user-agent:${OSS_AGENT}\n` +
        `/${bucket}/${objectKey}?partNumber=${index + 1}&uploadId=${uploadId}`;
      const authKey = await authorize(meta);

      const putUrl = `${address}?partNumber=${index + 1}&uploadId=${uploadId}`;
      const response = await sendRange(source, {
        url: putUrl,
        method: 'PUT',
        headers: {
          Authorization: authKey,
          'Content-Type': mime,
          Referer: this.config.referer,
          'User-Agent': this.config.downloadUA,
          'x-oss-date': date,
          'x-oss-user-agent': OSS_AGENT
        },
        start,
        stop
      });
      if (response.status < 200 || response.status >= 300) {
        throw new PluginError('UPLOAD_FAILED', `文件上传失败（HTTP ${response.status}）`);
      }
      const etag = response.header('etag');
      if (!etag) throw new PluginError('UPLOAD_FAILED', `${this.config.label}未确认上传分段`);
      etags.push(etag);
      sent = stop;
      onProgress?.(sent);
    }

    const xml =
      '<CompleteMultipartUpload>' +
      etags
        .map((etag, index) => `<Part><PartNumber>${index + 1}</PartNumber><ETag>${etag}</ETag></Part>`)
        .join('') +
      '</CompleteMultipartUpload>';
    const contentMd5 = createHash('md5').update(Buffer.from(xml, 'utf8')).digest('base64');
    // 网盘下发的 callback 可能是对象也可能是字符串，只有对象才需要序列化。
    const callbackRaw = typeof pre.callback === 'string' ? pre.callback : JSON.stringify(pre.callback ?? {});
    const callbackB64 = Buffer.from(callbackRaw, 'utf8').toString('base64');
    const date = new Date().toUTCString();
    const completeMeta =
      `POST\n${contentMd5}\napplication/xml\n${date}\n` +
      `x-oss-callback:${callbackB64}\nx-oss-date:${date}\nx-oss-user-agent:${OSS_AGENT}\n` +
      `/${bucket}/${objectKey}?uploadId=${uploadId}`;
    const completeAuth = await authorize(completeMeta);

    // 合并请求体很小（只有 ETag 列表），两端都直接在进程内发。
    const completeResponse = await request(`${address}?uploadId=${uploadId}`, {
      method: 'POST',
      headers: {
        Authorization: completeAuth,
        'Content-Type': 'application/xml',
        'Content-MD5': contentMd5,
        'x-oss-callback': callbackB64,
        'x-oss-date': date,
        'x-oss-user-agent': OSS_AGENT,
        Referer: this.config.referer,
        'User-Agent': this.config.downloadUA
      },
      body: xml,
      timeoutMs: 120_000,
      signal
    });
    const completeText = completeResponse.body.toString('utf8');
    if (completeResponse.status < 200 || completeResponse.status >= 300 || xmlError(completeText)) {
      throw new PluginError('UPLOAD_FAILED', `合并上传分段失败（HTTP ${completeResponse.status}）`);
    }

    await this.call('file/upload/finish', { obj_key: objectKey, task_id: taskId }, {
      ua: this.config.downloadUA,
      origin: true
    });
    onProgress?.(size);
    return { instant: false };
  }

  // ---------- 写操作 ----------

  private requireLogin(): void {
    if (!this.cookie) {
      throw new PluginError('NO_ACCOUNT', `请先在设置页登录${this.config.label}账号`);
    }
  }

  /** 新建文件夹。夸克与 UC 都是同一个 `file` 端点建目录。 */
  async mkdir(parentId: string, name: string): Promise<string> {
    this.requireLogin();
    const data = await this.call(
      'file',
      {
        pdir_fid: parentId || '0',
        file_name: name,
        dir_path: '',
        dir_init_lock: false
      },
      { ua: this.config.downloadUA, write: true }
    );
    const fid = String(data?.fid ?? '');
    if (!fid) throw new PluginError('PAN_ERROR', `${this.config.label}未返回新建目录的 id`);
    return fid;
  }

  /** 重命名。只看 status，不要求响应里有 data。 */
  async rename(itemId: string, newName: string): Promise<void> {
    this.requireLogin();
    const response = await request(this.writeUrl('file/rename'), {
      method: 'POST',
      headers: {
        Cookie: this.cookie,
        'User-Agent': this.config.downloadUA,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ fid: itemId, file_name: newName })
    });
    this.absorb(response.setCookies);
    const json = parseJson<any>(response, this.config.label);
    if (json?.status !== 200) {
      throw new PluginError(
        'PAN_ERROR',
        `${this.config.label}重命名失败（${json?.message ?? json?.status ?? response.status}）`
      );
    }
  }

  /** 移动：action_type=1 表示移动，返回异步任务 id。 */
  async move(itemIds: string[], destParentId: string): Promise<void> {
    this.requireLogin();
    const data = await this.call(
      'file/move',
      {
        action_type: 1,
        to_pdir_fid: destParentId || '0',
        filelist: itemIds,
        exclude_fids: []
      },
      { ua: this.config.downloadUA, write: true }
    );
    await this.waitTask(String(data?.task_id ?? ''), '移动');
  }

  /** 删除：action_type=2 是删除，不可恢复。 */
  async remove(items: DriveItem[]): Promise<void> {
    this.requireLogin();
    const data = await this.call(
      'file/delete',
      { action_type: 2, filelist: items.map((item) => item.id), exclude_fids: [] },
      { ua: this.config.downloadUA, write: true }
    );
    await this.waitTask(String(data?.task_id ?? ''), '删除');
  }

  /**
   * 创建分享链接。
   *
   * 该接口是异步任务：先拿到 task_id，再轮询 task 直到出现 share_id，
   * 最后还要用 share/password 换出真正的分享链接。
   * `url_type` 1 表示无提取码、2 表示带提取码；
   * `expired_type` 1 永久 / 2 一天 / 3 七天 / 4 三十天，与平台 UI 的中性码一致。
   */
  async createShare(items: DriveItem[], options: ShareOptions = {}): Promise<ShareResult> {
    this.requireLogin();
    const expireDays = options.expireDays ?? 0;
    const expiredType = expireDays >= 30 ? 4 : expireDays >= 7 ? 3 : expireDays >= 1 ? 2 : 1;
    const passcode = options.passcode ?? '';
    const body: Record<string, unknown> = {
      fid_list: items.map((item) => item.id),
      title: options.title || '分享文件',
      url_type: passcode ? 2 : 1,
      expired_type: expiredType
    };
    if (this.platform === 'uc') {
      // UC 必带且与提取码强耦合：0 = 带提取码，1 = 不带。
      body.public_search = passcode ? 0 : 1;
    } else {
      body.support_error_code = ['41060'];
    }
    if (passcode) body.passcode = passcode;

    const created = await this.call('share', body, { ua: this.config.downloadUA, write: true });
    const taskId = String(created?.task_id ?? '');
    if (!taskId) {
      throw new PluginError('PAN_ERROR', `${this.config.label}未返回创建分享任务`);
    }
    const shareId = await this.pollShareId(taskId);
    if (!shareId) {
      throw new PluginError('PAN_ERROR', `${this.config.label}等待分享创建完成超时`);
    }

    // share_id 不等于分享链接，要用 share/password 换出 share_url。
    let shareUrl = '';
    let realPasscode = passcode;
    try {
      const info = await this.call('share/password', { share_id: shareId }, { ua: this.config.downloadUA, write: true });
      shareUrl = String(info?.share_url ?? '');
      realPasscode = String(info?.passcode ?? passcode);
    } catch {
      // 换链失败不掩盖创建成功：用可拼的链接与用户设定的提取码兜底。
    }
    if (!shareUrl) {
      const base = this.platform === 'uc' ? 'https://drive.uc.cn/s/' : 'https://pan.quark.cn/s/';
      shareUrl = `${base}${shareId}${realPasscode ? `?pwd=${encodeURIComponent(realPasscode)}` : ''}`;
    }
    return { shareId, url: shareUrl, passcode: realPasscode };
  }

  private async pollShareId(taskId: string): Promise<string> {
    for (let attempt = 0; attempt < 15; attempt += 1) {
      await sleep(attempt === 0 ? 300 : 1000);
      const url =
        `${this.config.apiBase}/1/clouddrive/task?` +
        buildQuery({ pr: this.config.product, fr: 'pc', task_id: taskId, retry_index: 0 });
      const response = await request(url, {
        headers: {
          Cookie: this.cookie,
          'User-Agent': this.config.downloadUA,
          Referer: this.config.referer
        }
      });
      const data = this.ensureOk(parseJson(response, this.config.label), '查询分享进度');
      const finished = Number(data?.finished_at ?? 0) > 0 || data?.status === 2;
      const shareId = String(data?.share_id ?? '');
      if (finished && shareId) return shareId;
    }
    return '';
  }

  /**
   * 把分享里的条目转存到指定目录。
   *
   * 与取链时的静默转存不同，这里保留转存出来的文件、不排清理任务。
   * 每条都要带自己的 `fid_token`，顺序必须与 `fid_list` 一一对应；
   * `pdir_fid` 是分享侧父目录，子目录里的文件要传它自己的 pdir_fid。
   */
  async transfer(
    shareId: string,
    stoken: string,
    items: DriveItem[],
    targetParentId: string
  ): Promise<void> {
    this.requireLogin();
    if (items.length === 0) throw new PluginError('PARAM_INVALID', '没有要转存的条目');
    const saved = await this.call(
      'share/sharepage/save',
      {
        pwd_id: shareId,
        stoken,
        pdir_fid: items[0].parentId || '0',
        to_pdir_fid: targetParentId || '0',
        fid_list: items.map((item) => item.id),
        fid_token_list: items.map((item) => item.token ?? ''),
        scene: 'link'
      },
      { ua: this.config.downloadUA, write: true }
    );
    await this.waitTask(String(saved?.task_id ?? ''), '转存');
  }

  /** 轮询通用任务直到完成；失败与超时要能区分。 */
  private async waitTask(taskId: string, action: string): Promise<void> {
    if (!taskId) return;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await sleep(attempt === 0 ? 300 : 800);
      const url =
        `${this.config.apiBase}/1/clouddrive/task?` +
        buildQuery({ pr: this.config.product, fr: 'pc', task_id: taskId, retry_index: 0 });
      const response = await request(url, {
        headers: {
          Cookie: this.cookie,
          'User-Agent': this.config.downloadUA,
          Referer: this.config.referer
        }
      });
      const data = this.ensureOk(parseJson(response, this.config.label), `查询${action}进度`);
      const status = data?.status ?? data?.task_status;
      if (status === 3) {
        throw new PluginError('PAN_ERROR', `${this.config.label}${action}失败，平台返回异常状态`);
      }
      const finished = Number(data?.finished_at ?? 0) > 0 || status === 2;
      if (finished) return;
    }
    throw new PluginError('PAN_ERROR', `${this.config.label}等待${action}完成超时`);
  }
}
