import { definePlugin, hostCall } from '@jieapi/plugin-sdk';
import { QQBotChannel, type QQInbound } from './channels/qqbot.js';
import { decideIntent, type IntentDecision } from './routerIntent.js';
import { describeProgress } from './bridge/aiSession.js';
import { HELP } from './bridge/router.js';
import {
  saveAttachment,
  buildAttachmentPrompt,
  resolveWorkspace,
  readFileAsBase64
} from './bridge/attachments.js';
import { listProviders, listModels } from './model.js';
import { handleInbound, formatApprovalMessage, pendingApprovalCount } from './bridge/router.js';
import { reviewPermission, clearAllPending, type PendingApproval } from './approvals.js';
import {
  loadConfig,
  getBinding,
  loadAppSecret,
  saveAppSecret,
  saveConfig,
  loadBindings,
  type BridgeConfig,
  type ReplyMode,
  type ModelRouterConfig
} from './store.js';

// ---------------------------------------------------------------------------
// 运行态
// ---------------------------------------------------------------------------

let channel: QQBotChannel | null = null;
let currentStatus = 'idle';
let lastError = '';
let lastMessageAt = 0;
let connectedAt = 0;
/** 最近一次收到私聊的 openid，用于找出主人 openid。 */
let lastSenderOpenId = '';

function setStatus(next: string, error = ''): void {
  currentStatus = next;
  lastError = error;
}

async function log(message: string, level: 'debug' | 'info' | 'warn' | 'error' = 'info'): Promise<void> {
  await hostCall('host.log', { level, message: message.slice(0, 2000), tag: 'imbridge' }).catch(() => undefined);
}

async function handleInboundMessage(message: QQInbound): Promise<void> {
  const config = await loadConfig();

  // 只接私聊，不处理群聊。机器人尚未公开时只有自己加得上，无需校验发送者。
  if (message.kind !== 'c2c') return;

  lastMessageAt = Date.now();
  lastSenderOpenId = message.userId;
  const peerId = `c2c:${message.userId}`;

  // 斜杠指令与显式关闭时不走意图路由，直接交给会话层处理
  const rawText = message.text.trim();
  const useModelRouter = config.modelRouter.enabled && !rawText.startsWith('/');

  if (config.typingHint) {
    await channel?.reply(message, '正在处理…').catch(() => undefined);
  }

  // 附件先落到工作区，再以 @相对路径 拼进指令交给会话
  let promptText = message.text;
  const attachments = message.attachments ?? [];
  if (attachments.length > 0) {
    const workspace = await resolveWorkspace();
    const saved: Array<{ relPath: string; kind: 'image' | 'file'; name: string }> = [];
    for (const attachment of attachments) {
      const stored = await saveAttachment(attachment, workspace);
      if (stored) {
        saved.push({ relPath: stored.relPath, kind: attachment.kind, name: attachment.name });
      }
    }
    if (saved.length === 0) {
      await sendWithinQuota(message, '附件没能下载下来，可能是链接已过期，重新发一次试试。');
      return;
    }
    if (saved.length < attachments.length) {
      await sendWithinQuota(message, `有 ${attachments.length - saved.length} 个附件没下载成功，其余已收到。`);
    }
    promptText = buildAttachmentPrompt(message.text, saved);
  }

  if (useModelRouter) {
    const decision = await routeWithModel(rawText, peerId, config.modelRouter);
    if (decision?.action === 'reply' && decision.reply) {
      await sendWithinQuota(message, decision.reply);
      return;
    }
    // 模型识别出这是插件自身指令（如「建个会话」→ /new）：交给指令层执行
    if (decision?.action === 'command' && decision.command) {
      await log(`意图路由 → 指令 ${decision.command}`, 'debug');
      await handleInbound({
        peerId,
        text: decision.command,
        send: async (reply) => {
          if (!channel) throw new Error('通道未连接');
          await sendWithinQuota(message, reply);
        },
        typing: async () => undefined,
        sendFile: (path: string) => sendFileToPeer(message, path)
      });
      return;
    }
  }

  await handleInbound({
    peerId,
    text: promptText,
    send: async (reply) => {
      if (!channel) throw new Error('通道未连接');
      await sendWithinQuota(message, reply);
    },
    typing: async () => {
      // 官方机器人无输入状态接口，已用文本提示代替
    },
    sendFile: (path: string) => sendFileToPeer(message, path)
  });
}

/**
 * 官方机器人对同一个 msg_id 的被动回复有次数上限（单聊 4 条），
 * 超出后发送会失败。这里在额度用尽时把剩余内容合并到最后一条，
 * 并提示用户重新发消息继续。
 */
const MAX_REPLIES_PER_MSG = 4;
const replyCountByMsg = new Map<string, number>();

async function sendWithinQuota(message: QQInbound, text: string): Promise<void> {
  const key = message.messageId ?? '';
  if (!key || !channel) return;

  const used = replyCountByMsg.get(key) ?? 0;
  if (replyCountByMsg.size > 200) replyCountByMsg.clear();

  if (used >= MAX_REPLIES_PER_MSG) {
    await log(`消息 ${key} 的被动回复额度已用尽，跳过「${text.slice(0, 40)}」`, 'warn');
    throw new Error('本次回复条数已达平台上限，请重新发一条消息继续');
  }

  const isLast = used === MAX_REPLIES_PER_MSG - 1;
  const body = isLast ? `${text}\n\n（已达单条消息的回复上限，如需继续请再发一条）` : text;

  replyCountByMsg.set(key, used + 1);
  await channel.reply(message, body);
}

async function startChannel(): Promise<{ ok: boolean; message: string }> {
  const config = await loadConfig();
  const secret = await loadAppSecret();

  if (!config.qqbot.appId.trim()) {
    setStatus('idle', '尚未填写 AppID');
    return { ok: false, message: '请先填写 AppID' };
  }
  if (!secret.trim()) {
    setStatus('idle', '尚未填写 AppSecret');
    return { ok: false, message: '请先填写 AppSecret' };
  }

  stopChannel();

  const ch = new QQBotChannel({
    appId: config.qqbot.appId,
    appSecret: secret
  });

  ch.onStatus((state, detail) => {
    if (state === 'connected') {
      connectedAt = Date.now();
      setStatus('connected');
    } else if (state === 'stopped') {
      setStatus('stopped');
    } else {
      setStatus(state, detail ?? '');
      if (detail) void log(`连接状态 ${state}: ${detail}`, state === 'error' ? 'error' : 'warn');
    }
  });

  ch.onMessage((message) => {
    void handleInboundMessage(message).catch(async (error) => {
      const detail = error instanceof Error ? error.message : String(error);
      lastError = detail.slice(0, 300);
      await log(`处理消息失败: ${detail.slice(0, 300)}`, 'warn');
    });
  });

  channel = ch;
  ch.start();
  setStatus('connecting');
  return { ok: true, message: '正在连接 QQ 网关' };
}

function stopChannel(): void {
  if (channel) {
    channel.stop();
    channel = null;
  }
}

// ---------------------------------------------------------------------------
// handlers
// ---------------------------------------------------------------------------

definePlugin({
  handlers: {
    'hooks.boot': async () => {
      const config = await loadConfig();
      if (!config.qqbot.appId.trim()) {
        return { logs: ['no qqbot appid configured'] };
      }
      void startChannel();
      return { logs: ['qqbot channel booting'] };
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
      if (!peer || !channel) {
        return { decision: 'pass' };
      }

      return reviewPermission(payload, {
        autoAllowTools: config.autoAllowTools,
        onRequest: async (approval: PendingApproval, total: number) => {
          const text = formatApprovalMessage(approval.toolName, approval.summary, total);
          await channel?.sendC2C(peer.userId, text);
        }
      });
    },

    'ui.status': async () => {
      const config = await loadConfig();
      return {
        running: Boolean(channel),
        status: currentStatus,
        error: lastError,
        appId: config.qqbot.appId,
        botName: channel?.botName ?? '',
        botId: channel?.selfId ?? '',
        connectedAt,
        lastMessageAt,
        lastSenderOpenId,
        pendingApprovals: pendingApprovalCount(),
        hasSecret: Boolean(await loadAppSecret())
      };
    },

    'ui.listProviders': async () => {
      const providers = await listProviders();
      return { providers };
    },

    'ui.listModels': async (args: { providerId?: string }) => {
      const providerId = String(args.providerId ?? '').trim();
      if (!providerId) return { models: [] };
      const models = await listModels(providerId);
      return { models };
    },

    'ui.connect': async () => startChannel(),

    'ui.disconnect': async () => {
      stopChannel();
      setStatus('stopped');
      return { ok: true, message: '已断开' };
    },

    'ui.getConfig': async () => {
      const config = await loadConfig();
      const hasSecret = Boolean(await loadAppSecret());
      return {
        ...config,
        qqbot: { ...config.qqbot, appSecret: '' },
        hasSecret
      };
    },

    'ui.saveConfig': async (args: {
      replyMode?: ReplyMode;
      autoAllowTools?: string[];
      maxChunkChars?: number;
      streamIntervalMs?: number;
      typingHint?: boolean;
      appId?: string;
      appSecret?: string;
      modelRouterEnabled?: boolean;
      modelProviderId?: string;
      modelName?: string;
    }) => {
      const patch: Partial<BridgeConfig> = {};
      if (args.replyMode === 'complete' || args.replyMode === 'stream') patch.replyMode = args.replyMode;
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

      const qqPatch: Partial<BridgeConfig['qqbot']> = {};
      if (typeof args.appId === 'string') qqPatch.appId = args.appId.trim();
      if (Object.keys(qqPatch).length > 0) {
        const current = await loadConfig();
        patch.qqbot = { ...current.qqbot, ...qqPatch };
      }

      if (
        typeof args.modelRouterEnabled === 'boolean' ||
        typeof args.modelProviderId === 'string' ||
        typeof args.modelName === 'string'
      ) {
        const current = await loadConfig();
        patch.modelRouter = {
          ...current.modelRouter,
          ...(typeof args.modelRouterEnabled === 'boolean' ? { enabled: args.modelRouterEnabled } : {}),
          ...(typeof args.modelProviderId === 'string' ? { providerId: args.modelProviderId.trim() } : {}),
          ...(typeof args.modelName === 'string' ? { model: args.modelName.trim() } : {})
        };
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

    'tools.status': async () => ({
      running: Boolean(channel),
      connected: channel?.isConnected() ?? false,
      status: currentStatus,
      error: lastError || undefined,
      botName: channel?.botName ?? '',
      botId: channel?.selfId ?? '',
      pendingApprovals: pendingApprovalCount(),
      lastMessageAt
    }),

    'tools.send': async (args: { text?: string; peerId?: string }) => {
      const text = String(args.text ?? '').trim();
      if (!text) throw new Error('text 不能为空');
      if (!channel?.isConnected()) throw new Error('尚未连接 QQ 网关');
      const peer = await resolveNotifyPeer();
      const target = String(args.peerId ?? '').trim() || peer?.userId;
      if (!target) throw new Error('没有可用的对端，请先在 QQ 里给机器人发一条消息');
      await channel.sendC2C(target.replace(/^c2c:/, ''), text);
      return { ok: true, peerId: `c2c:${target.replace(/^c2c:/, '')}` };
    }
  }
});

/**
 * 用插件模型判断这条消息该自己回还是交给会话。
 * 返回 undefined 表示模型不可用，调用方应回落到常规流程。
 */
async function routeWithModel(
  text: string,
  peerId: string,
  routerConfig: ModelRouterConfig
): Promise<IntentDecision | undefined> {
  if (!routerConfig.providerId || !routerConfig.model) return undefined;

  const binding = await getBinding(peerId);
  let sessionTitle = '';
  let running = false;
  let tools: string[] = [];
  let latestText = '';

  if (binding) {
    const progress = await describeProgress(binding.sessionId);
    sessionTitle = binding.title ?? binding.sessionId;
    running = progress.running;
    tools = progress.tools;
    latestText = progress.latestText;
  }

  const decision = await decideIntent(
    text,
    {
      sessionTitle,
      running,
      tools,
      latestText,
      model: { providerId: routerConfig.providerId, model: routerConfig.model }
    },
    HELP
  );

  await log(`意图路由 → ${decision.action}`, 'debug');
  return decision;
}

/**
 * 把工作区里的文件发回 QQ。
 * 富媒体走 msg_type=7，需要先上传换 file_info；图片与普通文件用不同 file_type。
 */
async function sendFileToPeer(
  message: QQInbound,
  relPath: string
): Promise<{ ok: boolean; error?: string }> {
  if (!channel) return { ok: false, error: '通道未连接' };

  const workspace = await resolveWorkspace();
  const absPath = relPath.startsWith('/') ? relPath : `${workspace}/${relPath.replace(/^\.?\//, '')}`;

  const file = await readFileAsBase64(absPath);
  if (!file) return { ok: false, error: '读不到这个文件，检查路径是否正确（相对工作区）' };

  const isImage = /\.(png|jpe?g|gif|webp|bmp)$/i.test(file.name);
  try {
    await channel.sendC2CMedia(
      message.userId,
      { name: file.name, base64: file.base64, kind: isImage ? 'image' : 'file' },
      message.messageId
    );
    await log(`已发送文件 ${file.name}（${Math.round(file.size / 1024)} KB）`, 'info');
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** 取主人私聊作为推送目标。 */
async function resolveNotifyPeer(): Promise<{ peerId: string; userId: string } | undefined> {
  try {
    const bindings = await loadBindings();
    const entries = Object.values(bindings).sort((a, b) => b.cursor - a.cursor);
    const c2c = entries.find((entry) => entry.peerId.startsWith('c2c:'));
    if (!c2c) return undefined;
    return { peerId: c2c.peerId, userId: c2c.peerId.slice('c2c:'.length) };
  } catch {
    return undefined;
  }
}
