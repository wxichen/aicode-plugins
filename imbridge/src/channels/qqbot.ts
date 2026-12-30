/**
 * QQ 官方机器人通道。
 *
 * 用 AppID + AppSecret 换 AccessToken，再走 WebSocket 网关长连接收发事件，
 * 不需要任何外部程序，也不需要公网 IP。
 *
 * 协议要点：
 * - AccessToken 有效期 7200 秒，过期前需自行刷新
 * - 网关先下发 op 10 Hello，再发 op 2 Identify 鉴权
 * - 需按 heartbeat_interval 周期发 op 1 心跳，携带最新 s
 * - 收到 op 7 重连、op 9 鉴权失败
 * - 事件包 op 0，t 为事件类型，d 为内容
 */

const API_BASE = 'https://api.bot.qq.com';

/** 事件订阅位。 */
const INTENTS = {
  /** 单聊、群 @、好友增删等 C2C/GROUP 事件 */
  GROUP_AND_C2C: 1 << 25
};

export interface QQBotConfig {
  appId: string;
  appSecret: string;
}

export const DEFAULT_QQBOT_CONFIG: QQBotConfig = {
  appId: '',
  appSecret: ''
};

/** 用户发来的附件（图片或文件）。 */
export interface QQAttachment {
  kind: 'image' | 'file';
  /** 原始文件名。 */
  name: string;
  url: string;
  /** 落盘后的绝对路径；下载失败时为 undefined。 */
  path?: string;
  size?: number;
}


/** QQ 事件的 attachments 里，图片/文件都以 contentType 区分。 */
function parseAttachments(raw: unknown): QQAttachment[] {
  if (!Array.isArray(raw)) return [];
  const list: QQAttachment[] = [];

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const url = typeof record.url === 'string' ? record.url : '';
    if (!url) continue;

    const contentType = String(record.content_type ?? record.contentType ?? '').toLowerCase();
    const isImage = contentType.includes('image');
    const name = typeof record.filename === 'string' && record.filename
      ? record.filename
      : isImage
        ? `image-${Date.now()}.png`
        : `file-${Date.now()}`;

    list.push({
      kind: isImage ? 'image' : 'file',
      name,
      url,
      size: typeof record.size === 'number' ? record.size : undefined
    });
  }

  return list;
}

/**
 * 剥掉群消息正文里的 @ 标记。
 * 平台会把 @机器人 写成 `<@!openid>` 这种形式，留着会变成交给会话的噪声。
 */
function stripAtMentions(text: string): string {
  return text.replace(/<@!?[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

export interface QQInbound {
  /** 会话类型：c2c 单聊、group 群聊。 */
  kind: 'c2c' | 'group';
  /** 发送者 openid。 */
  userId: string;
  /** 群 openid（群聊时）。 */
  groupId?: string;
  /** 纯文本内容。 */
  text: string;
  /** 被动回复所需的 msg_id。 */
  messageId?: string;
  /** 事件 id，部分场景用它做被动回复。 */
  eventId?: string;
  /** 用户发来的图片/文件，已下载到工作区。 */
  attachments?: QQAttachment[];
}

interface AccessToken {
  value: string;
  expiresAt: number;
}

type StatusListener = (state: string, detail?: string) => void;
type MessageListener = (message: QQInbound) => void;

const TOKEN_REFRESH_MARGIN_MS = 60 * 1000;
const RECONNECT_MIN_MS = 2000;
const RECONNECT_MAX_MS = 60000;

export class QQBotApiError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.name = 'QQBotApiError';
    this.code = code;
  }
}

function parseJson<T>(text: string): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new QQBotApiError(-1, `响应不是合法 JSON: ${text.slice(0, 200)}`);
  }
}

export class QQBotChannel {
  private config: QQBotConfig;
  private token: AccessToken | null = null;
  private socket: WebSocket | null = null;
  private running = false;
  private attempt = 0;
  private handshakeTimer: ReturnType<typeof setTimeout> | null = null;
  private awaitingAck = false;
  private reconnectMs = RECONNECT_MIN_MS;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private seq: number | null = null;
  private sessionId: string | null = null;
  /** 所有收到的消息（含非主人），由上层决定是否响应。 */
  private messageListeners: MessageListener[] = [];
  private statusListener: StatusListener | null = null;
  /** 机器人自身 id，用于识别 READY。 */
  selfId = '';
  botName = '';

  constructor(config: QQBotConfig) {
    this.config = config;
  }

  onMessage(listener: MessageListener): void {
    this.messageListeners.push(listener);
  }

  onStatus(listener: StatusListener): void {
    this.statusListener = listener;
  }

  private setStatus(state: string, detail?: string): void {
    this.statusListener?.(state, detail);
  }

  isConnected(): boolean {
    return this.socket?.readyState === 1 && Boolean(this.sessionId);
  }

  /** 换取 AccessToken，提前 60 秒刷新。 */
  private async ensureToken(force = false): Promise<string> {
    if (!force && this.token && Date.now() < this.token.expiresAt - TOKEN_REFRESH_MARGIN_MS) {
      return this.token.value;
    }
    if (!this.config.appId.trim() || !this.config.appSecret.trim()) {
      throw new QQBotApiError(-1, '请先填写 AppID 与 AppSecret');
    }

    const response = await fetch(`${API_BASE}/app/getAppAccessToken`, {
      signal: AbortSignal.timeout(15000),
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: this.config.appId.trim(), clientSecret: this.config.appSecret.trim() })
    });
    const text = await response.text();
    if (!response.ok) {
      throw new QQBotApiError(response.status, `获取 token 失败 HTTP ${response.status}: ${text.slice(0, 200)}`);
    }
    const data = parseJson<{ access_token?: string; expires_in?: number | string; code?: number; message?: string }>(text);
    if (!data.access_token) {
      throw new QQBotApiError(data.code ?? -1, data.message ?? '响应中没有 access_token');
    }
    const ttl = Number(data.expires_in ?? 7200) * 1000;
    this.token = { value: data.access_token, expiresAt: Date.now() + ttl };
    return this.token.value;
  }

  /** 取网关地址。 */
  private async fetchGateway(token: string): Promise<string> {
    const response = await fetch(`${API_BASE}/gateway`, {
      signal: AbortSignal.timeout(15000),
      headers: { Authorization: `QQBot ${token}` }
    });
    const text = await response.text();
    if (!response.ok) {
      throw new QQBotApiError(response.status, `获取网关失败 HTTP ${response.status}: ${text.slice(0, 200)}`);
    }
    const data = parseJson<{ url?: string }>(text);
    if (!data.url) throw new QQBotApiError(-1, '网关响应缺少 url');
    return data.url;
  }

  /**
   * 上传富媒体并取得 file_info，再以 msg_type=7 发出。
   * 单聊与群聊的上传端点不互通，这里只走单聊。
   */
  async sendC2CMedia(
    openid: string,
    file: { name: string; base64: string; kind: 'image' | 'file' },
    msgId?: string
  ): Promise<void> {
    const token = await this.ensureToken();

    const uploadResponse = await fetch(`${API_BASE}/v2/users/${encodeURIComponent(openid)}/files`, {
      method: 'POST',
      headers: { Authorization: `QQBot ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        // 1=图片(png/jpg) 4=任意文件；语音/视频暂不支持
        file_type: file.kind === 'image' ? 1 : 4,
        file_name: file.name,
        file_data: file.base64,
        srv_send_msg: false
      })
    });

    const uploadText = await uploadResponse.text();
    if (!uploadResponse.ok) {
      throw new QQBotApiError(
        uploadResponse.status,
        `上传失败 HTTP ${uploadResponse.status}: ${uploadText.slice(0, 200)}`
      );
    }

    const uploaded = parseJson<{ file_info?: string; code?: number; message?: string }>(uploadText);
    if (!uploaded.file_info) {
      throw new QQBotApiError(uploaded.code ?? -1, uploaded.message ?? '上传响应缺少 file_info');
    }

    const body: Record<string, unknown> = {
      msg_type: 7,
      media: { file_info: uploaded.file_info }
    };
    if (msgId) {
      body.msg_id = msgId;
      body.msg_seq = this.nextSeq(msgId);
    }

    const response = await fetch(`${API_BASE}/v2/users/${encodeURIComponent(openid)}/messages`, {
      method: 'POST',
      headers: { Authorization: `QQBot ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const text = await response.text();
    if (!response.ok) {
      throw new QQBotApiError(response.status, `发送失败 HTTP ${response.status}: ${text.slice(0, 200)}`);
    }
  }

  /** 发送一条私聊消息。 */
  async sendC2C(openid: string, text: string, msgId?: string): Promise<void> {
    await this.postMessage(`/v2/users/${encodeURIComponent(openid)}/messages`, text, msgId);
  }

  /** 发送一条群消息。 */
  async sendGroup(groupOpenid: string, text: string, msgId?: string): Promise<void> {
    await this.postMessage(`/v2/groups/${encodeURIComponent(groupOpenid)}/messages`, text, msgId);
  }

  /**
   * 往群里发图片/文件。
   * 群的上传端点是 `/v2/groups/<群>/files`，与单聊的 `/v2/users/<openid>/files` 不互通，
   * 拿单聊上传的 file_info 发群消息会被平台拒掉。
   */
  async sendGroupMedia(
    groupOpenid: string,
    file: { name: string; base64: string; kind: 'image' | 'file' },
    msgId?: string
  ): Promise<void> {
    const token = await this.ensureToken();

    const uploadResponse = await fetch(`${API_BASE}/v2/groups/${encodeURIComponent(groupOpenid)}/files`, {
      method: 'POST',
      headers: { Authorization: `QQBot ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        file_type: file.kind === 'image' ? 1 : 4,
        file_name: file.name,
        file_data: file.base64,
        srv_send_msg: false
      })
    });

    const uploadText = await uploadResponse.text();
    if (!uploadResponse.ok) {
      throw new QQBotApiError(
        uploadResponse.status,
        `群文件上传失败 HTTP ${uploadResponse.status}: ${uploadText.slice(0, 200)}`
      );
    }

    const uploaded = parseJson<{ file_info?: string; code?: number; message?: string }>(uploadText);
    if (!uploaded.file_info) {
      throw new QQBotApiError(uploaded.code ?? -1, uploaded.message ?? '上传响应缺少 file_info');
    }

    const body: Record<string, unknown> = {
      msg_type: 7,
      media: { file_info: uploaded.file_info }
    };
    if (msgId) {
      body.msg_id = msgId;
      body.msg_seq = this.nextSeq(msgId);
    }

    const response = await fetch(`${API_BASE}/v2/groups/${encodeURIComponent(groupOpenid)}/messages`, {
      method: 'POST',
      headers: { Authorization: `QQBot ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const text = await response.text();
    if (!response.ok) {
      throw new QQBotApiError(response.status, `群文件发送失败 HTTP ${response.status}: ${text.slice(0, 200)}`);
    }
  }

  /**
   * 同一个 msg_id 的被动回复要递增 msg_seq，重复用相同值会被平台去重（40054005）。
   * 按 msgId 记录已用序号，新一轮对话自然重置。
   */
  private seqByMsgId = new Map<string, number>();

  private nextSeq(msgId: string): number {
    const used = this.seqByMsgId.get(msgId) ?? 0;
    const next = used + 1;
    // 只保留最近的少量条目，避免长期运行堆积
    if (this.seqByMsgId.size > 200) this.seqByMsgId.clear();
    this.seqByMsgId.set(msgId, next);
    return next;
  }

  private async postMessage(path: string, text: string, msgId?: string): Promise<void> {
    const token = await this.ensureToken();
    const body: Record<string, unknown> = { content: text, msg_type: 0 };
    if (msgId) {
      body.msg_id = msgId;
      body.msg_seq = this.nextSeq(msgId);
    }
    const response = await fetch(`${API_BASE}${path}`, {
      method: 'POST',
      headers: {
        Authorization: `QQBot ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    });
    const raw = await response.text();
    if (!response.ok) {
      throw new QQBotApiError(response.status, `发送失败 HTTP ${response.status}: ${raw.slice(0, 200)}`);
    }
    if (raw.trim()) {
      const data = parseJson<{ code?: number; message?: string }>(raw);
      if (typeof data.code === 'number' && data.code !== 0) {
        throw new QQBotApiError(data.code, data.message ?? '发送失败');
      }
    }
  }

  /** 按来源回复。 */
  async reply(target: QQInbound, text: string): Promise<void> {
    if (target.kind === 'group' && target.groupId) {
      await this.sendGroup(target.groupId, text, target.messageId);
      return;
    }
    await this.sendC2C(target.userId, text, target.messageId);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    void this.connect();
  }

  private async connect(): Promise<void> {
    if (!this.running) return;
    const attempt = ++this.attempt;
    this.setStatus('connecting');

    let token: string;
    let url: string;
    try {
      token = await this.ensureToken();
      if (attempt !== this.attempt) return;
      url = await this.fetchGateway(token);
    } catch (error) {
      if (attempt !== this.attempt) return;
      const code = error instanceof QQBotApiError ? error.code : 0;
      if (code === 401) this.token = null;
      this.setStatus('error', code ? `QQ 连接失败，错误码 ${code}` : 'QQ 连接失败，请检查网络');
      this.scheduleReconnect();
      return;
    }

    if (attempt !== this.attempt) return;

    let socket: WebSocket;
    try {
      const Socket: typeof WebSocket = globalThis.WebSocket ?? require('ws');
      socket = new Socket(url);
    } catch {
      this.setStatus('error', '创建 QQ 网关连接失败');
      this.scheduleReconnect();
      return;
    }

    this.socket = socket;
    let identified = false;
    this.handshakeTimer = setTimeout(() => this.disconnect(socket, 'error', 'QQ 网关握手超时'), 30000);

    socket.addEventListener('message', (event) => {
      if (socket !== this.socket) return;
      const raw = typeof event.data === 'string' ? event.data : '';
      if (!raw) return;
      let payload: { op?: number; d?: unknown; s?: number; t?: string };
      try {
        payload = JSON.parse(raw) as typeof payload;
      } catch {
        return;
      }
      if (!payload) return;
      const op = payload.op;

      if (typeof payload.s === 'number') this.seq = payload.s;

      if (op === 10) {
        // Hello：开始心跳并鉴权
        const interval = Number((payload.d as { heartbeat_interval?: number })?.heartbeat_interval ?? 30000);
        this.startHeartbeat(socket, interval);
        this.send({
          op: 2,
          d: {
            token: `QQBot ${token}`,
            intents: INTENTS.GROUP_AND_C2C,
            shard: [0, 1],
            properties: { $os: 'linux', $browser: 'aicode', $device: 'aicode' }
          }
        });
        identified = true;
        return;
      }

      if (op === 11) {
        this.awaitingAck = false;
        return;
      }

      if (op === 7 || op === 9) {
        if (op === 9) this.token = null;
        this.disconnect(socket, 'disconnected', op === 9 ? '鉴权失败，请检查 AppID/AppSecret' : '服务端要求重连');
        return;
      }

      if (op !== 0 || !identified) return;

      const type = String(payload.t ?? '');
      if (type === 'READY' || type === 'RESUMED') {
        if (type === 'READY') {
          const d = payload.d as { session_id?: string; user?: { id?: string; username?: string } };
          if (!d?.session_id) return;
          this.sessionId = d.session_id;
          this.selfId = d.user?.id ?? '';
          this.botName = d.user?.username ?? '';
        } else {
          this.sessionId = 'resumed';
        }
        if (this.handshakeTimer) clearTimeout(this.handshakeTimer);
        this.handshakeTimer = null;
        this.reconnectMs = RECONNECT_MIN_MS;
        this.setStatus('connected');
        return;
      }

      if (this.isConnected()) this.handleEvent(type, payload.d);
    });

    socket.addEventListener('close', (event) => {
      this.disconnect(socket, identified ? 'disconnected' : 'error',
        `${identified ? '连接关闭' : '网关拒绝连接'} code=${event.code}`);
    });

    socket.addEventListener('error', () => {
      this.disconnect(socket, 'error', 'QQ 网关连接异常');
    });
  }

  private handleEvent(type: string, d: unknown): void {
    const data = d as Record<string, unknown> | undefined;
    if (!data) return;

    let inbound: QQInbound | undefined;

    if (type === 'C2C_MESSAGE_CREATE') {
      const author = data.author as { user_openid?: string; id?: string } | undefined;
      const userId = author?.user_openid ?? author?.id ?? '';
      const text = String(data.content ?? '').trim();
      const attachments = parseAttachments(data.attachments);
      // 只有附件、没有文字的消息也要收下
      if (userId && (text || attachments.length > 0)) {
        inbound = {
          kind: 'c2c',
          userId,
          text,
          messageId: data.id != null ? String(data.id) : undefined,
          attachments: attachments.length > 0 ? attachments : undefined
        };
      }
    }

    // 群聊只有被 @ 到机器人才会收到事件；正文里带着 <@!bot> 标记，要先剥掉
    if (type === 'GROUP_AT_MESSAGE_CREATE') {
      const groupId = String(data.group_openid ?? '').trim();
      const author = data.author as { member_openid?: string; user_openid?: string; id?: string } | undefined;
      const userId = (author?.member_openid ?? author?.user_openid ?? author?.id ?? '').trim();
      const text = stripAtMentions(String(data.content ?? ''));
      const attachments = parseAttachments(data.attachments);
      // 白名单判定交给上层：这里只负责把事件翻译成统一结构
      if (groupId && userId) {
        inbound = {
          kind: 'group',
          userId,
          groupId,
          text,
          messageId: data.id != null ? String(data.id) : undefined,
          attachments: attachments.length > 0 ? attachments : undefined
        };
      }
    }

    if (!inbound) return;
    for (const listener of this.messageListeners) {
      try {
        listener(inbound);
      } catch {
        // 单个监听器出错不影响其他
      }
    }
  }

  private startHeartbeat(socket: WebSocket, interval: number): void {
    this.stopHeartbeat();
    const period = Number.isFinite(interval) ? Math.max(5000, interval) : 30000;
    this.heartbeatTimer = setInterval(() => {
      if (socket !== this.socket) return;
      if (this.awaitingAck) return this.disconnect(socket, 'disconnected', 'QQ 网关心跳超时');
      this.awaitingAck = true;
      this.send({ op: 1, d: this.seq });
    }, period);
  }

  private stopHeartbeat(): void {
    this.awaitingAck = false;
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private send(payload: Record<string, unknown>): void {
    if (this.socket?.readyState !== 1) return;
    try {
      this.socket.send(JSON.stringify(payload));
    } catch {
      // 失败交给 close
    }
  }

  private disconnect(socket: WebSocket, state: string, detail: string): void {
    if (socket !== this.socket) return;
    this.closeSocket();
    this.setStatus(state, detail);
    this.scheduleReconnect();
  }

  private closeSocket(): void {
    const socket = this.socket;
    this.socket = null;
    this.sessionId = null;
    this.seq = null;
    if (this.handshakeTimer) clearTimeout(this.handshakeTimer);
    this.handshakeTimer = null;
    this.stopHeartbeat();
    if (socket && socket.readyState < 2) {
      try {
        socket.close();
      } catch {
        // 连接可能正在关闭。
      }
    }
  }

  private scheduleReconnect(): void {
    if (!this.running) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const delay = this.reconnectMs;
    this.reconnectMs = Math.min(this.reconnectMs * 2, RECONNECT_MAX_MS);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
  }

  stop(): void {
    this.running = false;
    this.attempt++;
    this.reconnectMs = RECONNECT_MIN_MS;
    this.closeSocket();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.setStatus('stopped');
  }
}
