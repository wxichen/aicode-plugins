import { hostCall } from '@jieapi/plugin-sdk';
import { DEFAULT_QQBOT_CONFIG, type QQBotConfig } from './channels/qqbot.js';

export type ReplyMode = 'complete' | 'stream';

export interface PeerBinding {
  /** IM 侧对端标识。 */
  peerId: string;
  /** 当前绑定的 AiCode 会话。 */
  sessionId: string;
  /** 已回传到的消息时间戳，用于增量拉取。 */
  cursor: number;
  title?: string;
}

/** 插件模型的意图路由配置。 */
export interface ModelRouterConfig {
  /** 是否启用：启用后每条消息先交给插件模型判断。 */
  enabled: boolean;
  providerId: string;
  model: string;
}

export const DEFAULT_MODEL_ROUTER: ModelRouterConfig = {
  enabled: false,
  providerId: '',
  model: ''
};

export interface BridgeConfig {
  replyMode: ReplyMode;
  /** 只读工具自动放行白名单；命中即 allow。 */
  autoAllowTools: string[];
  /** 单条回复的最大字符数，超出分段发送。 */
  maxChunkChars: number;
  /** stream 模式轮询间隔。 */
  streamIntervalMs: number;
  /** 是否先回一条「正在处理」。 */
  typingHint: boolean;
  /** QQ 官方机器人参数。 */
  qqbot: QQBotConfig;
  /** 插件模型意图路由。 */
  modelRouter: ModelRouterConfig;
}

export const DEFAULT_CONFIG: BridgeConfig = {
  replyMode: 'complete',
  autoAllowTools: ['readFile', 'list', 'search', 'glob', 'todo', 'memory'],
  // 被动回复单聊只有 4 次额度，分段越少越不容易撞上限
  maxChunkChars: 1800,
  streamIntervalMs: 2500,
  // 官方机器人被动回复有条数上限，默认不额外占用一条
  typingHint: false,
  qqbot: { ...DEFAULT_QQBOT_CONFIG },
  modelRouter: { ...DEFAULT_MODEL_ROUTER }
};

/**
 * 配置与绑定全部走宿主加密键值库，不碰 host.fs.*。
 * 宿主对 data:// 之外的路径会拒绝，而 AICODE_DATA_DIR 在 SSH 模式下
 * 是容器路径，与 host.fs.* 操作的远端路径不一致，容易失败。
 */
const KV_CONFIG = 'bridge-config';
const KV_BINDINGS = 'bridge-bindings';
const KV_SECRET = 'qqbot-app-secret';

function mergeConfig(partial: Partial<BridgeConfig> | undefined): BridgeConfig {
  return {
    ...DEFAULT_CONFIG,
    ...(partial ?? {}),
    qqbot: { ...DEFAULT_QQBOT_CONFIG, ...(partial?.qqbot ?? {}) },
    modelRouter: { ...DEFAULT_MODEL_ROUTER, ...(partial?.modelRouter ?? {}) }
  };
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
