import { definePlugin, hostCall } from '@jieapi/plugin-sdk';
import { QQBotChannel, type QQInbound } from './channels/qqbot.js';
import {
  WeixinChannel,
  loginWithQrcode,
  type WeixinInbound
} from './channels/weixin.js';
import { handleInbound, formatApprovalMessage, pendingApprovalCount } from './bridge/router.js';
import { toPlainText } from './bridge/format.js';
import { createBindTask, waitForBind } from './channels/qqBind.js';
import {
  saveAttachment,
  buildAttachmentPrompt,
  resolveWorkspace,
  readFileAsBase64,
  type InboundAttachment
} from './bridge/attachments.js';
import { reviewPermission, clearAllPending, type PendingApproval } from './approvals.js';
import {
  loadConfig,
  loadAppSecret,
  saveAppSecret,
  saveConfig,
  loadBindings,
  loadWeixinCredential,
  saveWeixinCredential,
  clearWeixinCredential,
  normalizeIdList,
  mergeReplyMode,
  isSourceAllowed,
  type BridgeConfig,
  type ChannelKind,
  type ReplyMode
} from './store.js';

// ---------------------------------------------------------------------------
// 运行态
// ---------------------------------------------------------------------------

/** QQ 与微信可以同时在线；这里按通道分别持有实例与运行态。 */
type AnyChannel = QQBotChannel | WeixinChannel;

interface ChannelRuntime {
  channel: AnyChannel | null;
  status: string;
  error: string;
  lastMessageAt: number;
  /** 最近一次收到消息的对端 id，用于让用户在配置页找到自己的 id。 */
  lastSenderId: string;
  connectedAt: number;
}

function emptyRuntime(): ChannelRuntime {
  return { channel: null, status: 'idle', error: '', lastMessageAt: 0, lastSenderId: '', connectedAt: 0 };
}

const runtimes: Record<ChannelKind, ChannelRuntime> = {
  qq: emptyRuntime(),
  weixin: emptyRuntime()
};

/** 微信扫码登录的进行中状态，供配置页轮询展示。 */
const weixinLogin = {
  active: false,
  qrcode: '',
  phase: '',
  message: ''
};
let weixinLoginAbort: AbortController | null = null;

/** QQ 扫码绑定的进行中状态。 */
const qqBind = {
  active: false,
  qrcode: '',
  phase: '',
  message: ''
};
let qqBindAbort: AbortController | null = null;

function setStatus(kind: ChannelKind, next: string, error = ''): void {
  runtimes[kind].status = next;
  runtimes[kind].error = error;
}

/** 两个通道的状态合并成一个徽标：两个都连上才算 connected，部分连上算 partial。 */
function overallStatus(): string {
  const active = (Object.keys(runtimes) as ChannelKind[]).filter((k) => runtimes[k].channel !== null);
  if (active.length === 0) return 'idle';
  const connected = active.filter((k) => runtimes[k].status === 'connected');
  if (connected.length === active.length) return 'connected';
  if (connected.length > 0) return 'partial';
  return runtimes[active[0]].status;
}

function overallError(): string {
  return (Object.keys(runtimes) as ChannelKind[])
    .map((k) => runtimes[k].error)
    .filter(Boolean)
    .join('；');
}

async function log(message: string, level: 'debug' | 'info' | 'warn' | 'error' = 'info'): Promise<void> {
  await hostCall('host.log', { level, message: message.slice(0, 2000), tag: 'imbridge' }).catch(() => undefined);
}

async function handleInboundMessage(kind: ChannelKind, message: QQInbound | WeixinInbound): Promise<void> {
  const config = await loadConfig();
  const runtime = runtimes[kind];

  runtime.lastMessageAt = Date.now();
  runtime.lastSenderId = message.userId;
  // QQ 用 c2c、微信用 wx 做前缀，两边的绑定互不干扰
  const peerId = kind === 'weixin' ? `wx:${message.userId}` : `c2c:${message.userId}`;

  // 白名单默认是空的，必须先让用户把自己的 id 填进去。
  // 不回复任何内容：机器人还没公开时，回一句话就等于告诉陌生人「这里活着」。
  if (!isSourceAllowed(kind, message.userId, config.allowList)) {
    await log(`${kind} 拒绝未授权来源 ${message.userId.slice(0, 24)}`, 'warn');
    return;
  }

  // 纯转发：不对消息做意图判断，也不调任何模型，直接交给会话
  if (config.typingHint) {
    await replyTo(kind, message, '正在处理…').catch(() => undefined);
  }

  // 附件先落到工作区，再以 @相对路径 拼进指令交给会话
  let promptText = message.text;
  const attachments = message.attachments ?? [];
  if (attachments.length > 0) {
    const workspace = await resolveWorkspace();
    const saved: Array<{ relPath: string; kind: 'image' | 'file'; name: string }> = [];
    for (const attachment of attachments) {
      const stored = await saveAttachment(attachment as InboundAttachment, workspace);
      if (stored) {
        saved.push({ relPath: stored.relPath, kind: attachment.kind, name: attachment.name });
      }
    }
    if (saved.length === 0) {
      await replyTo(kind, message, '附件没能下载下来，可能是链接已过期，重新发一次试试。');
      return;
    }
    if (saved.length < attachments.length) {
      await replyTo(kind, message, `有 ${attachments.length - saved.length} 个附件没下载成功，其余已收到。`);
    }
    promptText = buildAttachmentPrompt(message.text, saved);
  }

  await handleInbound({
    peerId,
    channel: kind,
    text: promptText,
    send: async (reply, isFinal) => {
      if (!runtimes[kind].channel) throw new Error('通道未连接');
      await replyTo(kind, message, reply, isFinal === true);
    },
    typing: async () => {
      // 两个通道都没有可靠的输入状态接口，已用文本提示代替
    },
    sendFile: (path: string) => sendFileToPeer(kind, message, path)
  });
}

/**
 * 官方机器人对同一个 msg_id 的被动回复有次数上限（单聊 4 条），
 * 超出后发送会失败。这里在额度用尽时把剩余内容合并到最后一条，
 * 并提示用户重新发消息继续。
 *
 * 微信那条通道没有这个限制，所以下面按通道分开处理。
 */
/**
 * 官方机器人对同一个 msg_id 的被动回复最多 4 条（60 分钟窗口）。
 *
 * 边跑边推时过程消息会抢占额度，到最后结论反而发不出去。
 * 所以留一条专门给结论：过程最多用前 3 条，第 4 条留给最终回复。
 */
const MAX_REPLIES_PER_MSG = 4;
/** 留给最终结论的那一条，过程消息不能占用。 */
const RESERVED_FOR_FINAL = 1;
/** 过程消息可用的条数上限。 */
const MAX_PROGRESS_REPLIES = MAX_REPLIES_PER_MSG - RESERVED_FOR_FINAL;

const replyCountByMsg = new Map<string, number>();

/** 取某个 messageId 已用掉的回复条数。 */
function usedReplies(messageId: string): number {
  return replyCountByMsg.get(messageId) ?? 0;
}

/**
 * 发一条消息。
 * isFinal 表示这是本轮的最后结论：允许用掉预留的那一条。
 * 非结论消息在额度用满 MAX_PROGRESS_REPLIES 后会被丢弃（并记日志），
 * 保证结论一定发得出去。
 */
async function sendWithinQuota(
  message: QQInbound,
  text: string,
  isFinal = false
): Promise<void> {
  const key = message.messageId ?? '';
  const ch = runtimes.qq.channel;
  if (!key || !ch || ch instanceof WeixinChannel) return;

  const used = usedReplies(key);
  if (replyCountByMsg.size > 200) replyCountByMsg.clear();

  const limit = isFinal ? MAX_REPLIES_PER_MSG : MAX_PROGRESS_REPLIES;

  if (used >= limit) {
    if (!isFinal) {
      // 过程消息额度用完：静默跳过，把最后一条留给结论
      await log(`消息 ${key} 的过程额度已用尽，跳过「${text.slice(0, 40)}」，保留末条给结论`, 'warn');
      return;
    }
    await log(`消息 ${key} 的被动回复额度已全部用尽，结论未能发出`, 'error');
    throw new Error('本次回复条数已达平台上限，请重新发一条消息继续');
  }

  const isLast = used === MAX_REPLIES_PER_MSG - 1;
  const body = isLast ? `${text}

（已达单条消息的回复上限，如需继续请再发一条）` : text;

  replyCountByMsg.set(key, used + 1);
  await ch.reply(message, body);
}

/**
 * 回一条文本。
 * QQ 和微信都不渲染 Markdown，统一先转纯文本再发。
 */
async function replyTo(
  kind: ChannelKind,
  message: QQInbound | WeixinInbound,
  text: string,
  isFinal = false
): Promise<void> {
  const ch = runtimes[kind].channel;
  if (!ch) throw new Error('通道未连接');

  const plain = toPlainText(text);
  if (!plain) return;

  if (kind === 'weixin') {
    await (ch as WeixinChannel).reply(message as WeixinInbound, plain);
    return;
  }

  const qq = message as QQInbound;
  if (qq.kind !== 'c2c') return;
  await sendWithinQuota(qq, plain, isFinal);
}

async function startChannel(kind: ChannelKind): Promise<{ ok: boolean; message: string }> {
  const config = await loadConfig();
  if (kind === 'weixin') return startWeixinChannel();

  const secret = await loadAppSecret();
  if (!config.qqbot.appId.trim()) {
    setStatus('qq', 'idle', '尚未填写 AppID');
    return { ok: false, message: '请先填写 AppID' };
  }
  if (!secret.trim()) {
    setStatus('qq', 'idle', '尚未填写 AppSecret');
    return { ok: false, message: '请先填写 AppSecret' };
  }

  stopChannel('qq');

  const ch = new QQBotChannel({ appId: config.qqbot.appId, appSecret: secret });

  ch.onStatus((state, detail) => {
    const runtime = runtimes.qq;
    if (state === 'connected') {
      if (!runtime.connectedAt) runtime.connectedAt = Date.now();
      setStatus('qq', 'connected');
    } else if (state === 'stopped') {
      setStatus('qq', 'stopped');
    } else {
      setStatus('qq', state, detail ?? '');
      if (detail) void log(`[qq] ${state}: ${detail}`, state === 'error' ? 'error' : 'warn');
    }
  });

  ch.onMessage((message) => {
    void handleInboundMessage('qq', message).catch(async (error) => {
      const detail = error instanceof Error ? error.message : String(error);
      runtimes.qq.error = detail.slice(0, 300);
      await log(`处理消息失败: ${detail.slice(0, 300)}`, 'warn');
    });
  });

  runtimes.qq.channel = ch;
  ch.start();
  setStatus('qq', 'connecting');
  return { ok: true, message: '正在连接 QQ 网关' };
}

/** 停掉指定通道；不影响另一个。 */
function stopChannel(kind: ChannelKind): void {
  const runtime = runtimes[kind];
  if (runtime.channel) {
    runtime.channel.stop();
    runtime.channel = null;
  }
}

/** 用已保存的凭证启动微信通道。凭证缺失或失效时把状态置成需要扫码。 */
async function startWeixinChannel(): Promise<{ ok: boolean; message: string }> {
  const credential = await loadWeixinCredential();
  if (!credential) {
    setStatus('weixin', 'idle', '尚未扫码登录微信');
    return { ok: false, message: '请先扫码登录微信' };
  }

  stopChannel('weixin');

  const ch = new WeixinChannel(credential, {
    log: (message, level) => void log(`[weixin] ${message}`, level)
  });

  ch.onStatus((state, detail) => {
    const runtime = runtimes.weixin;
    if (state === 'connected') {
      if (!runtime.connectedAt) runtime.connectedAt = Date.now();
      setStatus('weixin', 'connected');
    } else if (state === 'stopped') {
      setStatus('weixin', 'stopped');
    } else {
      setStatus('weixin', state, detail ?? '');
      if (detail) void log(`[weixin] ${state}: ${detail}`, state === 'error' ? 'error' : 'warn');
    }
  });
  ch.onMessage((message) => {
    void handleInboundMessage('weixin', message).catch(async (error) => {
      const detail = error instanceof Error ? error.message : String(error);
      runtimes.weixin.error = detail.slice(0, 300);
      await log(`处理消息失败: ${detail.slice(0, 300)}`, 'warn');
    });
  });
  ch.onCredentialExpired(() => {
    // 凭证被服务端判失效：清掉登录态，界面回到扫码引导
    void (async () => {
      await clearWeixinCredential();
      await saveConfig({ weixin: { botId: '', userId: '' } });
      runtimes.weixin.connectedAt = 0;
      runtimes.weixin.channel = null;
    })();
  });

  runtimes.weixin.channel = ch;
  ch.start();
  setStatus('weixin', 'connecting');
  return { ok: true, message: '正在连接微信' };
}

/** 按配置启动所有已启用的通道。 */
async function startEnabledChannels(): Promise<string[]> {
  const config = await loadConfig();
  const started: string[] = [];
  if (config.channels.qq) {
    const result = await startChannel('qq');
    if (result.ok) started.push('QQ');
  }
  if (config.channels.weixin) {
    const result = await startChannel('weixin');
    if (result.ok) started.push('微信');
  }
  return started;
}

/** 拉起扫码登录；界面通过轮询取二维码。 */
async function startWeixinLogin(): Promise<{ ok: boolean; message: string }> {
  if (weixinLogin.active) {
    return { ok: true, message: '二维码已就绪，用微信扫码' };
  }

  stopChannel('weixin');
  weixinLogin.active = true;
  weixinLogin.qrcode = '';
  weixinLogin.phase = 'starting';
  weixinLogin.message = '正在向微信申请二维码';
  setStatus('weixin', 'idle', '');

  const controller = new AbortController();
  weixinLoginAbort = controller;

  void (async () => {
    try {
      const credential = await loginWithQrcode(
        {
          onQrcode: (url) => {
            weixinLogin.qrcode = url;
          },
          onStatus: (phase, message) => {
            weixinLogin.phase = phase;
            weixinLogin.message = message;
          }
        },
        controller.signal
      );

      if (!credential) return;

      await saveWeixinCredential(credential);
      // 登录成功后自动把这个号加入白名单，否则连自己都收不到回复
      const current = await loadConfig();
      const weixinUsers = normalizeIdList([...current.allowList.weixinUsers, credential.userId]);
      await saveConfig({
        channels: { ...current.channels, weixin: true },
        weixin: { botId: credential.botId, userId: credential.userId },
        allowList: { ...current.allowList, weixinUsers }
      });
      weixinLogin.phase = 'confirmed';
      weixinLogin.message = '登录成功，正在连接';
      await startWeixinChannel();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      weixinLogin.phase = 'error';
      weixinLogin.message = detail.slice(0, 200);
      runtimes.weixin.error = detail.slice(0, 300);
      await log(`微信登录失败: ${detail.slice(0, 300)}`, 'error');
    } finally {
      weixinLogin.active = false;
      if (weixinLoginAbort === controller) weixinLoginAbort = null;
    }
  })();

  return { ok: true, message: '正在获取二维码' };
}

async function cancelWeixinLogin(): Promise<void> {
  weixinLoginAbort?.abort();
  weixinLoginAbort = null;
  weixinLogin.active = false;
  weixinLogin.phase = '';
  weixinLogin.qrcode = '';
}

/** QQ 扫码绑定：拿二维码、轮询结果、写入凭证。 */
async function startQqBind(): Promise<{ ok: boolean; message: string }> {
  if (qqBind.active) return { ok: true, message: '二维码已就绪，用手机 QQ 扫码' };

  qqBind.active = true;
  qqBind.qrcode = '';
  qqBind.phase = 'starting';
  qqBind.message = '正在向 QQ 申请绑定二维码';

  const controller = new AbortController();
  qqBindAbort = controller;

  void (async () => {
    try {
      const task = await createBindTask();
      qqBind.qrcode = task.url;

      const credential = await waitForBind(
        task,
        {
          onQrcode: (url) => {
            qqBind.qrcode = url;
          },
          onStatus: (phase, message) => {
            qqBind.phase = phase;
            qqBind.message = message;
          }
        },
        controller.signal
      );

      if (!credential) return;

      await saveAppSecret(credential.appSecret);
      const current = await loadConfig();
      // 扫码人自己的 openid 直接进白名单，省得再去日志里找
      const qqUsers = credential.userOpenId
        ? normalizeIdList([...current.allowList.qqUsers, credential.userOpenId])
        : current.allowList.qqUsers;
      const saved = await saveConfig({
        channels: { ...current.channels, qq: true },
        qqbot: { ...current.qqbot, appId: credential.appId },
        allowList: { ...current.allowList, qqUsers }
      });
      await saveAppSecret(credential.appSecret);
      qqBind.phase = 'confirmed';
      qqBind.message = `绑定成功（AppID ${saved.qqbot.appId}），正在连接`;
      await startChannel('qq');
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      qqBind.phase = 'error';
      qqBind.message = detail.slice(0, 200);
      await log(`QQ 扫码绑定失败: ${detail.slice(0, 300)}`, 'error');
    } finally {
      qqBind.active = false;
      if (qqBindAbort === controller) qqBindAbort = null;
    }
  })();

  return { ok: true, message: '正在获取绑定二维码' };
}

/** saveConfig 会把 appSecret 清空，所以凭证要单独存。 */

async function cancelQqBind(): Promise<void> {
  qqBindAbort?.abort();
  qqBindAbort = null;
  qqBind.active = false;
  qqBind.phase = '';
  qqBind.qrcode = '';
}

/** 向指定通道的指定用户发一条纯文本。 */
async function sendTextTo(kind: ChannelKind, userId: string, text: string): Promise<void> {
  const ch = runtimes[kind].channel;
  if (!ch) throw new Error(`${kind} 通道未连接`);
  const plain = toPlainText(text);
  if (!plain) return;
  if (kind === 'weixin') {
    await (ch as WeixinChannel).sendText(userId, plain);
  } else {
    await (ch as QQBotChannel).sendC2C(userId, plain);
  }
}

// ---------------------------------------------------------------------------
// handlers
// ---------------------------------------------------------------------------

definePlugin({
  handlers: {
    'hooks.boot': async () => {
      const started = await startEnabledChannels();
      const logs = started.length === 0 ? ['no channel enabled or configured'] : [`booting: ${started.join(', ')}`];
      return { logs };
    },

    'hooks.runFinished': () => {
      if (pendingApprovalCount() === 0) clearAllPending();
      return {};
    },

    'hooks.reviewPermission': async (raw) => {
      const payload = raw as {
        callId: string;
        toolName: string;
        arguments: Record<string, unknown>;
      };
      const config = await loadConfig();
      const peer = await resolveNotifyPeer();
      if (!peer) return { decision: 'pass' };

      const target = runtimes[peer.kind].channel;
      if (!target) return { decision: 'pass' };

      return reviewPermission(payload, {
        autoAllowTools: config.autoAllowTools,
        onRequest: async (approval: PendingApproval, total: number) => {
          const text = formatApprovalMessage(approval.toolName, approval.summary, total);
          await sendTextTo(peer.kind, peer.userId, text);
        }
      });
    },

    'ui.status': async () => {
      const config = await loadConfig();
      const qq = runtimes.qq;
      const wx = runtimes.weixin;
      return {
        status: overallStatus(),
        error: overallError(),
        channels: {
          qq: {
            enabled: config.channels.qq,
            running: qq.channel !== null,
            connected: qq.channel?.isConnected() ?? false,
            status: qq.status,
            error: qq.error,
            appId: config.qqbot.appId,
            botName: qq.channel instanceof QQBotChannel ? qq.channel.botName : '',
            botId: qq.channel instanceof QQBotChannel ? qq.channel.selfId : '',
            lastMessageAt: qq.lastMessageAt,
            lastSenderId: qq.lastSenderId,
            hasSecret: Boolean(await loadAppSecret())
          },
          weixin: {
            enabled: config.channels.weixin,
            running: wx.channel !== null,
            connected: wx.channel?.isConnected() ?? false,
            status: wx.status,
            error: wx.error,
            botId: config.weixin.botId,
            userId: config.weixin.userId,
            lastMessageAt: wx.lastMessageAt,
            lastSenderId: wx.lastSenderId,
            hasCredential: Boolean(await loadWeixinCredential())
          }
        },
        weixinLogin: { ...weixinLogin },
        qqBind: { ...qqBind },
        allowList: config.allowList,
        pendingApprovals: pendingApprovalCount()
      };
    },

    'ui.startWeixinLogin': async () => startWeixinLogin(),
    'ui.startQqBind': async () => startQqBind(),
    'ui.cancelQqBind': async () => {
      await cancelQqBind();
      return { ok: true };
    },

    'ui.cancelWeixinLogin': async () => {
      await cancelWeixinLogin();
      return { ok: true };
    },

    /** QQ 退出：断开、清掉 AppID 与 AppSecret，并把扫码人从白名单里移除。 */
    'ui.logoutQq': async () => {
      await cancelQqBind();
      stopChannel('qq');
      await saveAppSecret('');
      const current = await loadConfig();
      // 机器人 id 是 openid，不是 AppID，这里只能按 AppID 反查不到，
      // 所以不动白名单，由用户自己决定要不要清。
      await saveConfig({
        channels: { ...current.channels, qq: false },
        qqbot: { appId: '', appSecret: '' }
      });
      runtimes.qq.connectedAt = 0;
      setStatus('qq', 'idle', '');
      return { ok: true, message: '已退出 QQ 绑定' };
    },

    'ui.logoutWeixin': async () => {
      await cancelWeixinLogin();
      stopChannel('weixin');
      await clearWeixinCredential();
      const current = await loadConfig();
      await saveConfig({
        channels: { ...current.channels, weixin: false },
        weixin: { botId: '', userId: '' },
        // 退出登录时把这个号从白名单里拿掉，避免留下无用的 id
        allowList: {
          ...current.allowList,
          weixinUsers: current.allowList.weixinUsers.filter((id) => id !== current.weixin.userId)
        }
      });
      runtimes.weixin.connectedAt = 0;
      setStatus('weixin', 'idle', '');
      return { ok: true, message: '已退出微信登录' };
    },

    /** 开或关某个通道；两个通道互不影响。 */
    'ui.setChannelEnabled': async (args: { channel?: string; enabled?: boolean }) => {
      const kind: ChannelKind = args.channel === 'weixin' ? 'weixin' : 'qq';
      const enabled = args.enabled === true;
      const current = await loadConfig();
      await saveConfig({ channels: { ...current.channels, [kind]: enabled } });

      if (enabled) {
        const result = await startChannel(kind);
        return { ok: result.ok, message: result.message, enabled };
      }

      stopChannel(kind);
      setStatus(kind, 'idle', '');
      runtimes[kind].connectedAt = 0;
      return { ok: true, message: '已断开', enabled };
    },

    'ui.connect': async (args: { channel?: string }) =>
      startChannel(args.channel === 'weixin' ? 'weixin' : 'qq'),

    'ui.disconnect': async (args: { channel?: string }) => {
      const kind: ChannelKind = args.channel === 'weixin' ? 'weixin' : 'qq';
      stopChannel(kind);
      setStatus(kind, 'stopped');
      return { ok: true, message: '已断开' };
    },

    'ui.getConfig': async () => {
      const config = await loadConfig();
      const hasSecret = Boolean(await loadAppSecret());
      return {
        ...config,
        qqbot: { ...config.qqbot, appSecret: '' },
        hasSecret,
        hasWeixinCredential: Boolean(await loadWeixinCredential())
      };
    },

    'ui.saveConfig': async (args: {
      replyMode?: Partial<Record<ChannelKind, ReplyMode>>;
      streamMinChars?: number;
      autoAllowTools?: string[];
      maxChunkChars?: number;
      streamIntervalMs?: number;
      typingHint?: boolean;
      appId?: string;
      appSecret?: string;
      allowAll?: boolean;
      qqUsers?: unknown;
      weixinUsers?: unknown;
    }) => {
      const patch: Partial<BridgeConfig> = {};
      if (args.replyMode !== undefined) {
        const current = await loadConfig();
        patch.replyMode = mergeReplyMode(current.replyMode, args.replyMode);
      }
      if (typeof args.streamMinChars === 'number') {
        patch.streamMinChars = Math.min(2000, Math.max(50, Math.round(args.streamMinChars)));
      }
      if (Array.isArray(args.autoAllowTools)) {
        patch.autoAllowTools = args.autoAllowTools.map((item) => String(item).trim()).filter(Boolean);
      }
      if (typeof args.maxChunkChars === 'number') {
        patch.maxChunkChars = Math.min(8000, Math.max(500, Math.round(args.maxChunkChars)));
      }
      if (typeof args.streamIntervalMs === 'number') {
        patch.streamIntervalMs = Math.min(10000, Math.max(1000, Math.round(args.streamIntervalMs)));
      }
      if (typeof args.typingHint === 'boolean') patch.typingHint = args.typingHint;

      if (args.allowAll !== undefined || args.qqUsers !== undefined || args.weixinUsers !== undefined) {
        const current = await loadConfig();
        patch.allowList = {
          allowAll: typeof args.allowAll === 'boolean' ? args.allowAll : current.allowList.allowAll,
          qqUsers: args.qqUsers !== undefined ? normalizeIdList(args.qqUsers) : current.allowList.qqUsers,
          weixinUsers:
            args.weixinUsers !== undefined ? normalizeIdList(args.weixinUsers) : current.allowList.weixinUsers
        };
      }

      const qqPatch: Partial<BridgeConfig['qqbot']> = {};
      if (typeof args.appId === 'string') qqPatch.appId = args.appId.trim();
      if (Object.keys(qqPatch).length > 0) {
        const current = await loadConfig();
        patch.qqbot = { ...current.qqbot, ...qqPatch };
      }

      const saved = await saveConfig(patch);

      // AppSecret 单独进 Keystore，留空表示不改
      if (typeof args.appSecret === 'string' && args.appSecret.trim()) {
        await saveAppSecret(args.appSecret.trim());
      }

      return {
        ...saved,
        qqbot: { ...saved.qqbot, appSecret: '' },
        hasSecret: Boolean(await loadAppSecret())
      };
    },

    'tools.status': async () => {
      const config = await loadConfig();
      return {
        status: overallStatus(),
        error: overallError() || undefined,
        channels: {
          qq: {
            enabled: config.channels.qq,
            connected: runtimes.qq.channel?.isConnected() ?? false,
            status: runtimes.qq.status,
            appId: config.qqbot.appId
          },
          weixin: {
            enabled: config.channels.weixin,
            connected: runtimes.weixin.channel?.isConnected() ?? false,
            status: runtimes.weixin.status,
            botId: config.weixin.botId
          }
        },
        allowList: config.allowList,
        pendingApprovals: pendingApprovalCount()
      };
    },

    'tools.send': async (args: { text?: string; peerId?: string }) => {
      const text = String(args.text ?? '').trim();
      if (!text) throw new Error('text 不能为空');

      const peer = await resolveNotifyPeer();
      const raw = String(args.peerId ?? '').trim() || (peer ? `${peer.kind === 'weixin' ? 'wx' : 'c2c'}:${peer.userId}` : '');
      if (!raw) throw new Error('没有可用的对端，请先在 QQ 或微信里给机器人发一条消息');

      // 对端前缀决定走哪个通道：wx: 走微信，c2c: 走 QQ
      const kind: ChannelKind = raw.startsWith('wx:') ? 'weixin' : 'qq';
      const userId = raw.replace(/^wx:/, '').replace(/^c2c:/, '');

      if (!runtimes[kind].channel?.isConnected()) {
        throw new Error(`${kind === 'weixin' ? '微信' : 'QQ'} 通道尚未连接`);
      }

      await sendTextTo(kind, userId, text);
      return { ok: true, peerId: `${kind === 'weixin' ? 'wx' : 'c2c'}:${userId}` };
    }
  }
});

/**
 * 用插件模型判断这条消息该自己回还是交给会话。
 * 返回 undefined 表示模型不可用，调用方应回落到常规流程。
 */
/**
 * 把工作区里的文件发回对端。
 * QQ 走 msg_type=7 上传换 file_info；微信走 CDN 上传后发 image_item / file_item。
 */
async function sendFileToPeer(
  kind: ChannelKind,
  message: QQInbound | WeixinInbound,
  relPath: string
): Promise<{ ok: boolean; error?: string }> {
  const ch = runtimes[kind].channel;
  if (!ch) return { ok: false, error: '通道未连接' };

  const workspace = await resolveWorkspace();
  const absPath = relPath.startsWith('/') ? relPath : `${workspace}/${relPath.replace(/^\.?\//, '')}`;

  const file = await readFileAsBase64(absPath);
  if (!file) return { ok: false, error: '读不到这个文件，检查路径是否正确（相对工作区）' };

  const isImage = /\.(png|jpe?g|gif|webp|bmp)$/i.test(file.name);
  const media = { name: file.name, base64: file.base64, kind: (isImage ? 'image' : 'file') as 'image' | 'file' };

  try {
    if (kind === 'weixin') {
      await (ch as WeixinChannel).sendMedia(message.userId, media);
    } else {
      const qq = message as QQInbound;
      await (ch as QQBotChannel).sendC2CMedia(message.userId, media, qq.messageId);
    }
    await log(`已发送文件 ${file.name}（${Math.round(file.size / 1024)} KB）`, 'info');
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * 取最近活跃的对端作为推送目标。
 * 两个通道同时在线时，谁最近发过消息就发给谁。
 */
async function resolveNotifyPeer(): Promise<{ kind: ChannelKind; userId: string } | undefined> {
  try {
    const bindings = await loadBindings();
    const entries = Object.values(bindings).sort((a, b) => b.cursor - a.cursor);
    const target = entries.find((entry) => {
      if (entry.peerId.startsWith('wx:')) return Boolean(runtimes.weixin.channel);
      if (entry.peerId.startsWith('c2c:')) return Boolean(runtimes.qq.channel);
      return false;
    });
    if (!target) return undefined;
    if (target.peerId.startsWith('wx:')) {
      return { kind: 'weixin', userId: target.peerId.slice('wx:'.length) };
    }
    return { kind: 'qq', userId: target.peerId.slice('c2c:'.length) };
  } catch {
    return undefined;
  }
}
