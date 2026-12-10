import { hostCall } from '@jieapi/plugin-sdk';
import { DEFAULT_QQBOT_CONFIG, type QQBotConfig } from './channels/qqbot.js';
import type { WeixinCredential } from './channels/weixin.js';

/** 插件支持的即时通讯通道。 */
export type ChannelKind = 'qq' | 'weixin';

export interface WeixinConfig {
  /** 扫码登录拿到的机器人 id，用于界面展示已登录哪个号。 */
  botId: string;
  /** 授权人自己的微信 id。 */
  userId: string;
}

export type ReplyMode = 'complete' | 'stream' | 'summary';

export interface PeerBinding {
  /** IM 侧对端标识。 */
  peerId: string;
  /** 当前绑定的 AiCode 会话。 */
  sessionId: string;
  /** 已回传到的消息时间戳，用于增量拉取。 */
  cursor: number;
  title?: string;
}

/** 来源白名单：按通道分别维护，不同通道的 id 不会重名。 */
export interface AllowList {
  /** 跳过白名单，任何来源都响应。 */
  allowAll: boolean;
  /** QQ 私聊 openid。 */
  qqUsers: string[];
  /** 微信 user_id。 */
  weixinUsers: string[];
}

export const DEFAULT_ALLOW_LIST: AllowList = {
  allowAll: false,
  qqUsers: [],
  weixinUsers: []
};

export interface BridgeConfig {
  /**
   * 每个通道自己的回复方式。
   * QQ 被平台限制（同一条消息最多回 4 条），默认等结束再切分；
   * 微信不限条数，默认边跑边推。
   */
  replyMode: Record<ChannelKind, ReplyMode>;
  /**
   * stream 模式下至少攻够这么多字才推一次。
   * 按内容量节流而不是按时间：一轮任务里模型的回复段落长短不一，
   * 按时间推会把「好的」「我先看一下」这种短句单独发出去刷屏。
   */
  streamMinChars: number;
  /** 只读工具自动放行白名单；命中即 allow。 */
  autoAllowTools: string[];
  /** 单条回复的最大字符数，超出分段发送。 */
  maxChunkChars: number;
  /** stream 模式轮询间隔。 */
  streamIntervalMs: number;
  /** 是否先回一条「正在处理」。 */
  typingHint: boolean;
  /** 各通道的启用开关；两个通道可以同时在线。 */
  channels: { qq: boolean; weixin: boolean };
  /** 来源白名单。 */
  allowList: AllowList;
  /** QQ 官方机器人参数。 */
  qqbot: QQBotConfig;
  /** 微信扫码登录后的账号信息（不含凭证）。 */
  weixin: WeixinConfig;
}

export const DEFAULT_CONFIG: BridgeConfig = {
  replyMode: { qq: 'complete', weixin: 'stream' },
  streamMinChars: 200,
  autoAllowTools: ['readFile', 'list', 'search', 'glob', 'todo', 'memory'],
  // 被动回复单聊只有 4 次额度，分段越少越不容易撞上限
  maxChunkChars: 1800,
  streamIntervalMs: 2500,
  // 官方机器人被动回复有条数上限，默认不额外占用一条
  typingHint: false,
  channels: { qq: true, weixin: false },
  allowList: { ...DEFAULT_ALLOW_LIST },
  qqbot: { ...DEFAULT_QQBOT_CONFIG },
  weixin: { botId: '', userId: '' }
};

/**
 * 配置与绑定全部走宿主加密键值库，不碰 host.fs.*。
 * 宿主对 data:// 之外的路径会拒绝，而 AICODE_DATA_DIR 在 SSH 模式下
 * 是容器路径，与 host.fs.* 操作的远端路径不一致，容易失败。
 */
const KV_CONFIG = 'bridge-config';
const KV_BINDINGS = 'bridge-bindings';
const KV_SECRET = 'qqbot-app-secret';
const KV_WEIXIN_CREDENTIAL = 'weixin-credential';

function mergeConfig(partial: Partial<BridgeConfig> | undefined): BridgeConfig {
  return {
    ...DEFAULT_CONFIG,
    ...(partial ?? {}),
    replyMode: normalizeReplyMode((partial as { replyMode?: unknown } | undefined)?.replyMode),
    streamMinChars: clampNumber((partial as { streamMinChars?: unknown } | undefined)?.streamMinChars, 200, 50, 2000),
    channels: { ...DEFAULT_CONFIG.channels, ...(partial?.channels ?? {}) },
    allowList: normalizeAllowList(partial?.allowList),
    qqbot: { ...DEFAULT_QQBOT_CONFIG, ...(partial?.qqbot ?? {}) },
    weixin: { botId: '', userId: '', ...(partial?.weixin ?? {}) }
  };
}

function clampNumber(raw: unknown, fallback: number, min: number, max: number): number {
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function isReplyMode(value: unknown): value is ReplyMode {
  return value === 'complete' || value === 'stream' || value === 'summary';
}

/**
 * replyMode 以前是一个字符串，现在按通道各一份。
 * 读到旧结构时把同一个值当作两个通道的默认值，避免升级后配置丢失。
 */
export function normalizeReplyMode(raw: unknown): Record<ChannelKind, ReplyMode> {
  if (typeof raw === 'string') {
    const mode = isReplyMode(raw) ? raw : DEFAULT_CONFIG.replyMode.qq;
    return { qq: mode, weixin: mode };
  }
  const source = (raw ?? {}) as Partial<Record<ChannelKind, unknown>>;
  return {
    qq: isReplyMode(source.qq) ? source.qq : DEFAULT_CONFIG.replyMode.qq,
    weixin: isReplyMode(source.weixin) ? source.weixin : DEFAULT_CONFIG.replyMode.weixin
  };
}

/** 只采纳合法值，非法项保持原值，避免一次误传把用户设置重置掉。 */
export function mergeReplyMode(
  current: Record<ChannelKind, ReplyMode>,
  patch: unknown
): Record<ChannelKind, ReplyMode> {
  const source = (patch ?? {}) as Partial<Record<ChannelKind, unknown>>;
  return {
    qq: isReplyMode(source.qq) ? source.qq : current.qq,
    weixin: isReplyMode(source.weixin) ? source.weixin : current.weixin
  };
}

/** 白名单兼容逗号/顿号分隔的字符串输入，并去空去重。 */
export function normalizeIdList(raw: unknown): string[] {
  const source = Array.isArray(raw) ? raw : String(raw ?? '').split(/[,，\s\n]+/);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of source) {
    const value = String(item ?? '').trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

export function normalizeAllowList(raw: unknown): AllowList {
  const source = (raw ?? {}) as Partial<AllowList>;
  return {
    allowAll: source.allowAll === true,
    qqUsers: normalizeIdList(source.qqUsers),
    weixinUsers: normalizeIdList(source.weixinUsers)
  };
}

/**
 * 判断一个来源是否允许驱动 AiCode。
 *
 * 白名单默认是空的，也就是谁都不放行：插件能让 IM 那头的人直接操作
 * 这台设备上的 agent，宁可让用户先填一次 id，也不要默认敞开。
 */
export function isSourceAllowed(
  kind: ChannelKind,
  userId: string,
  list: AllowList
): boolean {
  if (list.allowAll) return true;
  const id = userId.trim();
  if (!id) return false;
  return kind === 'weixin' ? list.weixinUsers.includes(id) : list.qqUsers.includes(id);
}

async function readKey(key: string): Promise<string> {
  try {
    const result = await hostCall('host.secrets.get', { key });
    return result.value ?? '';
  } catch {
    return '';
  }
}

async function writeKey(key: string, value: string): Promise<void> {
  if (!value) {
    await hostCall('host.secrets.delete', { key }).catch(() => undefined);
    return;
  }
  await hostCall('host.secrets.set', { key, value });
}

export async function loadConfig(): Promise<BridgeConfig> {
  const raw = await readKey(KV_CONFIG);
  if (!raw) return mergeConfig(undefined);
  try {
    return mergeConfig(JSON.parse(raw) as Partial<BridgeConfig>);
  } catch {
    return mergeConfig(undefined);
  }
}

export async function saveConfig(patch: Partial<BridgeConfig>): Promise<BridgeConfig> {
  const current = await loadConfig();
  const next = mergeConfig({ ...current, ...patch });
  // AppSecret 单独放，避免和普通配置混在一起
  const { qqbot, ...rest } = next;
  const toStore: BridgeConfig = {
    ...rest,
    qqbot: { ...qqbot, appSecret: '' }
  };
  await writeKey(KV_CONFIG, JSON.stringify(toStore));
  return next;
}

export async function loadBindings(): Promise<Record<string, PeerBinding>> {
  const raw = await readKey(KV_BINDINGS);
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, PeerBinding>;
  } catch {
    return {};
  }
}

async function persistBindings(bindings: Record<string, PeerBinding>): Promise<void> {
  await writeKey(KV_BINDINGS, JSON.stringify(bindings));
}

export async function getBinding(peerId: string): Promise<PeerBinding | undefined> {
  return (await loadBindings())[peerId];
}

export async function saveBinding(binding: PeerBinding): Promise<void> {
  const bindings = await loadBindings();
  bindings[binding.peerId] = binding;
  await persistBindings(bindings);
}

export async function removeBinding(peerId: string): Promise<void> {
  const bindings = await loadBindings();
  delete bindings[peerId];
  await persistBindings(bindings);
}

/** AppSecret 放宿主加密键值库，不写明文。 */
export async function loadAppSecret(): Promise<string> {
  return readKey(KV_SECRET);
}

export async function saveAppSecret(secret: string): Promise<void> {
  await writeKey(KV_SECRET, secret);
}

/** 微信登录凭证整体存在加密键值库里。 */
export async function loadWeixinCredential(): Promise<WeixinCredential | undefined> {
  const raw = await readKey(KV_WEIXIN_CREDENTIAL);
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as Partial<WeixinCredential>;
    if (!parsed.botToken || !parsed.botId) return undefined;
    return {
      botToken: parsed.botToken,
      botId: parsed.botId,
      userId: parsed.userId ?? '',
      baseUrl: parsed.baseUrl
    };
  } catch {
    return undefined;
  }
}

export async function saveWeixinCredential(credential: WeixinCredential): Promise<void> {
  await writeKey(KV_WEIXIN_CREDENTIAL, JSON.stringify(credential));
}

export async function clearWeixinCredential(): Promise<void> {
  await writeKey(KV_WEIXIN_CREDENTIAL, '');
}
