import { hostCall } from '@jieapi/plugin-sdk';
import type { ChatMessage } from '@jieapi/plugin-sdk';
import { listApprovals, pickInteraction, type PendingInteraction } from './interactions.js';

export interface SendOutcome {
  ok: boolean;
  /** 失败原因，可直接回给 IM 用户。 */
  reason?: string;
  /** 建议的重试提示。 */
  retryable?: boolean;
}

function describeError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  if (raw.includes('CHAT_UI_UNAVAILABLE')) return 'AiCode 聊天界面未就绪，请打开 App 主界面后重试';
  if (raw.includes('CHAT_BUSY')) return '会话队列已满，请稍后再试';
  if (raw.includes('PLUGIN_INACTIVE')) return '插件未启用';
  if (raw.includes('WORKSPACE_UNAVAILABLE')) return '当前没有可用工作区';
  if (raw.includes('SESSION_NOT_FOUND')) return '会话不存在，可能已被删除';
  if (raw.includes('MODE_UNSUPPORTED')) return '该模式不被支持';
  return raw.slice(0, 300);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 探测会话是否还在。
 * 用户可能在 App 里把会话删了，而绑定记录还指着它；
 * 不检查就会一直往一个不存在的会话发消息。
 */
export async function sessionExists(sessionId: string): Promise<boolean> {
  if (!sessionId) return false;
  try {
    const result = await hostCall('host.chat.getSession', { sessionId });
    return Boolean(result?.session?.id);
  } catch {
    return false;
  }
}

/** 聊天页未就绪时按退避重试，最多 3 次。 */
export async function createSession(title: string, mode: 'build' | 'plan' = 'build'): Promise<string> {
  const result = await hostCall('host.chat.createSession', { title: title.slice(0, 100), mode });
  const sessionId = result.session?.id;
  if (!sessionId) throw new Error('创建会话失败：返回中没有 session.id');
  return sessionId;
}

export async function sendUserMessage(sessionId: string, text: string): Promise<SendOutcome> {
  const delays = [2000, 5000, 10000];
  let last = '';
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      const result = await hostCall('host.chat.sendMessage', { sessionId, text });
      if (result.accepted) return { ok: true };
      last = '消息未被接受';
    } catch (error) {
      last = describeError(error);
      if (!last.includes('聊天界面未就绪')) {
        return { ok: false, reason: last, retryable: false };
      }
    }
    if (attempt < delays.length) await sleep(delays[attempt]);
  }
  return { ok: false, reason: last, retryable: true };
}

export async function stopRun(sessionId: string): Promise<boolean> {
  try {
    const result = await hostCall('host.chat.stop', { sessionId });
    return result.accepted;
  } catch {
    return false;
  }
}

export interface WaitOutcome {
  timedOut: boolean;
  status: string;
  error?: string;
}

export async function waitForRun(sessionId: string, timeoutMs = 600000): Promise<WaitOutcome> {
  try {
    const result = await hostCall('host.chat.waitForRun', { sessionId, timeoutMs });
    return { timedOut: result.timedOut, status: result.run?.status ?? 'unknown', error: result.run?.error };
  } catch (error) {
    return { timedOut: false, status: 'error', error: describeError(error) };
  }
}

export interface WaitOptions {
  /** 等 run 启动的宽限时间，默认 4 秒。 */
  startGraceMs?: number;
  /** 总超时。 */
  timeoutMs?: number;
  /** 轮询间隔。 */
  pollMs?: number;
  /** 每次轮询发现新的交互请求时回调（返回 true 表示已推送过可跳过）。 */
  onInteraction?: (pending: PendingInteraction) => Promise<void>;
}

/**
 * 边等边查的等待。
 *
 * waitForRun 只在整轮结束时返回，AI 卡在提问/计划审批时它永远不返回，
 * 所以这里自己轮询 runState，顺便把交互请求推出去。
 */
export async function waitForRunPolling(
  sessionId: string,
  options: WaitOptions = {}
): Promise<WaitOutcome> {
  const timeoutMs = options.timeoutMs ?? 600000;
  const pollMs = options.pollMs ?? 1500;
  const deadline = Date.now() + timeoutMs;

  // sendMessage 返回 accepted 只代表入队，run 还没起来。
  // 此刻立刻查 getRunState 会拿到 running=false，误判成「已经跑完」，
  // 于是读不到任何 assistant 文本。先给它一点启动时间。
  const startGraceMs = options.startGraceMs ?? 4000;
  const graceDeadline = Date.now() + startGraceMs;
  let observedRunning = false;

  while (Date.now() < deadline) {
    const state = await getRunState(sessionId);

    if (state.running) {
      observedRunning = true;
    } else if (observedRunning || Date.now() >= graceDeadline) {
      // 要么已经观察到运行过再结束，要么启动窗口已过且确实没在跑
      return { timedOut: false, status: state.status };
    }

    if (options.onInteraction) {
      const pending = pickInteraction(await listApprovals(sessionId));
      if (pending) await options.onInteraction(pending);
    }

    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }

  return { timedOut: true, status: 'timeout' };
}

/**
 * 切换会话执行模式。
 * 宿主没有独立的 setMode 接口，createSession 的 mode 只在新建时生效，
 * 所以这里用 AICODE 的模式切换指令投递一条消息由聊天页处理。
 */
export async function switchMode(
  sessionId: string,
  mode: 'build' | 'plan'
): Promise<{ ok: boolean; error?: string }> {
  const outcome = await sendUserMessage(sessionId, mode === 'plan' ? '/plan' : '/build');
  return outcome.ok ? { ok: true } : { ok: false, error: outcome.reason };
}

export async function getRunState(sessionId: string): Promise<{ running: boolean; status: string }> {
  try {
    const result = await hostCall('host.chat.getRunState', { sessionId });
    return { running: Boolean(result.run?.running), status: result.run?.status ?? 'idle' };
  } catch {
    return { running: false, status: 'idle' };
  }
}

/** 拉取 timestamp 大于 after 的消息，用于增量回传。 */
export async function listMessagesAfter(sessionId: string, after: number): Promise<ChatMessage[]> {
  try {
    const result = await hostCall('host.chat.listMessages', { sessionId, limit: 50, after });
    return (result.messages ?? []).filter((message) => message.timestamp > after);
  } catch {
    return [];
  }
}

/** 取当前会话最新一条消息的时间戳；没有消息时返回 0。 */
export async function latestTimestamp(sessionId: string): Promise<number> {
  try {
    const result = await hostCall('host.chat.listMessages', { sessionId, limit: 50 });
    let max = 0;
    for (const message of result.messages ?? []) {
      if (message.timestamp > max) max = message.timestamp;
    }
    return max;
  } catch {
    return 0;
  }
}

export async function renameSession(sessionId: string, title: string): Promise<void> {
  try {
    await hostCall('host.chat.renameSession', { sessionId, title: title.slice(0, 100) });
  } catch {
    // 重命名失败不影响主流程
  }
}

/**
 * 生成当前轮的进度摘要。
 * 只读消息，不往会话里写任何东西，因此不会进入上下文。
 */
export async function describeProgress(sessionId: string): Promise<{
  running: boolean;
  status: string;
  tools: string[];
  latestText: string;
  errors: number;
}> {
  const state = await getRunState(sessionId);
  const messages = await listMessagesAfter(sessionId, 0);

  // 从后往前找本轮起始位置：最后一条 user 消息之后的就是本轮产出
  let startIndex = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === 'user') {
      startIndex = i;
      break;
    }
  }
  const round = messages.slice(startIndex);

  const tools: string[] = [];
  let errors = 0;
  let latestText = '';

  for (const message of round) {
    if (message.role === 'tool' && message.toolName) {
      const label = message.isError ? `${message.toolName}（失败）` : message.toolName;
      tools.push(label);
      if (message.isError) errors += 1;
    }
    // 记录本轮最新一段有内容的助手文本
    if (message.role === 'assistant' && message.content?.trim()) {
      latestText = message.content.trim();
    }
  }

  return { running: state.running, status: state.status, tools, latestText, errors };
}

/** 把本轮新增的 assistant 文本拼成一条回复。 */
export function collectAssistantText(messages: ChatMessage[]): string {
  const parts: string[] = [];
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    if (message.isCompactionMarker || message.isContextSummary) continue;
    const text = message.content?.trim();
    if (text) parts.push(text);
  }
  return parts.join('\n\n').trim();
}

/** 按最大长度切分，尽量在段落或换行处断开。 */
export function splitForIm(text: string, maxChars: number): string[] {
  const limit = Math.max(200, maxChars);
  if (text.length <= limit) return text ? [text] : [];

  const chunks: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n\n', limit);
    if (cut < limit * 0.5) cut = rest.lastIndexOf('\n', limit);
    if (cut < limit * 0.5) cut = limit;
    chunks.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) chunks.push(rest);
  return chunks.filter(Boolean);
}
