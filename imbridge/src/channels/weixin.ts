import crypto from 'node:crypto';

/**
 * 微信通道（iLink bot 协议）。
 *
 * 微信这条路没有公开的开放平台：扫码授权后拿到 bot_token，之后用长轮询收发消息。
 * 协议是普通 HTTPS + JSON，不依赖 OpenClaw 或任何外部程序，也不需要公网 IP。
 *
 * 要点：
 * - 扫码：POST get_bot_qrcode 取二维码，GET get_qrcode_status 长轮询（服务端会挂起 30 秒）
 * - 收消息：POST getupdates 长轮询，回传 get_updates_buf 续传
 * - 发消息：POST sendmessage，回复时带上收到的 context_token
 * - 鉴权：Authorization: Bearer <bot_token>；失效返回 errcode -14，需要重新扫码
 * - 媒体：CDN + AES-128-ECB，密钥在 CDNMedia.aes_key 里
 */

// ---------------------------------------------------------------------------
// 协议常量
// ---------------------------------------------------------------------------

/** 扫码与消息接口的默认域名；登录后服务端可能按 IDC 下发重定向 host。 */
const DEFAULT_BASE_URL = 'https://ilinkai.weixin.qq.com';

/** 媒体 CDN，上传下载都走这里。 */
const CDN_BASE_URL = 'https://novac2c.cdn.weixin.qq.com/c2c';

/**
 * 腾讯分配给「微信 bot」通道的固定 app id。
 * 它不是我们自己的凭证，但没有它服务端会拒绝扫码与鉴权。
 */
const ILINK_APP_ID = 'bot';

/**
 * iLink-App-ClientVersion 是 0x00MMNNPP 形式的 uint32，服务端按它做能力协商。
 * 取与腾讯官方 openclaw-weixin 2.4.10 相同的值，避免落到未验证的灰度分支上。
 */
const ILINK_APP_CLIENT_VERSION = (2 << 16) | (4 << 8) | 10;

/** 随 base_info 上报的通道版本，仅供服务端归因。 */
const ILINK_CHANNEL_VERSION = '2.4.10';

/** 客户端标识，需符合 UA 风格且只用 ASCII。 */
const BOT_AGENT = 'AiCode/1.0';

const LONG_POLL_TIMEOUT_MS = 35_000;
const API_TIMEOUT_MS = 15_000;

const MAX_CONSECUTIVE_FAILURES = 3;
const BACKOFF_DELAY_MS = 30_000;
const RETRY_DELAY_MS = 2_000;

/** token 失效：需要重新扫码。 */
export const STALE_TOKEN_ERRCODE = -14;

/** 单个媒体文件上限，与上游一致。 */
export const MEDIA_MAX_BYTES = 100 * 1024 * 1024;

/** 二维码在本地认定有效的时长。 */
const QR_TTL_MS = 5 * 60_000;

/** CDN 上传遇到 5xx 时的重试次数。 */
const UPLOAD_MAX_RETRIES = 3;

const UPLOAD_MEDIA_TYPE = { image: 1, file: 3 } as const;
const ITEM_TYPE = { text: 1, image: 2, voice: 3, file: 4, video: 5 } as const;

// ---------------------------------------------------------------------------
// 对外类型
// ---------------------------------------------------------------------------

export interface WeixinCredential {
  /** 扫码确认后下发的长期 token。 */
  botToken: string;
  /** 机器人自己的 id（ilink_bot_id）。 */
  botId: string;
  /** 授权人自己的 id（ilink_user_id）。 */
  userId: string;
  /** 服务端下发的接口地址；为空时用默认域名。 */
  baseUrl?: string;
}

export interface WeixinAttachment {
  kind: 'image' | 'file';
  name: string;
  /** 已从 CDN 下载并解密的内容。 */
  buffer: Buffer;
}

export interface WeixinInbound {
  kind: 'c2c';
  /** 发送者 id，回复时作为 to_user_id。 */
  userId: string;
  text: string;
  messageId?: string;
  contextToken?: string;
  attachments?: WeixinAttachment[];
}

export class WeixinApiError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.name = 'WeixinApiError';
    this.code = code;
  }
}

type StatusListener = (state: string, detail?: string) => void;
type MessageListener = (message: WeixinInbound) => void;

// ---------------------------------------------------------------------------
// 协议报文
// ---------------------------------------------------------------------------

interface CdnMedia {
  encrypt_query_param?: string;
  aes_key?: string;
  full_url?: string;
}

interface RawItem {
  type?: number;
  text_item?: { text?: string };
  image_item?: { aeskey?: string; media?: CdnMedia };
  file_item?: { file_name?: string; media?: CdnMedia };
  video_item?: { media?: CdnMedia };
  voice_item?: { media?: CdnMedia };
}

interface RawMessage {
  seq?: number;
  message_id?: string;
  from_user_id?: string;
  context_token?: string;
  create_time_ms?: number;
  item_list?: RawItem[];
}

interface GetUpdatesResp {
  ret?: number;
  errcode?: number;
  errmsg?: string;
  msgs?: RawMessage[];
  get_updates_buf?: string;
  longpolling_timeout_ms?: number;
}

interface QrcodeResp {
  ret?: number;
  errcode?: number;
  errmsg?: string;
  qrcode?: string;
  qrcode_img_content?: string;
}

interface QrcodeStatusResp {
  ret?: number;
  errcode?: number;
  errmsg?: string;
  status?: string;
  bot_token?: string;
  ilink_bot_id?: string;
  ilink_user_id?: string;
  baseurl?: string;
  redirect_host?: string;
}

interface UploadUrlResp {
  ret?: number;
  errcode?: number;
  errmsg?: string;
  upload_full_url?: string;
  upload_param?: string;
}

interface UploadedMedia {
  /** CDN 返回的下载凭证，对端据此取文件。 */
  downloadParam: string;
  /** 16 字节密钥的 hex 形式。 */
  aesKeyHex: string;
  /** 明文长度。 */
  plainSize: number;
  /** 密文长度（AES 补齐后）。 */
  cipherSize: number;
}

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

function ensureTrailingSlash(url: string): string {
  return url.endsWith('/') ? url : `${url}/`;
}

/** X-WECHAT-UIN: 随机 uint32 的十进制字符串再做 base64。 */
function randomWechatUin(): string {
  const uint32 = crypto.randomBytes(4).readUInt32BE(0);
  return Buffer.from(String(uint32), 'utf-8').toString('base64');
}

function generateClientId(): string {
  return `aicode-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
}

/** AES-128-ECB 密文长度：PKCS7 总是补到下一个 16 字节边界。 */
function aesEcbPaddedSize(plainSize: number): number {
  return Math.ceil((plainSize + 1) / 16) * 16;
}

function encryptAesEcb(plaintext: Buffer, key: Buffer): Buffer {
  const cipher = crypto.createCipheriv('aes-128-ecb', key, null);
  return Buffer.concat([cipher.update(plaintext), cipher.final()]);
}

function decryptAesEcb(ciphertext: Buffer, key: Buffer): Buffer {
  const decipher = crypto.createDecipheriv('aes-128-ecb', key, null);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

/**
 * CDNMedia.aes_key 有两种编码：
 *   - base64(16 字节裸密钥)        → 图片常见
 *   - base64(32 位 hex 字符串)     → 文件、语音、视频常见
 * 先按 base64 解一次，再按结果长度判断该不该二次 hex 解码。
 */
function parseAesKey(base64Key: string): Buffer {
  const decoded = Buffer.from(base64Key, 'base64');
  if (decoded.length === 16) return decoded;
  const ascii = decoded.toString('ascii');
  if (decoded.length === 32 && /^[0-9a-fA-F]{32}$/.test(ascii)) {
    return Buffer.from(ascii, 'hex');
  }
  throw new WeixinApiError(-1, `无法解析 aes_key（解出 ${decoded.length} 字节）`);
}

function buildDownloadUrl(encryptedQueryParam: string): string {
  return `${CDN_BASE_URL}/download?encrypted_query_param=${encodeURIComponent(encryptedQueryParam)}`;
}

function buildUploadUrl(uploadParam: string, filekey: string): string {
  return `${CDN_BASE_URL}/upload?encrypted_query_param=${encodeURIComponent(
    uploadParam
  )}&filekey=${encodeURIComponent(filekey)}`;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(finish, ms);
    function finish(): void {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    }
    signal?.addEventListener('abort', finish, { once: true });
  });
}

function apiError(resp: { ret?: number; errcode?: number; errmsg?: string }): WeixinApiError | undefined {
  const code = resp.errcode !== undefined && resp.errcode !== 0 ? resp.errcode : resp.ret;
  if (code === undefined || code === 0) return undefined;
  return new WeixinApiError(code, resp.errmsg ?? `接口返回 ${code}`);
}

// ---------------------------------------------------------------------------
// 扫码登录
// ---------------------------------------------------------------------------

export interface WeixinLoginCallbacks {
  /** 拿到（或刷新了）二维码链接。 */
  onQrcode: (qrcodeUrl: string) => void;
  /** 登录阶段变化：waiting / scanned / confirmed / expired / error。 */
  onStatus: (state: string, message: string) => void;
}

/**
 * 扫码登录。成功返回凭证，失败或被中止返回 undefined。
 * 调用方负责在后台启动它，并通过回调驱动界面。
 */
export async function loginWithQrcode(
  callbacks: WeixinLoginCallbacks,
  signal: AbortSignal
): Promise<WeixinCredential | undefined> {
  const commonHeaders = {
    'iLink-App-Id': ILINK_APP_ID,
    'iLink-App-ClientVersion': String(ILINK_APP_CLIENT_VERSION)
  };

  const fetchQrcode = async (): Promise<QrcodeResp> => {
    const response = await fetch(`${DEFAULT_BASE_URL}/ilink/bot/get_bot_qrcode?bot_type=3`, {
      method: 'POST',
      headers: { ...commonHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ local_token_list: [] }),
      signal
    });
    const text = await response.text();
    if (!response.ok) {
      throw new WeixinApiError(response.status, `获取二维码失败 HTTP ${response.status}: ${text.slice(0, 200)}`);
    }
    return JSON.parse(text) as QrcodeResp;
  };

  let current = await fetchQrcode();
  if (!current.qrcode || !current.qrcode_img_content) {
    throw new WeixinApiError(current.ret ?? -1, current.errmsg ?? '二维码响应缺少 qrcode 字段');
  }
  callbacks.onQrcode(current.qrcode_img_content);
  callbacks.onStatus('waiting', '用手机微信扫描二维码');

  const deadline = Date.now() + QR_TTL_MS;
  let baseUrl = DEFAULT_BASE_URL;
  let scanned = false;
  let refreshed = 0;

  while (!signal.aborted && Date.now() < deadline) {
    let resp: QrcodeStatusResp;
    try {
      const response = await fetch(
        `${baseUrl}/ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(current.qrcode!)}`,
        { headers: commonHeaders, signal }
      );
      const text = await response.text();
      if (!response.ok) {
        await sleep(1000, signal);
        continue;
      }
      resp = JSON.parse(text) as QrcodeStatusResp;
    } catch (error) {
      if (signal.aborted) break;
      // 长轮询超时与服务端网关超时都按「还没结果」处理，继续轮询
      await sleep(1000, signal);
      continue;
    }

    switch (resp.status) {
      case 'wait':
        break;
      case 'scaned':
        if (!scanned) {
          callbacks.onStatus('scanned', '已扫码，正在确认授权');
          scanned = true;
        }
        break;
      case 'scaned_but_redirect':
        if (resp.redirect_host) {
          baseUrl = `https://${resp.redirect_host}`;
        }
        break;
      case 'binded_redirect':
        callbacks.onStatus('error', '这个微信号已经绑定过别的通道，请先在手机上解绑');
        return undefined;
      case 'confirmed': {
        if (!resp.bot_token || !resp.ilink_bot_id) {
          callbacks.onStatus('error', '服务端确认了登录但没有下发凭证');
          return undefined;
        }
        callbacks.onStatus('confirmed', '登录成功');
        return {
          botToken: resp.bot_token,
          botId: resp.ilink_bot_id,
          userId: resp.ilink_user_id ?? '',
          baseUrl: resp.baseurl
        };
      }
      case 'expired': {
        refreshed += 1;
        if (refreshed > 3) {
          callbacks.onStatus('expired', '二维码多次过期，请重新发起登录');
          return undefined;
        }
        current = await fetchQrcode();
        if (current.qrcode_img_content) {
          callbacks.onQrcode(current.qrcode_img_content);
          callbacks.onStatus('waiting', '二维码已刷新，请重新扫描');
        }
        scanned = false;
        break;
      }
      default:
        break;
    }

    await sleep(1000, signal);
  }

  if (!signal.aborted) callbacks.onStatus('expired', '二维码已过期，请重新发起登录');
  return undefined;
}

// ---------------------------------------------------------------------------
// 通道
// ---------------------------------------------------------------------------

export interface WeixinChannelDeps {
  log?: (message: string, level?: 'debug' | 'info' | 'warn' | 'error') => void;
}

export class WeixinChannel {
  private credential: WeixinCredential;
  private deps: WeixinChannelDeps;
  private running = false;
  private connected = false;
  private abort: AbortController | null = null;
  private statusListener: StatusListener | null = null;
  private messageListeners: MessageListener[] = [];
  private expiredListener: (() => void) | null = null;

  /** 断点续传游标，服务端据此只推新消息。 */
  private syncBuf = '';
  private nextPollTimeoutMs = LONG_POLL_TIMEOUT_MS;

  /** 凭证被服务端判失效后置位，避免 stop() 再用废 token 发请求。 */
  private tokenStale = false;

  /** 重启后会重收一批最近的消息，用它挡掉重复处理。 */
  private seen = new Set<string>();
  private seenOrder: string[] = [];

  /** 每个对端最近一次的 context_token，回复时带上去。 */
  private contextTokens = new Map<string, string>();

  botId = '';

  constructor(credential: WeixinCredential, deps: WeixinChannelDeps = {}) {
    this.credential = credential;
    this.deps = deps;
    this.botId = credential.botId;
  }

  onMessage(listener: MessageListener): void {
    this.messageListeners.push(listener);
  }

  onStatus(listener: StatusListener): void {
    this.statusListener = listener;
  }

  /** 服务端判定 token 失效时触发，调用方应清掉本地凭证并回到扫码。 */
  onCredentialExpired(listener: () => void): void {
    this.expiredListener = listener;
  }

  private setStatus(state: string, detail?: string): void {
    this.connected = state === 'connected';
    this.statusListener?.(state, detail);
  }

  private log(message: string, level: 'debug' | 'info' | 'warn' | 'error' = 'info'): void {
    this.deps.log?.(message, level);
  }

  isConnected(): boolean {
    return this.running && this.connected;
  }

  private get baseUrl(): string {
    return this.credential.baseUrl?.trim() || DEFAULT_BASE_URL;
  }

  private get token(): string {
    return this.credential.botToken;
  }

  private baseInfo(): Record<string, string> {
    return { channel_version: ILINK_CHANNEL_VERSION, bot_agent: BOT_AGENT };
  }

  // -- 请求 ----------------------------------------------------------------

  private async request(opts: {
    endpoint: string;
    method?: 'GET' | 'POST';
    body?: unknown;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<string> {
    const method = opts.method ?? 'POST';
    const url = new URL(opts.endpoint, ensureTrailingSlash(this.baseUrl));
    const headers: Record<string, string> = {
      'iLink-App-Id': ILINK_APP_ID,
      'iLink-App-ClientVersion': String(ILINK_APP_CLIENT_VERSION)
    };
    if (method === 'POST') {
      headers['Content-Type'] = 'application/json';
      headers.AuthorizationType = 'ilink_bot_token';
      headers['X-WECHAT-UIN'] = randomWechatUin();
      headers.Authorization = `Bearer ${this.token}`;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), opts.timeoutMs ?? API_TIMEOUT_MS);
    const forward = (): void => controller.abort();
    opts.signal?.addEventListener('abort', forward, { once: true });

    try {
      const response = await fetch(url.toString(), {
        method,
        headers,
        body: method === 'POST' ? JSON.stringify(opts.body ?? {}) : undefined,
        signal: controller.signal
      });
      const text = await response.text();
      if (!response.ok) {
        throw new WeixinApiError(response.status, `${opts.endpoint} HTTP ${response.status}: ${text.slice(0, 200)}`);
      }
      return text;
    } finally {
      clearTimeout(timeout);
      opts.signal?.removeEventListener('abort', forward);
    }
  }

  private parse<T>(text: string, label: string): T {
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new WeixinApiError(-1, `${label}: 响应不是合法 JSON: ${text.slice(0, 200)}`);
    }
  }

  // -- 收发 ----------------------------------------------------------------

  private async getUpdates(signal: AbortSignal): Promise<GetUpdatesResp | null> {
    try {
      const text = await this.request({
        endpoint: 'ilink/bot/getupdates',
        body: { get_updates_buf: this.syncBuf, base_info: this.baseInfo() },
        timeoutMs: this.nextPollTimeoutMs,
        signal
      });
      const resp = this.parse<GetUpdatesResp>(text, 'getUpdates');
      if (!resp || (resp.msgs != null && !Array.isArray(resp.msgs)) ||
          (resp.ret == null && resp.errcode == null && !resp.msgs && resp.get_updates_buf == null)) {
        throw new WeixinApiError(-1, '微信轮询响应异常');
      }
      return resp;
    } catch (error) {
      // 本机长轮询到期并不代表服务端已确认登录。
      if (error instanceof Error && error.name === 'AbortError' && !signal.aborted) {
        return null;
      }
      throw error;
    }
  }

  private async sendMessage(userId: string, items: unknown[]): Promise<void> {
    const text = await this.request({
      endpoint: 'ilink/bot/sendmessage',
      body: {
        msg: {
          from_user_id: '',
          to_user_id: userId,
          client_id: generateClientId(),
          message_type: 2,
          message_state: 2,
          item_list: items,
          context_token: this.contextTokens.get(userId) || undefined
        },
        base_info: this.baseInfo()
      }
    });
    const failure = apiError(this.parse<{ ret?: number; errcode?: number; errmsg?: string }>(text, 'sendMessage'));
    if (failure) throw failure;
  }

  /** 把 CDN 媒体下载下来并解密。 */
  private async downloadMedia(media: CdnMedia, label: string): Promise<Buffer> {
    const url = media.full_url || (media.encrypt_query_param ? buildDownloadUrl(media.encrypt_query_param) : '');
    if (!url) throw new WeixinApiError(-1, `${label}: 消息里没有可下载的地址`);

    const response = await fetch(url);
    if (!response.ok) {
      throw new WeixinApiError(response.status, `${label}: CDN 下载失败 HTTP ${response.status}`);
    }
    const raw = Buffer.from(await response.arrayBuffer());
    if (raw.byteLength === 0) throw new WeixinApiError(-1, `${label}: CDN 返回空内容`);
    if (raw.byteLength > MEDIA_MAX_BYTES) throw new WeixinApiError(-1, `${label}: 文件超过 100 MB`);

    if (!media.aes_key) return raw;
    return decryptAesEcb(raw, parseAesKey(media.aes_key));
  }

  /** 从一条原始消息里抽出文本与可下载的附件。 */
  private async toInbound(raw: RawMessage): Promise<WeixinInbound | undefined> {
    const userId = raw.from_user_id ?? '';
    if (!userId) return undefined;

    const texts: string[] = [];
    const attachments: WeixinAttachment[] = [];

    for (const item of raw.item_list ?? []) {
      if (item.type === ITEM_TYPE.text && item.text_item?.text != null) {
        texts.push(item.text_item.text);
        continue;
      }

      if (item.type === ITEM_TYPE.image && item.image_item?.media) {
        const image = item.image_item;
        const media = { ...image.media };
        // 图片的密钥有时只在 image_item.aeskey（hex）里，转成 base64 统一处理
        if (!media.aes_key && image.aeskey) {
          media.aes_key = Buffer.from(image.aeskey, 'hex').toString('base64');
        }
        try {
          const buffer = await this.downloadMedia(media, 'image');
          attachments.push({ kind: 'image', name: `weixin-${Date.now()}.png`, buffer });
        } catch (error) {
          this.log(`下载图片失败: ${error instanceof Error ? error.message : String(error)}`, 'warn');
        }
        continue;
      }

      if (item.type === ITEM_TYPE.file && item.file_item?.media) {
        try {
          const buffer = await this.downloadMedia(item.file_item.media, 'file');
          attachments.push({
            kind: 'file',
            name: item.file_item.file_name || `weixin-${Date.now()}.bin`,
            buffer
          });
        } catch (error) {
          this.log(`下载文件失败: ${error instanceof Error ? error.message : String(error)}`, 'warn');
        }
        continue;
      }

      if (item.type === ITEM_TYPE.video && item.video_item?.media) {
        try {
          const buffer = await this.downloadMedia(item.video_item.media, 'video');
          attachments.push({ kind: 'file', name: `weixin-${Date.now()}.mp4`, buffer });
        } catch (error) {
          this.log(`下载视频失败: ${error instanceof Error ? error.message : String(error)}`, 'warn');
        }
        continue;
      }

      if (item.type === ITEM_TYPE.voice) {
        // 语音是 SILK 编码，转码要额外依赖，先把这件事明确告诉用户
        texts.push('（发来一条语音，暂时还听不了，麻烦转成文字）');
      }
    }

    const text = texts.join('\n').trim();
    if (!text && attachments.length === 0) return undefined;

    if (raw.context_token) {
      this.contextTokens.set(userId, raw.context_token);
    }

    return {
      kind: 'c2c',
      userId,
      text,
      messageId: raw.message_id ?? (raw.seq != null ? String(raw.seq) : undefined),
      contextToken: raw.context_token,
      attachments: attachments.length > 0 ? attachments : undefined
    };
  }

  /** 判断这条是否首次见到；重启后服务端会重推最近的消息。 */
  private firstTime(key: string): boolean {
    if (!key) return true;
    if (this.seen.has(key)) return false;
    this.seen.add(key);
    this.seenOrder.push(key);
    if (this.seenOrder.length > 500) {
      const oldest = this.seenOrder.shift();
      if (oldest) this.seen.delete(oldest);
    }
    return true;
  }

  // -- 生命周期 ------------------------------------------------------------

  start(): void {
    if (this.running) return;
    this.running = true;
    this.setStatus('connecting');
    void this.run();
  }

  private async run(): Promise<void> {
    const controller = new AbortController();
    this.abort = controller;
    let failures = 0;

    while (!controller.signal.aborted) {
      let resp: GetUpdatesResp | null;
      try {
        resp = await this.getUpdates(controller.signal);
        if (controller.signal.aborted) break;
        if (!resp) {
          this.setStatus('connecting');
          continue;
        }
      } catch (error) {
        if (controller.signal.aborted) break;
        failures += 1;
        const detail = error instanceof WeixinApiError && error.code > 0 ? `HTTP ${error.code}` : '请检查网络或服务响应';
        this.setStatus('error', `微信轮询失败，${detail}`);
        await sleep(failures >= MAX_CONSECUTIVE_FAILURES ? BACKOFF_DELAY_MS : RETRY_DELAY_MS, controller.signal);
        if (failures >= MAX_CONSECUTIVE_FAILURES) failures = 0;
        continue;
      }

      if (resp.longpolling_timeout_ms != null && resp.longpolling_timeout_ms > 0) {
        this.nextPollTimeoutMs = resp.longpolling_timeout_ms;
      }

      const failure = apiError(resp);
      if (failure) {
        if (failure.code === STALE_TOKEN_ERRCODE) {
          this.tokenStale = true;
          this.setStatus('idle', '登录凭证已失效，请重新扫码');
          this.running = false;
          this.expiredListener?.();
          break;
        }
        failures += 1;
        this.setStatus('error', `微信轮询失败，错误码 ${failure.code}`);
        await sleep(failures >= MAX_CONSECUTIVE_FAILURES ? BACKOFF_DELAY_MS : RETRY_DELAY_MS, controller.signal);
        if (failures >= MAX_CONSECUTIVE_FAILURES) failures = 0;
        continue;
      }

      failures = 0;
      this.setStatus('connected');

      if (resp.get_updates_buf) {
        this.syncBuf = resp.get_updates_buf;
      }

      for (const raw of resp.msgs ?? []) {
        if (controller.signal.aborted) return;
        if (!raw) continue;
        const key = raw.message_id ?? (raw.seq != null ? String(raw.seq) : '');
        if (!this.firstTime(key)) continue;

        let inbound: WeixinInbound | undefined;
        try {
          inbound = await this.toInbound(raw);
        } catch (error) {
          this.log(`解析消息失败: ${error instanceof Error ? error.message : String(error)}`, 'warn');
          continue;
        }
        if (controller.signal.aborted) return;
        if (!inbound) continue;

        // 派发后立刻回去收下一条：处理一条消息要等整轮 AI 执行，不能卡住长轮询
        for (const listener of this.messageListeners) {
          try {
            listener(inbound);
          } catch (error) {
            this.log(`消息处理出错: ${error instanceof Error ? error.message : String(error)}`, 'warn');
          }
        }
      }
    }
  }

  // -- 发送 ----------------------------------------------------------------

  async sendText(userId: string, text: string): Promise<void> {
    if (!text) return;
    await this.sendMessage(userId, [{ type: ITEM_TYPE.text, text_item: { text } }]);
  }

  /** 上传到 CDN 并换回下载凭证。 */
  private async uploadMedia(userId: string, kind: 'image' | 'file', buffer: Buffer): Promise<UploadedMedia> {
    if (buffer.byteLength > MEDIA_MAX_BYTES) {
      throw new WeixinApiError(-1, '文件超过 100 MB，微信侧收不下');
    }

    const plainSize = buffer.byteLength;
    const cipherSize = aesEcbPaddedSize(plainSize);
    const rawfilemd5 = crypto.createHash('md5').update(buffer).digest('hex');
    const filekey = crypto.randomBytes(16).toString('hex');
    const aesKey = crypto.randomBytes(16);

    const urlText = await this.request({
      endpoint: 'ilink/bot/getuploadurl',
      body: {
        filekey,
        media_type: UPLOAD_MEDIA_TYPE[kind],
        to_user_id: userId,
        rawsize: plainSize,
        rawfilemd5,
        filesize: cipherSize,
        no_need_thumb: true,
        aeskey: aesKey.toString('hex'),
        base_info: this.baseInfo()
      }
    });
    const urlResp = this.parse<UploadUrlResp>(urlText, 'getUploadUrl');
    const urlFailure = apiError(urlResp);
    if (urlFailure) throw urlFailure;

    const uploadFullUrl = urlResp.upload_full_url?.trim();
    const uploadParam = urlResp.upload_param;
    if (!uploadFullUrl && !uploadParam) {
      throw new WeixinApiError(-1, 'getUploadUrl 没有返回上传地址');
    }
    const cdnUrl = uploadFullUrl || buildUploadUrl(uploadParam!, filekey);

    const ciphertext = encryptAesEcb(buffer, aesKey);
    let lastError: Error | undefined;

    for (let attempt = 1; attempt <= UPLOAD_MAX_RETRIES; attempt += 1) {
      try {
        const response = await fetch(cdnUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: new Uint8Array(ciphertext)
        });
        if (response.status >= 400 && response.status < 500) {
          const detail = response.headers.get('x-error-message') ?? (await response.text());
          throw new WeixinApiError(response.status, `CDN 拒绝上传: ${detail.slice(0, 200)}`);
        }
        if (response.status !== 200) {
          const detail = response.headers.get('x-error-message') ?? `status ${response.status}`;
          throw new WeixinApiError(response.status, `CDN 上传失败: ${detail}`);
        }
        const downloadParam = response.headers.get('x-encrypted-param');
        if (!downloadParam) {
          throw new WeixinApiError(-1, 'CDN 响应缺少 x-encrypted-param');
        }
        return {
          downloadParam,
          aesKeyHex: aesKey.toString('hex'),
          plainSize,
          cipherSize
        };
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        // 4xx 是参数问题，重试没有意义
        if (error instanceof WeixinApiError && error.code >= 400 && error.code < 500) throw error;
        if (attempt < UPLOAD_MAX_RETRIES) await sleep(1000 * attempt);
      }
    }

    throw lastError ?? new WeixinApiError(-1, 'CDN 上传失败');
  }

  async sendMedia(
    userId: string,
    file: { name: string; base64: string; kind: 'image' | 'file' }
  ): Promise<void> {
    const buffer = Buffer.from(file.base64, 'base64');
    const uploaded = await this.uploadMedia(userId, file.kind, buffer);
    const media = {
      encrypt_query_param: uploaded.downloadParam,
      // 出站密钥按「base64(hex 字符串)」编码，与入站的第二种形式对应
      aes_key: Buffer.from(uploaded.aesKeyHex).toString('base64'),
      encrypt_type: 1
    };

    const item =
      file.kind === 'image'
        ? {
            type: ITEM_TYPE.image,
            image_item: { media, mid_size: uploaded.cipherSize }
          }
        : {
            type: ITEM_TYPE.file,
            file_item: { media, file_name: file.name, len: String(uploaded.plainSize) }
          };

    await this.sendMessage(userId, [item]);
  }

  /** 按来源回复，自动带上该对端的 context_token。 */
  async reply(target: WeixinInbound, text: string): Promise<void> {
    if (target.contextToken) {
      this.contextTokens.set(target.userId, target.contextToken);
    }
    await this.sendText(target.userId, text);
  }

  stop(): void {
    const wasRunning = this.running;
    this.running = false;
    this.abort?.abort();
    this.abort = null;

    // 告诉服务端本客户端下线，避免消息积压到已经关掉的通道。
    // 凭证已经失效时这次请求只会再吃一个 -14，没有意义。
    if (wasRunning && !this.tokenStale) {
      void this.request({
        endpoint: 'ilink/bot/msg/notifystop',
        body: { base_info: this.baseInfo() },
        timeoutMs: 5000
      }).catch(() => undefined);
    }

    this.setStatus('stopped');
  }
}
