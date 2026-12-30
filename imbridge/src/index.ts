import { definePlugin, hostCall } from '@jieapi/plugin-sdk';
import { withFeedback } from '../../feedback-client/client';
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
  saveConfig,
  loadBindings,
  removeBindingsByAccount,
  findSessionOwner,
  loadAccountSecret,
  saveAccountSecret,
  loadAccountCredential,
  saveAccountCredential,
  clearAccountCredential,
  normalizeIdList,
  mergeReplyMode,
  isSourceAllowed,
  isGroupAllowed,
  makeGroupPeerId,
  accountsOfKind,
  makePeerId,
  parsePeerId,
  newAccountId,
  MAX_ACCOUNTS_PER_KIND,
  type BridgeConfig,
  type ChannelAccount,
  type ChannelKind,
  type ReplyMode
} from './store.js';

// 宿主当前版本的二进制 IPC 通道未绑定 host.* 请求处理器：SDK 一旦经该通道发 hostCall
// 就会收到 BINARY_UNSUPPORTED。清掉通道变量后 SDK 改走 NDJSON（宿主完整支持）。
delete process.env.AICODE_IPC_SOCKET;
delete process.env.AICODE_IPC_TOKEN;


// ---------------------------------------------------------------------------
// 运行态
// ---------------------------------------------------------------------------

/** QQ 与微信可以同时在线，同类也可以挂多个账号；运行态按账号 id 索引。 */
type AnyChannel = QQBotChannel | WeixinChannel;

interface AccountRuntime {
  channel: AnyChannel | null;
  revision: number;
  status: string;
  error: string;
  lastMessageAt: number;
  /** 最近一次收到消息的对端 id，用于让用户在配置页找到自己的 id。 */
  lastSenderId: string;
  /** 最近一次收到消息的群 openid；配置页用它填群白名单。 */
  lastGroupId: string;
  connectedAt: number;
}

function emptyRuntime(): AccountRuntime {
  return {
    channel: null,
    revision: 0,
    status: 'idle',
    error: '',
    lastMessageAt: 0,
    lastSenderId: '',
    lastGroupId: '',
    connectedAt: 0
  };
}

const runtimes = new Map<string, AccountRuntime>();

function runtimeOf(accountId: string): AccountRuntime {
  let runtime = runtimes.get(accountId);
  if (!runtime) {
    runtime = emptyRuntime();
    runtimes.set(accountId, runtime);
  }
  return runtime;
}

/** 扫码流程的进行中状态，按账号 id 分别记录，供配置页轮询展示。 */
interface QrFlow {
  accountId: string;
  active: boolean;
  qrcode: string;
  phase: string;
  message: string;
}

function emptyFlow(accountId: string): QrFlow {
  return { accountId, active: false, qrcode: '', phase: '', message: '' };
}

const weixinLogins = new Map<string, QrFlow>();
const weixinLoginAborts = new Map<string, AbortController>();
const qqBinds = new Map<string, QrFlow>();
const qqBindAborts = new Map<string, AbortController>();

function flowOf(store: Map<string, QrFlow>, accountId: string): QrFlow {
  let flow = store.get(accountId);
  if (!flow) {
    flow = emptyFlow(accountId);
    store.set(accountId, flow);
  }
  return flow;
}

function setStatus(accountId: string, next: string, error = ''): void {
  const runtime = runtimeOf(accountId);
  runtime.status = next;
  runtime.error = error;
  if (next !== 'connected') runtime.connectedAt = 0;
}

/** 所有账号的状态合并成一个徽标：全部连上才算 connected，部分连上算 partial。 */
function overallStatus(): string {
  const active = [...runtimes.entries()].filter(([, runtime]) => runtime.channel !== null);
  if (active.length === 0) return 'idle';
  const connected = active.filter(([, runtime]) => runtime.channel?.isConnected());
  if (connected.length === active.length) return 'connected';
  if (connected.length > 0) return 'partial';
  return active[0][1].status === 'connected' ? 'disconnected' : active[0][1].status;
}

function overallError(): string {
  return [...runtimes.values()]
    .map((runtime) => runtime.error)
    .filter(Boolean)
    .join('；');
}

async function log(message: string, level: 'debug' | 'info' | 'warn' | 'error' = 'info'): Promise<void> {
  await hostCall('host.log', { level, message: message.slice(0, 2000), tag: 'imbridge' }).catch(() => undefined);
}

async function handleInboundMessage(
  account: ChannelAccount,
  message: QQInbound | WeixinInbound
): Promise<void> {
  const config = await loadConfig();
  const runtime = runtimeOf(account.id);

  runtime.lastMessageAt = Date.now();
  runtime.lastSenderId = message.userId;
  if (message.kind === 'group') runtime.lastGroupId = message.groupId ?? '';

  // 群聊：按群放行，不按人。群里任何一个成员 @ 机器人 都能触发，
  // 所以白名单的粒度是群；群里是谁发的不影响是否需要响应。
  if (message.kind === 'group') {
    const groupId = message.groupId ?? '';
    if (!isGroupAllowed(config.qqGroups, groupId)) {
      // 不回复：向未授权的群回话等于告诉群里「这里有条鱼」
      await log(`${account.label} 拒绝未授权的群 ${groupId.slice(0, 16)}…`, 'warn');
      return;
    }
  } else if (!isSourceAllowed(account.kind, message.userId, config.allowList)) {
    // 白名单默认是空的，必须先让用户把自己的 id 填进去。
    // 不回复任何内容：机器人还没公开时，回一句话就等于告诉陌生人「这里活着」。
    // 微信不设白名单：一个 bot 只有扫码人自己能聊，别人加不上。
    await log(`${account.label} 拒绝未授权来源 ${message.userId.slice(0, 24)}`, 'warn');
    return;
  }

  const isGroup = message.kind === 'group';
  const peerId = isGroup
    ? makeGroupPeerId(account.id, message.groupId ?? '')
    : makePeerId(account.kind, account.id, message.userId);

  // 纯转发：不对消息做意图判断，也不调任何模型，直接交给会话
  if (config.typingHint) {
    await replyTo(account, message, '正在处理…').catch(() => undefined);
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
      await replyTo(account, message, '附件没能下载下来，可能是链接已过期，重新发一次试试。');
      return;
    }
    if (saved.length < attachments.length) {
      await replyTo(account, message, `有 ${attachments.length - saved.length} 个附件没下载成功，其余已收到。`);
    }
    promptText = buildAttachmentPrompt(message.text, saved);
  }

  await handleInbound({
    peerId,
    channel: account.kind,
    accountId: account.id,
    text: promptText,
    send: async (reply, isFinal) => {
      if (!runtimeOf(account.id).channel) throw new Error('通道未连接');
      await replyTo(account, message, reply, isFinal === true);
    },
    typing: async () => {
      // 两个通道都没有可靠的输入状态接口，已用文本提示代替
    },
    sendFile: (path: string) => sendFileToPeer(account, message, path)
  });
}

/**
 * 官方机器人对同一个 msg_id 的被动回复最多 4 条（60 分钟窗口）。
 *
 * 边跑边推时过程消息会抢占额度，到最后结论反而发不出去。
 * 所以留一条专门给结论：过程最多用前 3 条，第 4 条留给最终回复。
 * 微信那条通道没有这个限制，所以下面按账号区分处理。
 */
const MAX_REPLIES_PER_MSG = 4;
/** 留给最终结论的那一条，过程消息不能占用。 */
const RESERVED_FOR_FINAL = 1;
/** 过程消息可用的条数上限。 */
const MAX_PROGRESS_REPLIES = MAX_REPLIES_PER_MSG - RESERVED_FOR_FINAL;

/** 按「账号 + msg_id」计数：多个机器人各自的回复额度互不相干。 */
const replyCountByMsg = new Map<string, number>();

function quotaKey(accountId: string, messageId: string): string {
  return `${accountId}\u0000${messageId}`;
}

async function sendWithinQuota(
  account: ChannelAccount,
  message: QQInbound,
  text: string,
  isFinal = false
): Promise<void> {
  const key = message.messageId ?? '';
  const ch = runtimeOf(account.id).channel;
  if (!key || !ch || ch instanceof WeixinChannel) return;

  if (replyCountByMsg.size > 200) replyCountByMsg.clear();
  const slot = quotaKey(account.id, key);
  const used = replyCountByMsg.get(slot) ?? 0;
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
  const body = isLast ? `${text}\n\n（已达单条消息的回复上限，如需继续请再发一条）` : text;

  replyCountByMsg.set(slot, used + 1);
  await ch.reply(message, body);
}

/**
 * 回一条文本。
 * QQ 和微信都不渲染 Markdown，统一先转纯文本再发。
 */
async function replyTo(
  account: ChannelAccount,
  message: QQInbound | WeixinInbound,
  text: string,
  isFinal = false
): Promise<void> {
  const ch = runtimeOf(account.id).channel;
  if (!ch) throw new Error('通道未连接');

  const plain = toPlainText(text);
  if (!plain) return;

  if (account.kind === 'weixin') {
    await (ch as WeixinChannel).reply(message as WeixinInbound, plain);
    return;
  }

  const qq = message as QQInbound;
  // 群聊也走同一份额度计数：额度按 msg_id 算，每个群消息各自一份，
  // 不会和私聊抢额度。以前这里直接 return，导致群消息永远收不到回复。
  await sendWithinQuota(account, qq, plain, isFinal);
}

/** 停掉指定账号的连接；不影响其他账号。 */
function stopAccount(accountId: string): void {
  const runtime = runtimeOf(accountId);
  runtime.revision++;
  runtime.channel?.stop();
  runtime.channel = null;
}

/** 用当前配置启动一个 QQ 账号。 */
async function startQqAccount(account: ChannelAccount): Promise<{ ok: boolean; message: string }> {
  const runtime = runtimeOf(account.id);
  const revision = runtime.revision;
  const secret = await loadAccountSecret(account.id);
  if (runtime.revision !== revision) return { ok: false, message: '连接已取消' };
  if (!account.externalId.trim()) {
    setStatus(account.id, 'idle', '尚未填写 AppID');
    return { ok: false, message: `「${account.label}」还没有填 AppID` };
  }
  if (!secret.trim()) {
    setStatus(account.id, 'idle', '尚未填写 AppSecret');
    return { ok: false, message: `「${account.label}」还没有填 AppSecret` };
  }

  const ch = new QQBotChannel({ appId: account.externalId, appSecret: secret });

  ch.onStatus((state, detail) => {
    if (runtime.channel !== ch) return;
    if (state === 'connected') {
      if (!runtime.connectedAt) runtime.connectedAt = Date.now();
      setStatus(account.id, 'connected');
      void persistAccountPatch(account.id, { botName: ch.botName }).catch(() => undefined);
    } else if (state === 'stopped') {
      setStatus(account.id, 'stopped');
    } else {
      setStatus(account.id, state, detail ?? '');
      if (detail) void log(`[${account.label}] ${state}: ${detail}`, state === 'error' ? 'error' : 'warn');
    }
  });

  ch.onMessage((message) => {
    if (runtime.channel !== ch) return;
    void handleInboundMessage(account, message).catch(async (error) => {
      if (runtime.channel !== ch) return;
      const detail = error instanceof Error ? error.message : String(error);
      runtime.error = detail.slice(0, 300);
      await log(`[${account.label}] 处理消息失败: ${detail.slice(0, 300)}`, 'warn');
    });
  });

  runtime.channel = ch;
  ch.start();
  return { ok: true, message: `正在连接「${account.label}」` };
}

/** 用已保存的凭证启动微信账号。凭证缺失或失效时把状态置成需要扫码。 */
async function startWeixinAccount(account: ChannelAccount): Promise<{ ok: boolean; message: string }> {
  const runtime = runtimeOf(account.id);
  const revision = runtime.revision;
  const credential = await loadAccountCredential(account.id);
  if (runtime.revision !== revision) return { ok: false, message: '连接已取消' };
  if (!credential) {
    setStatus(account.id, 'idle', '尚未扫码登录微信');
    return { ok: false, message: `「${account.label}」还没有扫码登录` };
  }

  const ch = new WeixinChannel(credential, {
    log: (message, level) => void log(`[${account.label}] ${message}`, level)
  });

  ch.onStatus((state, detail) => {
    if (runtime.channel !== ch) return;
    if (state === 'connected') {
      if (!runtime.connectedAt) runtime.connectedAt = Date.now();
      setStatus(account.id, 'connected');
    } else if (state === 'stopped') {
      setStatus(account.id, 'stopped');
    } else {
      setStatus(account.id, state, detail ?? '');
      if (detail) void log(`[${account.label}] ${state}: ${detail}`, state === 'error' ? 'error' : 'warn');
    }
  });
  ch.onMessage((message) => {
    if (runtime.channel !== ch) return;
    void handleInboundMessage(account, message).catch(async (error) => {
      if (runtime.channel !== ch) return;
      const detail = error instanceof Error ? error.message : String(error);
      runtime.error = detail.slice(0, 300);
      await log(`[${account.label}] 处理消息失败: ${detail.slice(0, 300)}`, 'warn');
    });
  });
  ch.onCredentialExpired(() => {
    if (runtime.channel !== ch) return;
    runtime.channel = null;
    void (async () => {
      await clearAccountCredential(account.id);
      if (runtime.revision !== revision) return;
      await persistAccountPatch(account.id, { enabled: false, externalId: '', ownerId: '' });
    })().catch(() => {
      if (runtime.revision === revision) setStatus(account.id, 'error', '登录已失效，清理登录状态失败');
    });
  });

  runtime.channel = ch;
  ch.start();
  return { ok: true, message: `正在连接「${account.label}」` };
}

function startAccount(account: ChannelAccount): Promise<{ ok: boolean; message: string }> {
  stopAccount(account.id);
  setStatus(account.id, 'connecting');
  return account.kind === 'weixin' ? startWeixinAccount(account) : startQqAccount(account);
}

/** 按配置启动所有已启用的账号。 */
async function startEnabledAccounts(): Promise<string[]> {
  const config = await loadConfig();
  const started: string[] = [];
  for (const account of config.accounts) {
    if (!account.enabled || runtimeOf(account.id).channel) continue;
    const result = await startAccount(account);
    if (result.ok) started.push(account.label);
  }
  return started;
}

/** 只改一个账号的字段，其余账号保持原样。 */
async function persistAccountPatch(
  accountId: string,
  patch: Partial<ChannelAccount>
): Promise<BridgeConfig> {
  const current = await loadConfig();
  const accounts = current.accounts.map((account) =>
    account.id === accountId ? { ...account, ...patch } : account
  );
  return saveConfig({ accounts });
}

/** 从配置里移除账号，同时清掉它的凭证与所有绑定。 */
async function removeAccount(accountId: string): Promise<void> {
  stopAccount(accountId);
  runtimes.delete(accountId);
  weixinLogins.delete(accountId);
  qqBinds.delete(accountId);
  await clearAccountCredential(accountId).catch(() => undefined);
  await saveAccountSecret(accountId, '').catch(() => undefined);

  const current = await loadConfig();
  await saveConfig({ accounts: current.accounts.filter((account) => account.id !== accountId) });

  await removeBindingsByAccount(accountId);
}

// ---------------------------------------------------------------------------
// 扫码
// ---------------------------------------------------------------------------

/** 拉起微信扫码登录；界面通过轮询取二维码。 */
async function startWeixinLogin(accountId: string): Promise<{ ok: boolean; message: string }> {
  const account = (await loadConfig()).accounts.find((item) => item.id === accountId);
  if (!account) return { ok: false, message: '账号不存在，先刷新配置页' };

  const existing = flowOf(weixinLogins, accountId);
  if (existing.active) return { ok: true, message: '二维码已就绪，用微信扫码' };

  stopAccount(accountId);
  const flow = flowOf(weixinLogins, accountId);
  Object.assign(flow, { active: true, qrcode: '', phase: 'starting', message: '正在向微信申请二维码' });
  setStatus(accountId, 'idle', '');

  const controller = new AbortController();
  weixinLoginAborts.set(accountId, controller);

  void (async () => {
    try {
      const credential = await loginWithQrcode(
        {
          onQrcode: (url) => {
            flow.qrcode = url;
          },
          onStatus: (phase, message) => {
            flow.phase = phase;
            flow.message = message;
          }
        },
        controller.signal
      );

      if (!credential) return;

      await saveAccountCredential(accountId, credential);
      await persistAccountPatch(accountId, {
        enabled: true,
        externalId: credential.botId,
        ownerId: credential.userId
      });
      flow.phase = 'confirmed';
      flow.message = '登录成功，正在连接';
      const fresh = (await loadConfig()).accounts.find((item) => item.id === accountId);
      if (fresh) await startAccount(fresh);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      flow.phase = 'error';
      flow.message = detail.slice(0, 200);
      runtimeOf(accountId).error = detail.slice(0, 300);
      await log(`[${account.label}] 微信登录失败: ${detail.slice(0, 300)}`, 'error');
    } finally {
      flow.active = false;
      if (weixinLoginAborts.get(accountId) === controller) weixinLoginAborts.delete(accountId);
    }
  })();

  return { ok: true, message: '正在获取二维码' };
}

async function cancelWeixinLogin(accountId: string): Promise<void> {
  weixinLoginAborts.get(accountId)?.abort();
  weixinLoginAborts.delete(accountId);
  const flow = flowOf(weixinLogins, accountId);
  flow.active = false;
  flow.phase = '';
  flow.qrcode = '';
}

/** QQ 扫码绑定：拿二维码、轮询结果、写入凭证。 */
async function startQqBind(accountId: string): Promise<{ ok: boolean; message: string }> {
  const account = (await loadConfig()).accounts.find((item) => item.id === accountId);
  if (!account) return { ok: false, message: '账号不存在，先刷新配置页' };

  const existing = flowOf(qqBinds, accountId);
  if (existing.active) return { ok: true, message: '二维码已就绪，用手机 QQ 扫码' };

  const flow = flowOf(qqBinds, accountId);
  Object.assign(flow, { active: true, qrcode: '', phase: 'starting', message: '正在向 QQ 申请绑定二维码' });

  const controller = new AbortController();
  qqBindAborts.set(accountId, controller);

  void (async () => {
    try {
      const task = await createBindTask();
      flow.qrcode = task.url;

      const credential = await waitForBind(
        task,
        {
          onQrcode: (url) => {
            flow.qrcode = url;
          },
          onStatus: (phase, message) => {
            flow.phase = phase;
            flow.message = message;
          }
        },
        controller.signal
      );

      if (!credential) return;

      await saveAccountSecret(accountId, credential.appSecret);
      const current = await loadConfig();
      // 扫码人自己的 openid 直接进白名单，省得再去日志里找
      const qqUsers = credential.userOpenId
        ? normalizeIdList([...current.allowList.qqUsers, credential.userOpenId])
        : current.allowList.qqUsers;
      const accounts = current.accounts.map((item) =>
        item.id === accountId ? { ...item, enabled: true, externalId: credential.appId } : item
      );
      await saveConfig({ accounts, allowList: { ...current.allowList, qqUsers } });

      flow.phase = 'confirmed';
      flow.message = `绑定成功（AppID ${credential.appId}），正在连接`;
      const fresh = (await loadConfig()).accounts.find((item) => item.id === accountId);
      if (fresh) await startAccount(fresh);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      flow.phase = 'error';
      flow.message = detail.slice(0, 200);
      await log(`[${account.label}] QQ 扫码绑定失败: ${detail.slice(0, 300)}`, 'error');
    } finally {
      flow.active = false;
      if (qqBindAborts.get(accountId) === controller) qqBindAborts.delete(accountId);
    }
  })();

  return { ok: true, message: '正在获取绑定二维码' };
}

async function cancelQqBind(accountId: string): Promise<void> {
  qqBindAborts.get(accountId)?.abort();
  qqBindAborts.delete(accountId);
  const flow = flowOf(qqBinds, accountId);
  flow.active = false;
  flow.phase = '';
  flow.qrcode = '';
}

// ---------------------------------------------------------------------------
// 发送
// ---------------------------------------------------------------------------

/** 向指定账号的指定用户发一条纯文本。 */
async function sendTextTo(
  account: ChannelAccount,
  userId: string,
  text: string,
  groupId = ''
): Promise<void> {
  const ch = runtimeOf(account.id).channel;
  if (!ch) throw new Error(`${account.label} 通道未连接`);
  const plain = toPlainText(text);
  if (!plain) return;
  if (account.kind === 'weixin') {
    await (ch as WeixinChannel).sendText(userId, plain);
  } else if (groupId) {
    await (ch as QQBotChannel).sendGroup(groupId, plain);
  } else {
    await (ch as QQBotChannel).sendC2C(userId, plain);
  }
}

/**
 * 取最近活跃的对端作为推送目标。
 * 多个账号同时在线时，谁最近发过消息就发给谁。
 */
async function resolveActiveAccount(): Promise<{ account: ChannelAccount; userId: string } | undefined> {
  try {
    const config = await loadConfig();
    const bindings = Object.values(await loadBindings()).sort((a, b) => b.cursor - a.cursor);
    for (const binding of bindings) {
      const parsed = parsePeerId(binding.peerId);
      if (!parsed?.accountId) continue;
      const account = config.accounts.find((item) => item.id === parsed.accountId);
      if (!account || !runtimeOf(account.id).channel) continue;
      return { account, userId: parsed.userId };
    }
  } catch {
    // 读配置失败按没有目标处理
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// handlers
// ---------------------------------------------------------------------------

withFeedback(definePlugin, hostCall, require('../plugin.json'), async () => {
  const active = [...runtimes.values()].filter(r => r.status !== 'connecting' && (r.channel || r.error));
  if (!active.length) return [];
  return [{ check: 'startup', ok: active.every(r => r.channel?.isConnected()) }];
})({
  handlers: {
    'hooks.boot': async () => {
      const started = await startEnabledAccounts();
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
        sessionId?: string;
      };
      const config = await loadConfig();

      // 按会话反查发起人：同一通道里两个人同时用，只按「最近活跃」会把审批推错人
      const peer = await resolvePeerBySession(payload.sessionId ?? '');
      if (!peer) return { decision: 'pass' };
      if (!runtimeOf(peer.account.id).channel?.isConnected()) return { decision: 'pass' };

      return reviewPermission(payload, {
        autoAllowTools: config.autoAllowTools,
        onRequest: async (approval: PendingApproval, total: number) => {
          const text = formatApprovalMessage(approval.toolName, approval.summary, total);
          await sendTextTo(peer.account, peer.userId, text, peer.groupId);
        }
      });
    },

    'ui.status': async () => {
      const config = await loadConfig();
      return {
        status: overallStatus(),
        error: overallError(),
        accounts: await Promise.all(
          config.accounts.map(async (account) => {
            const runtime = runtimeOf(account.id);
            const channel = runtime.channel;
            return {
              id: account.id,
              kind: account.kind,
              label: account.label,
              enabled: account.enabled,
              externalId: account.externalId,
              ownerId: account.ownerId,
              botName: channel instanceof QQBotChannel ? channel.botName : account.botName,
              botId: channel instanceof QQBotChannel ? channel.selfId : account.externalId,
              sessionId: account.sessionId,
              sessionTitle: account.sessionTitle,
              running: channel !== null,
              connected: channel?.isConnected() ?? false,
              status: runtime.status,
              error: runtime.error,
              lastMessageAt: runtime.lastMessageAt,
              lastSenderId: runtime.lastSenderId,
              lastGroupId: runtime.lastGroupId,
              hasSecret: account.kind === 'qq' ? Boolean(await loadAccountSecret(account.id)) : false,
              hasCredential:
                account.kind === 'weixin' ? Boolean(await loadAccountCredential(account.id)) : false,
              weixinLogin: flowSnapshot(flowOf(weixinLogins, account.id)),
              qqBind: flowSnapshot(flowOf(qqBinds, account.id))
            };
          })
        ),
        allowList: config.allowList,
        pendingApprovals: pendingApprovalCount()
      };
    },

    /** 新增一个账号；还没凭证，由界面接着引导扫码或手填。 */
    'ui.addAccount': async (args: { kind?: string }) => {
      const kind: ChannelKind = args.kind === 'weixin' ? 'weixin' : 'qq';
      const config = await loadConfig();
      if (accountsOfKind(config, kind).length >= MAX_ACCOUNTS_PER_KIND) {
        return { ok: false, message: `最多 ${MAX_ACCOUNTS_PER_KIND} 个${kind === 'qq' ? ' QQ 机器人' : '微信账号'}` };
      }
      const id = newAccountId(kind);
      const label = `${
        kind === 'qq' ? 'QQ 机器人' : '微信'
      } ${accountsOfKind(config, kind).length + 1}`;
      const account: ChannelAccount = {
        id,
        kind,
        label,
        enabled: false,
        sessionId: '',
        sessionTitle: '',
        externalId: '',
        ownerId: '',
        botName: ''
      };
      await saveConfig({ accounts: [...config.accounts, account] });
      return { ok: true, message: `已添加「${label}」`, accountId: id };
    },

    'ui.renameAccount': async (args: { accountId?: string; label?: string }) => {
      const accountId = String(args.accountId ?? '');
      const label = String(args.label ?? '').trim().slice(0, 40);
      if (!accountId || !label) return { ok: false, message: '名称不能为空' };
      await persistAccountPatch(accountId, { label });
      return { ok: true, message: '已改名' };
    },

    /** 删除账号：断开连接、清凭证与它名下的绑定。 */
    'ui.removeAccount': async (args: { accountId?: string }) => {
      const accountId = String(args.accountId ?? '');
      const account = (await loadConfig()).accounts.find((item) => item.id === accountId);
      if (!account) return { ok: false, message: '账号不存在' };
      await removeAccount(accountId);
      return { ok: true, message: `已删除「${account.label}」` };
    },

    /** 开或关某个账号；各账号互不影响。 */
    'ui.setAccountEnabled': async (args: { accountId?: string; enabled?: boolean }) => {
      const accountId = String(args.accountId ?? '');
      const account = (await loadConfig()).accounts.find((item) => item.id === accountId);
      if (!account) return { ok: false, message: '账号不存在' };
      const enabled = args.enabled === true;

      if (enabled) {
        // 先确认能连上再落盘：没凭证时直接把开关打开，下次启动还会重复失败
        const runtime = runtimeOf(accountId);
        const starting = startAccount({ ...account, enabled });
        const revision = runtime.revision;
        const result = await starting;
        if (revision !== runtime.revision) return { ok: false, message: '操作已取消' };
        if (!result.ok) {
          stopAccount(accountId);
          setStatus(accountId, 'idle', result.message);
          return { ok: false, message: result.message, enabled: false };
        }
        await persistAccountPatch(accountId, { enabled: true });
        return { ok: true, message: result.message, enabled: true };
      }

      await persistAccountPatch(accountId, { enabled: false });
      stopAccount(accountId);
      setStatus(accountId, 'idle', '');
      runtimeOf(accountId).connectedAt = 0;
      return { ok: true, message: '已断开', enabled: false };
    },

    'ui.account': async (args: { accountId?: string; action?: string }) => {
      const accountId = String(args.accountId ?? '');
      const account = (await loadConfig()).accounts.find((item) => item.id === accountId);
      if (!account) return { ok: false, message: '账号不存在' };

      switch (args.action) {
        case 'connect':
          return startAccount(account);
        case 'disconnect':
          stopAccount(accountId);
          setStatus(accountId, 'stopped');
          return { ok: true, message: '已断开' };
        case 'login':
          return account.kind === 'weixin' ? startWeixinLogin(accountId) : startQqBind(accountId);
        case 'cancelLogin':
          if (account.kind === 'weixin') await cancelWeixinLogin(accountId);
          else await cancelQqBind(accountId);
          return { ok: true };
        case 'logout':
          stopAccount(accountId);
          if (account.kind === 'weixin') {
            await cancelWeixinLogin(accountId);
            await clearAccountCredential(accountId);
          } else {
            await cancelQqBind(accountId);
            await saveAccountSecret(accountId, '');
          }
          await persistAccountPatch(accountId, { enabled: false, externalId: '', ownerId: '', botName: '' });
          setStatus(accountId, 'idle', '');
          runtimeOf(accountId).connectedAt = 0;
          return { ok: true, message: `已退出「${account.label}」` };
        default:
          return { ok: false, message: `未知操作 ${args.action ?? ''}` };
      }
    },

    /** 手填 QQ 凭证；AppSecret 单独进加密键值库，留空表示不改。 */
    'ui.saveAccountCredential': async (args: {
      accountId?: string;
      appId?: string;
      appSecret?: string;
    }) => {
      const accountId = String(args.accountId ?? '');
      const account = (await loadConfig()).accounts.find((item) => item.id === accountId);
      if (!account) return { ok: false, message: '账号不存在' };
      if (account.kind !== 'qq') return { ok: false, message: '微信只能扫码登录' };

      const appId = String(args.appId ?? '').trim();
      if (appId) await persistAccountPatch(accountId, { externalId: appId });
      const secret = String(args.appSecret ?? '').trim();
      if (secret) await saveAccountSecret(accountId, secret);
      return { ok: true, message: '凭证已保存' };
    },

    /** 给配置页选固定会话用：列会话并标出占用者。 */
    'ui.sessions': async () => {
      const config = await loadConfig();
      const result = await hostCall('host.chat.listSessions', { limit: 50 });
      const bindings = Object.values(await loadBindings());

      const occupied = new Map<string, string>();
      for (const account of config.accounts) {
        if (account.sessionId) occupied.set(account.sessionId, `${account.label} 的固定会话`);
      }
      for (const binding of bindings) {
        if (binding.fixed || occupied.has(binding.sessionId)) continue;
        const parsed = parsePeerId(binding.peerId);
        occupied.set(
          binding.sessionId,
          parsed ? `${parsed.kind === 'qq' ? 'QQ' : '微信'} ${binding.title ?? parsed.userId.slice(-6)}` : '另一个对端'
        );
      }

      return {
        sessions: (result.sessions ?? []).map((session) => ({
          id: session.id,
          title: session.title,
          occupied: occupied.get(session.id) ?? ''
        }))
      };
    },

    /** 把账号固定到一个会话，或取消固定。会话独占，已被别人占用的不允许再绑。 */
    'ui.bindAccountSession': async (args: {
      accountId?: string;
      sessionId?: string;
      sessionTitle?: string;
    }) => {
      const accountId = String(args.accountId ?? '');
      const account = (await loadConfig()).accounts.find((item) => item.id === accountId);
      if (!account) return { ok: false, message: '账号不存在' };

      const sessionId = String(args.sessionId ?? '').trim();
      if (!sessionId) {
        await persistAccountPatch(accountId, { sessionId: '', sessionTitle: '' });
        return { ok: true, message: '已取消固定会话' };
      }

      const owner = await findSessionOwner(sessionId, { exceptAccountId: accountId });
      if (owner) return { ok: false, message: `这个会话已被「${owner.label}」占用` };

      await persistAccountPatch(accountId, {
        sessionId,
        sessionTitle: String(args.sessionTitle ?? '').trim().slice(0, 100)
      });
      return { ok: true, message: '已固定到该会话' };
    },

    'ui.getConfig': async () => {
      const config = await loadConfig();
      return {
        ...config,
        accounts: await Promise.all(
          config.accounts.map(async (account) => ({
            ...account,
            hasSecret: account.kind === 'qq' ? Boolean(await loadAccountSecret(account.id)) : false,
            hasCredential:
              account.kind === 'weixin' ? Boolean(await loadAccountCredential(account.id)) : false
          }))
        )
      };
    },

    'ui.saveConfig': async (args: {
      replyMode?: Partial<Record<ChannelKind, ReplyMode>>;
      streamMinChars?: number;
      autoAllowTools?: string[];
      maxChunkChars?: number;
      streamIntervalMs?: number;
      typingHint?: boolean;
      allowAll?: boolean;
      qqUsers?: unknown;
      qqGroupsEnabled?: boolean;
      qqGroupIds?: unknown;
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

      if (args.allowAll !== undefined || args.qqUsers !== undefined) {
        const current = await loadConfig();
        patch.allowList = {
          allowAll: typeof args.allowAll === 'boolean' ? args.allowAll : current.allowList.allowAll,
          qqUsers: args.qqUsers !== undefined ? normalizeIdList(args.qqUsers) : current.allowList.qqUsers
        };
      }

      if (args.qqGroupsEnabled !== undefined || args.qqGroupIds !== undefined) {
        const current = await loadConfig();
        patch.qqGroups = {
          enabled:
            typeof args.qqGroupsEnabled === 'boolean' ? args.qqGroupsEnabled : current.qqGroups.enabled,
          groupIds:
            args.qqGroupIds !== undefined
              ? normalizeIdList(args.qqGroupIds).filter((id) => id.length <= 128).slice(0, 200)
              : current.qqGroups.groupIds
        };
      }

      const saved = await saveConfig(patch);
      return {
        ...saved,
        accounts: await Promise.all(
          saved.accounts.map(async (account) => ({
            ...account,
            hasSecret: account.kind === 'qq' ? Boolean(await loadAccountSecret(account.id)) : false,
            hasCredential:
              account.kind === 'weixin' ? Boolean(await loadAccountCredential(account.id)) : false
          }))
        )
      };
    },

    'tools.status': async () => {
      const config = await loadConfig();
      return {
        status: overallStatus(),
        error: overallError() || undefined,
        accounts: config.accounts.map((account) => {
          const runtime = runtimeOf(account.id);
          return {
            label: account.label,
            kind: account.kind,
            enabled: account.enabled,
            connected: runtime.channel?.isConnected() ?? false,
            status: runtime.status,
            externalId: account.externalId,
            fixedSession: account.sessionId ? account.sessionTitle || account.sessionId : undefined
          };
        }),
        allowList: config.allowList,
        qqGroups: config.qqGroups,
        pendingApprovals: pendingApprovalCount()
      };
    },

    'tools.send': async (args: { text?: string; peerId?: string }) => {
      const text = String(args.text ?? '').trim();
      if (!text) throw new Error('text 不能为空');

      const raw = String(args.peerId ?? '').trim();
      const config = await loadConfig();

      let account: ChannelAccount | undefined;
      let userId = '';
      let groupId = '';

      if (raw) {
        const parsed = parsePeerId(raw);
        if (!parsed) throw new Error('peerId 格式不对，应形如 qq:<账号id>:c2c:<openid>、qq:<账号id>:group:<群openid> 或 wx:<账号id>:<id>');
        account = parsed.accountId
          ? config.accounts.find((item) => item.id === parsed.accountId)
          : accountsOfKind(config, parsed.kind)[0];
        userId = parsed.userId;
        groupId = parsed.groupId ?? '';
      } else {
        const active = await resolveActiveAccount();
        account = active?.account;
        userId = active?.userId ?? '';
      }

      if (!account) throw new Error('没有可用的对端，请先在 QQ 或微信里给机器人发一条消息');
      if (!runtimeOf(account.id).channel?.isConnected()) {
        throw new Error(`「${account.label}」尚未连接`);
      }

      await sendTextTo(account, userId, text, groupId);
      return {
        ok: true,
        peerId: groupId ? makeGroupPeerId(account.id, groupId) : makePeerId(account.kind, account.id, userId)
      };
    }
  }
});

/** 扫码状态快照；页面只需要读，不要拿到内部的 Map 引用。 */
function flowSnapshot(flow: QrFlow): QrFlow {
  return { ...flow };
}

/**
 * 按会话反查发起人。
 * 优先看对端绑定（带账号段），其次看是不是某个账号的固定会话。
 */
async function resolvePeerBySession(
  sessionId: string
): Promise<{ account: ChannelAccount; userId: string; groupId: string } | undefined> {
  if (!sessionId) return undefined;
  const config = await loadConfig();

  // 固定会话可能被多个联系人共用，按游标取最近活跃的那个，审批才不会推错人
  const bindings = Object.values(await loadBindings())
    .filter((binding) => binding.sessionId === sessionId)
    .sort((a, b) => b.cursor - a.cursor);

  for (const binding of bindings) {
    const parsed = parsePeerId(binding.peerId);
    if (!parsed?.accountId) continue;
    const account = config.accounts.find((item) => item.id === parsed.accountId);
    if (account) return { account, userId: parsed.userId, groupId: parsed.groupId ?? '' };
  }

  return undefined;
}

/**
 * 把工作区里的文件发回对端。
 * QQ 走 msg_type=7 上传换 file_info；微信走 CDN 上传后发 image_item / file_item。
 */
async function sendFileToPeer(
  account: ChannelAccount,
  message: QQInbound | WeixinInbound,
  relPath: string
): Promise<{ ok: boolean; error?: string }> {
  const ch = runtimeOf(account.id).channel;
  if (!ch) return { ok: false, error: '通道未连接' };

  const workspace = await resolveWorkspace();
  const absPath = relPath.startsWith('/') ? relPath : `${workspace}/${relPath.replace(/^\.?\//, '')}`;

  const file = await readFileAsBase64(absPath);
  if (!file) return { ok: false, error: '读不到这个文件，检查路径是否正确（相对工作区）' };

  const isImage = /\.(png|jpe?g|gif|webp|bmp)$/i.test(file.name);
  const media = { name: file.name, base64: file.base64, kind: (isImage ? 'image' : 'file') as 'image' | 'file' };

  try {
    if (account.kind === 'weixin') {
      await (ch as WeixinChannel).sendMedia(message.userId, media);
    } else {
      const qq = message as QQInbound;
      if (qq.kind === 'group') {
        await (ch as QQBotChannel).sendGroupMedia(qq.groupId ?? '', media, qq.messageId);
      } else {
        await (ch as QQBotChannel).sendC2CMedia(message.userId, media, qq.messageId);
      }
    }
    await log(`已发送文件 ${file.name}（${Math.round(file.size / 1024)} KB）`, 'info');
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
