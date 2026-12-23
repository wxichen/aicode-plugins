import crypto from 'node:crypto';
import { hostCall } from '@jieapi/plugin-sdk';
import type { WeixinCredential } from './channels/weixin.js';

/** 插件支持的即时通讯通道。 */
export type ChannelKind = 'qq' | 'weixin';

/**
 * 一个已配置的机器人账号。
 *
 * 微信是一个微信号扫一次码换一个 bot，QQ 是一个 AppID 一个机器人，
 * 两者都用「账号」这一层表达，运行态、凭证、绑定都挂在这个 id 下。
 */
export interface ChannelAccount {
  /** 稳定 id，绑定与凭证快照的键；改名不会改它。 */
  id: string;
  kind: ChannelKind;
  /** 展示名，默认按平台与序号生成，可改。 */
  label: string;
  /** 是否随插件启动自动连接。 */
  enabled: boolean;
  /**
   * 账号级固定会话：该账号收到的所有消息都进这个会话。
   * 空串表示按对端各自绑定（默认行为）。
   */
  sessionId: string;
  /** 固定会话的标题，用于界面展示，避免每次回查会话列表。 */
  sessionTitle: string;
  /** QQ 是 AppID，微信是 ilink_bot_id。 */
  externalId: string;
  /** 微信扫码人自己的 id；QQ 用不到。 */
  ownerId: string;
  /** QQ 连上网关后由平台下发的机器人昵称。 */
  botName: string;
}

export type ReplyMode = 'complete' | 'stream' | 'summary';

export interface PeerBinding {
  /** IM 侧对端标识，形如 `qq:<accountId>:c2c:<openid>` 或 `wx:<accountId>:<userId>`。 */
  peerId: string;
  /** 当前绑定的 AiCode 会话。 */
  sessionId: string;
  /** 已回传到的消息时间戳，用于增量拉取。 */
  cursor: number;
  title?: string;
  /**
   * true 表示这条绑定来自账号级固定会话，不是对端自己占下的会话。
   * 它只是给回传游标与「最近活跃」留痕，不参与会话独占占用的判断。
   */
  fixed?: boolean;
}

/**
 * 来源白名单。
 *
 * QQ 的 openid 是按 AppID 隔离的，同一个人在不同机器人下 id 不同，
 * 所以一张名单按「人」管理、跨账号共用即可。
 * 微信一个 bot 只服务扫码人自己，靠账号的 ownerId 过滤，不需要名单。
 */
export interface AllowList {
  /** 跳过白名单，任何来源都响应。 */
  allowAll: boolean;
  /** QQ 私聊 openid。 */
  qqUsers: string[];
}

export const DEFAULT_ALLOW_LIST: AllowList = {
  allowAll: false,
  qqUsers: []
};

export const DEFAULT_QQ_GROUPS: QQGroupConfig = {
  enabled: false,
  groupIds: []
};

/** 群 openid 的单条上限与群数上限，防止误把枚举贴进来。 */
const MAX_GROUPS = 200;

export interface BridgeConfig {
  /**
   * 每个通道自己的回复方式。
   * QQ 被平台限制（同一条消息最多回 4 条），默认等结束再切分；
   * 微信不限条数，默认边跑边推。
   */
  replyMode: Record<ChannelKind, ReplyMode>;
  /**
   * stream 模式下至少攒够这么多字才推一次。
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
  /** 已配置的机器人账号；QQ 与微信可以同时在线，同类也可以多个。 */
  accounts: ChannelAccount[];
  /** 来源白名单（仅 QQ 使用）。 */
  allowList: AllowList;
  /**
   * QQ 群聊。默认关闭：机器人被拉进群不等于愿意让那个群驱动这台设备，
   * 必须由主人在配置页里逐个放行群 openid。
   */
  qqGroups: QQGroupConfig;
}

/**
 * 群聊白名单。
 *
 * 只按群放行，不按人：群里任何一个成员 @ 机器人都能触发，
 * 与私聊白名单是两个维度：私聊认人，群聊认群。
 */
export interface QQGroupConfig {
  enabled: boolean;
  /** 允许 @ 机器人 的群 openid。 */
  groupIds: string[];
}

/** QQ 开放平台个人账号最多建 5 个机器人，微信侧同样按这个上限收着。 */
export const MAX_ACCOUNTS_PER_KIND = 5;

export const DEFAULT_CONFIG: BridgeConfig = {
  replyMode: { qq: 'complete', weixin: 'stream' },
  streamMinChars: 200,
  autoAllowTools: ['readFile', 'list', 'search', 'glob', 'todo', 'memory'],
  // 被动回复单聊只有 4 次额度，分段越少越不容易撞上限
  maxChunkChars: 1800,
  streamIntervalMs: 2500,
  // 官方机器人被动回复有条数上限，默认不额外占用一条
  typingHint: false,
  accounts: [],
  allowList: { ...DEFAULT_ALLOW_LIST },
  qqGroups: { ...DEFAULT_QQ_GROUPS }
};

/**
 * 配置与绑定全部走宿主加密键值库，不碰 host.fs.*。
 * 宿主对 data:// 之外的路径会拒绝，而 AICODE_DATA_DIR 在 SSH 模式下
 * 是容器路径，与 host.fs.* 操作的远端路径不一致，容易失败。
 */
const KV_CONFIG = 'bridge-config';
const KV_BINDINGS = 'bridge-bindings';

/** 单账号时期的固定键，读到旧数据时回落到它们，保证升级后不用重新扫码。 */
const LEGACY_QQ_SECRET_KEY = 'qqbot-app-secret';
const LEGACY_WEIXIN_KEY = 'weixin-credential';
/** 从旧配置迁移出来的账号用固定 id，重复读取会得到同一个账号。 */
const LEGACY_QQ_ACCOUNT_ID = 'qq-default';
const LEGACY_WX_ACCOUNT_ID = 'wx-default';

function secretKey(accountId: string): string {
  return `qqbot-app-secret:${accountId}`;
}

function credentialKey(accountId: string): string {
  return `weixin-credential:${accountId}`;
}

/** 生成新的账号 id；用随机后缀避免「删掉再加」时复用旧凭证。 */
export function newAccountId(kind: ChannelKind): string {
  return `${kind === 'qq' ? 'qq' : 'wx'}-${crypto.randomUUID().slice(0, 8)}`;
}

function isChannelKind(value: unknown): value is ChannelKind {
  return value === 'qq' || value === 'weixin';
}

function isReplyMode(value: unknown): value is ReplyMode {
  return value === 'complete' || value === 'stream' || value === 'summary';
}

function text(value: unknown, max = 200): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

/**
 * 归一化账号列表：丢掉不合法的项、去掉重复 id，并给缺省项补上默认值。
 * 同一通道的账号数量按平台上限收着，多出来的直接截断而不是整体作废。
 */
export function normalizeAccounts(raw: unknown): ChannelAccount[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const counts: Record<ChannelKind, number> = { qq: 0, weixin: 0 };
  const result: ChannelAccount[] = [];

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const kind = record.kind;
    if (!isChannelKind(kind)) continue;
    const id = text(record.id, 64);
    if (!id || seen.has(id)) continue;
    if (counts[kind] >= MAX_ACCOUNTS_PER_KIND) continue;

    seen.add(id);
    counts[kind] += 1;
    result.push({
      id,
      kind,
      label: text(record.label, 40) || defaultAccountLabel(result, kind),
      enabled: record.enabled === true,
      sessionId: text(record.sessionId, 100),
      sessionTitle: text(record.sessionTitle, 100),
      externalId: text(record.externalId, 100),
      ownerId: text(record.ownerId, 100),
      botName: text(record.botName, 40)
    });
  }

  return result;
}

/** 默认名字按同类账号的序号排，如「QQ 机器人 2」「微信 2」。 */
function defaultAccountLabel(existing: ChannelAccount[], kind: ChannelKind): string {
  const index = existing.filter((account) => account.kind === kind).length + 1;
  return `${kind === 'qq' ? 'QQ 机器人' : '微信'} ${index}`;
}

/**
 * 旧配置只有一个 qqbot 与一个 weixin，升级时按它迁移成一个账号。
 * 没有填过凭证的通道不生成账号，免得列表里多两条空白项。
 */
function migrateLegacyAccounts(partial: Record<string, unknown>): ChannelAccount[] {
  const accounts: ChannelAccount[] = [];
  const legacyQq = (partial.qqbot ?? {}) as Record<string, unknown>;
  const legacyWx = (partial.weixin ?? {}) as Record<string, unknown>;
  const legacyChannels = (partial.channels ?? {}) as Record<string, unknown>;

  const appId = text(legacyQq.appId, 100);
  if (appId) {
    accounts.push({
      id: LEGACY_QQ_ACCOUNT_ID,
      kind: 'qq',
      label: 'QQ 机器人',
      enabled: legacyChannels.qq === true,
      sessionId: '',
      sessionTitle: '',
      externalId: appId,
      ownerId: '',
      botName: ''
    });
  }

  const botId = text(legacyWx.botId, 100);
  if (botId) {
    accounts.push({
      id: LEGACY_WX_ACCOUNT_ID,
      kind: 'weixin',
      label: '微信',
      enabled: legacyChannels.weixin === true,
      sessionId: '',
      sessionTitle: '',
      externalId: botId,
      ownerId: text(legacyWx.userId, 100),
      botName: ''
    });
  }

  return accounts;
}

function mergeConfig(partial: Partial<BridgeConfig> | undefined): BridgeConfig {
  const source = (partial ?? {}) as Record<string, unknown>;
  const rawAccounts = source.accounts;
  const accounts = Array.isArray(rawAccounts)
    ? normalizeAccounts(rawAccounts)
    : migrateLegacyAccounts(source);

  return {
    ...DEFAULT_CONFIG,
    ...(partial ?? {}),
    replyMode: normalizeReplyMode(partial?.replyMode),
    streamMinChars: clampNumber(partial?.streamMinChars, 200, 50, 2000),
    allowList: normalizeAllowList(partial?.allowList),
    qqGroups: normalizeQqGroups(partial?.qqGroups),
    accounts
  };
}

function clampNumber(raw: unknown, fallback: number, min: number, max: number): number {
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * replyMode 以前是一个字符串，后来按通道各一份。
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
    qqUsers: normalizeIdList(source.qqUsers)
  };
}

/** 群白名单：关掉就一律不认，免得残留列表在重新开启时一起生效。 */
export function normalizeQqGroups(raw: unknown): QQGroupConfig {
  const source = (raw ?? {}) as Partial<QQGroupConfig>;
  const groupIds = normalizeIdList(source.groupIds)
    .filter((id) => id.length <= 128)
    .slice(0, MAX_GROUPS);
  return {
    enabled: source.enabled === true,
    groupIds
  };
}

/**
 * 判断一个群是否允许驱动 AiCode。
 * 与私聊白名单无关：群是新的入口，默认谁都不放行。
 */
export function isGroupAllowed(list: QQGroupConfig, groupId: string): boolean {
  if (!list.enabled) return false;
  const id = groupId.trim();
  if (!id) return false;
  return list.groupIds.includes(id);
}

/**
 * 判断一个来源是否允许驱动 AiCode。
 *
 * 白名单默认是空的，也就是谁都不放行：插件能让 IM 那头的人直接操作
 * 这台设备上的 agent，宁可让用户先填一次 id，也不要默认敞开。
 * 微信按账号的 ownerId 过滤，不走这里。
 */
export function isSourceAllowed(kind: ChannelKind, userId: string, list: AllowList): boolean {
  if (kind === 'weixin') return true;
  if (list.allowAll) return true;
  const id = userId.trim();
  if (!id) return false;
  return list.qqUsers.includes(id);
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
  await writeKey(KV_CONFIG, JSON.stringify(next));
  return next;
}

export function getAccount(config: BridgeConfig, accountId: string): ChannelAccount | undefined {
  return config.accounts.find((account) => account.id === accountId);
}

export function accountsOfKind(config: BridgeConfig, kind: ChannelKind): ChannelAccount[] {
  return config.accounts.filter((account) => account.kind === kind);
}

// ---------------------------------------------------------------------------
// 对端标识
// ---------------------------------------------------------------------------

/**
 * 对端 id 里带账号段。
 * 同一个连接对象上挂多个机器人时，光靠 `c2c:<openid>` 分不清该用哪个账号回，
 * 而 openid 又是按 AppID 隔离的，所以账号必须进 id。
 */
export function makePeerId(kind: ChannelKind, accountId: string, userId: string): string {
  return kind === 'qq' ? `qq:${accountId}:c2c:${userId}` : `wx:${accountId}:${userId}`;
}

/**
 * 群的对端 id。
 * 群单独一段 `group:<群openid>`，与同一账号下的私聊天然隔开：
 * 同一个人先在私聊里绑了一个会话，再在群里 @ 机器人，不能串到上一个会话。
 */
export function makeGroupPeerId(accountId: string, groupId: string): string {
  return `qq:${accountId}:group:${groupId}`;
}

export interface ParsedPeerId {
  kind: ChannelKind;
  accountId: string;
  userId: string;
  /** 群聊时为群 openid；私聊为空。 */
  groupId?: string;
}

/** 解析对端 id；单账号时期写下的旧格式也能认出来。 */
export function parsePeerId(peerId: string): ParsedPeerId | undefined {
  if (peerId.startsWith('wx:')) {
    const rest = peerId.slice('wx:'.length);
    const cut = rest.indexOf(':');
    if (cut < 0) return { kind: 'weixin', accountId: '', userId: rest };
    return { kind: 'weixin', accountId: rest.slice(0, cut), userId: rest.slice(cut + 1) };
  }
  if (peerId.startsWith('qq:')) {
    const rest = peerId.slice('qq:'.length);
    const cut = rest.indexOf(':');
    if (cut < 0) return undefined;
    const accountId = rest.slice(0, cut);
    const tail = rest.slice(cut + 1);
    if (tail.startsWith('group:')) {
      const groupId = tail.slice('group:'.length);
      // 群没有单一「对端」，userId 用群本身占位，绑定与审批都按群走
      return { kind: 'qq', accountId, userId: groupId, groupId };
    }
    if (!tail.startsWith('c2c:')) return undefined;
    return { kind: 'qq', accountId, userId: tail.slice('c2c:'.length) };
  }
  if (peerId.startsWith('c2c:')) {
    return { kind: 'qq', accountId: '', userId: peerId.slice('c2c:'.length) };
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// 绑定
// ---------------------------------------------------------------------------

export async function loadBindings(): Promise<Record<string, PeerBinding>> {
  const raw = await readKey(KV_BINDINGS);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, PeerBinding>;
    const migrated = await migrateBindings(parsed);
    if (!migrated) return parsed;
    await persistBindings(migrated);
    return migrated;
  } catch {
    return {};
  }
}

/**
 * 旧 binding 的键没有账号段，升级时补上对应通道的第一个账号。
 * 找不到账号的绑定直接丢掉——没有账号就发不出消息，留着只会反复失败。
 */
async function migrateBindings(
  bindings: Record<string, PeerBinding>
): Promise<Record<string, PeerBinding> | undefined> {
  const legacyKeys = Object.keys(bindings).filter(
    (key) => key.startsWith('c2c:') || /^wx:[^:]+$/.test(key)
  );
  if (legacyKeys.length === 0) return undefined;

  const config = await loadConfig();
  const firstQq = accountsOfKind(config, 'qq')[0];
  const firstWx = accountsOfKind(config, 'weixin')[0];
  const next: Record<string, PeerBinding> = { ...bindings };

  for (const key of legacyKeys) {
    const binding = next[key];
    delete next[key];
    const parsed = parsePeerId(key);
    if (!binding || !parsed) continue;
    const account = parsed.kind === 'qq' ? firstQq : firstWx;
    if (!account) continue;
    next[makePeerId(parsed.kind, account.id, parsed.userId)] = binding;
  }

  return next;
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

export interface SessionOwner {
  /** 由某个对端占用时是它的 peerId。 */
  peerId?: string;
  /** 由某个账号的固定会话占用时是账号 id。 */
  accountId?: string;
  /** 直接展示给用户的占用者描述。 */
  label: string;
}

/**
 * 查一个会话当前被谁占着。
 * 会话是独占资源：一个会话同时只接一个对端或一个账号，
 * 否则两边的上下文和回传会搅在一起。
 */
export async function findSessionOwner(
  sessionId: string,
  options: { exceptPeerId?: string; exceptAccountId?: string } = {}
): Promise<SessionOwner | undefined> {
  if (!sessionId) return undefined;
  const config = await loadConfig();

  for (const account of config.accounts) {
    if (account.sessionId !== sessionId) continue;
    if (options.exceptAccountId && account.id === options.exceptAccountId) continue;
    return { accountId: account.id, label: `${account.label} 的固定会话` };
  }

  const bindings = await loadBindings();
  for (const binding of Object.values(bindings)) {
    if (binding.sessionId !== sessionId) continue;
    if (binding.fixed) continue;
    if (options.exceptPeerId && binding.peerId === options.exceptPeerId) continue;
    const parsed = parsePeerId(binding.peerId);
    return {
      peerId: binding.peerId,
      label: parsed ? `${parsed.kind === 'qq' ? 'QQ' : '微信'} 用户 ${parsed.userId.slice(-6)}` : '另一个对端'
    };
  }

  return undefined;
}

// ---------------------------------------------------------------------------
// 凭证
// ---------------------------------------------------------------------------

/**
 * AppSecret 放宿主加密键值库，按账号分键。
 * 单账号时期用的是固定键，读到默认账号时回落到它，升级后不必重新扫码或重填。
 */
export async function loadAccountSecret(accountId: string): Promise<string> {
  const value = await readKey(secretKey(accountId));
  if (value) return value;
  if (accountId === LEGACY_QQ_ACCOUNT_ID) return readKey(LEGACY_QQ_SECRET_KEY);
  return '';
}

export async function saveAccountSecret(accountId: string, secret: string): Promise<void> {
  await writeKey(secretKey(accountId), secret);
  // 默认账号可能还在用旧键，退出登录时一并清掉，否则「删除」之后还能连上
  if (accountId === LEGACY_QQ_ACCOUNT_ID && !secret) await writeKey(LEGACY_QQ_SECRET_KEY, '');
}

async function readCredential(key: string): Promise<WeixinCredential | undefined> {
  const raw = await readKey(key);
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

/** 微信登录凭证整体存在加密键值库里，同样按账号分键。 */
export async function loadAccountCredential(accountId: string): Promise<WeixinCredential | undefined> {
  return (await readCredential(credentialKey(accountId))) ??
    (accountId === LEGACY_WX_ACCOUNT_ID ? readCredential(LEGACY_WEIXIN_KEY) : undefined);
}

export async function saveAccountCredential(
  accountId: string,
  credential: WeixinCredential
): Promise<void> {
  await writeKey(credentialKey(accountId), JSON.stringify(credential));
}

export async function clearAccountCredential(accountId: string): Promise<void> {
  await writeKey(credentialKey(accountId), '');
  if (accountId === LEGACY_WX_ACCOUNT_ID) await writeKey(LEGACY_WEIXIN_KEY, '');
}

/** 删除某个账号名下的全部对端绑定；账号被删时调用。 */
export async function removeBindingsByAccount(accountId: string): Promise<void> {
  const bindings = await loadBindings();
  let changed = false;
  for (const key of Object.keys(bindings)) {
    if (parsePeerId(key)?.accountId !== accountId) continue;
    delete bindings[key];
    changed = true;
  }
  if (changed) await persistBindings(bindings);
}
