import type { ChatMessage } from '@jieapi/plugin-sdk';
import {
  collectAssistantText,
  getRunState,
  listMessagesAfter,
  splitForIm,
  waitForRunPolling
} from './aiSession.js';
import {
  forgetNotified,
  hasNotified,
  listApprovals,
  markNotified,
  pickInteraction,
  type PendingInteraction
} from './interactions.js';
import type { BridgeConfig } from '../store.js';

export interface ReplySink {
  /** 发一条文本到 IM。 */
  send: (text: string) => Promise<void>;
  /** 输入状态提示，失败可忽略。 */
  typing?: (active: boolean) => Promise<void>;
}

/**
 * 把 AI 的提问/计划审批推到 IM。
 * 同一个 requestId 只推一次，避免反复占用被动回复额度。
 */
function interactionNotifier(sink: ReplySink) {
  return async (pending: PendingInteraction): Promise<void> => {
    if (hasNotified(pending.requestId)) return;
    markNotified(pending.requestId);
    try {
      await sink.send(pending.text);
    } catch {
      // 推送失败时撤销标记，下一轮还会再试
      forgetNotified(pending.requestId);
    }
  };
}

export interface ReplyResult {
  /** 实际回传的文本（已分段发送）。 */
  sentChunks: number;
  /** 结束状态。 */
  status: string;
  /** 本轮最后的 assistant 文本时间戳，用于推进游标。 */
  lastTimestamp: number;
}

function lastTimestampOf(messages: ChatMessage[]): number {
  let max = 0;
  for (const message of messages) {
    if (message.timestamp > max) max = message.timestamp;
  }
  return max;
}

/** 被动回复帧数上限（单聊 4 条）；分段超过这个数必然发不完。 */
const MAX_CHUNKS = 4;

async function emitText(sink: ReplySink, text: string, maxChars: number): Promise<number> {
  let chunks = splitForIm(text, maxChars);

  // 超过可用条数时，把余下内容合并成最后一条，确保内容不丢
  if (chunks.length > MAX_CHUNKS) {
    const head = chunks.slice(0, MAX_CHUNKS - 1);
    const tail = chunks.slice(MAX_CHUNKS - 1).join('\n\n');
    chunks = [...head, tail];
  }

  for (const chunk of chunks) {
    await sink.send(chunk);
  }
  return chunks.length;
}

/**
 * complete 模式：等本轮结束后一次性回传。
 */
export async function replyComplete(
  sessionId: string,
  startCursor: number,
  config: BridgeConfig,
  sink: ReplySink
): Promise<ReplyResult> {
  await sink.typing?.(true);
  const outcome = await waitForRunPolling(sessionId, {
    timeoutMs: 600000,
    onInteraction: interactionNotifier(sink)
  });
  await sink.typing?.(false);

  const messages = await listMessagesAfter(sessionId, startCursor);
  const lastTimestamp = lastTimestampOf(messages);

  if (outcome.status === 'error') {
    const detail = outcome.error ? `：${outcome.error.slice(0, 300)}` : '';
    await sink.send(`本轮执行失败${detail}`);
    return { sentChunks: 1, status: outcome.status, lastTimestamp };
  }
  if (outcome.status === 'cancelled') {
    await sink.send('本轮已停止');
    return { sentChunks: 1, status: outcome.status, lastTimestamp };
  }
  if (outcome.timedOut) {
    const partial = collectAssistantText(messages);
    if (partial) await emitText(sink, `${partial}\n\n（等待超时，任务可能仍在执行，可发 /status 查看）`, config.maxChunkChars);
    else await sink.send('等待超时，任务可能仍在执行，可发 /status 查看');
    return { sentChunks: 1, status: 'timeout', lastTimestamp };
  }

  const text = collectAssistantText(messages);
  if (!text) {
    await sink.send('本轮没有文本输出');
    return { sentChunks: 1, status: outcome.status, lastTimestamp };
  }

  const sentChunks = await emitText(sink, text, config.maxChunkChars);
  return { sentChunks, status: outcome.status, lastTimestamp };
}

/**
 * stream 模式：轮次进行中按间隔推送增量，结束后补发剩余部分。
 * QQ 不支持编辑已发消息，因此只发新增片段并做节流。
 */
export async function replyStream(
  sessionId: string,
  startCursor: number,
  config: BridgeConfig,
  sink: ReplySink
): Promise<ReplyResult> {
  await sink.typing?.(true);

  let sentChars = 0;
  let sentChunks = 0;
  const interval = Math.max(1000, config.streamIntervalMs);

  const flush = async (force: boolean) => {
    // 始终从起点拉全量：同一条 assistant 条目会持续追加文本，
    // 按 timestamp 切片会丢掉同一条目内的后续内容。
    const messages = await listMessagesAfter(sessionId, startCursor);
    const full = collectAssistantText(messages);
    if (full.length <= sentChars) return;

    const pending = full.slice(sentChars);
    // 尽量在段落边界断句，避免把半个词推出去
    const ready = force ? pending : cutAtBoundary(pending);
    if (!ready.trim()) return;

    sentChunks += await emitText(sink, ready.trim(), config.maxChunkChars);
    sentChars += ready.length;
  };

  const notify = interactionNotifier(sink);

  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, interval));
    const state = await getRunState(sessionId);
    if (!state.running) break;
    // 流式模式下同样要检查交互请求，否则卡在提问时也会一直等
    const pending = pickInteraction(await listApprovals(sessionId));
    if (pending) await notify(pending);
    await flush(false);
  }

  await flush(true);
  await sink.typing?.(false);

  const finalMessages = await listMessagesAfter(sessionId, startCursor);
  const finalTimestamp = lastTimestampOf(finalMessages);

  if (sentChunks === 0) {
    const text = collectAssistantText(finalMessages);
    if (text) sentChunks += await emitText(sink, text, config.maxChunkChars);
    else {
      await sink.send('本轮没有文本输出');
      sentChunks = 1;
    }
  }

  return { sentChunks, status: 'success', lastTimestamp: finalTimestamp };
}

/**
 * 取最早的段落/句末边界，且切出的内容要足够长；内容不足时返回空串表示「暂不发送」。
 * 只看最早边界会卡在短句上（例如开头的「好的。」），所以按边界逐个向后试。
 */
function cutAtBoundary(text: string): string {
  const marks = ['\n\n', '\n', '。', '！', '？', '；', '. ', '! ', '? '];
  const ends = new Set<number>();
  for (const mark of marks) {
    let index = text.indexOf(mark);
    while (index >= 0) {
      ends.add(index + mark.length);
      index = text.indexOf(mark, index + mark.length);
    }
  }

  const MIN_CHARS = 8;
  for (const end of [...ends].sort((a, b) => a - b)) {
    const slice = text.slice(0, end);
    if (slice.trim().length >= MIN_CHARS) return slice;
  }
  return '';
}

export async function dispatchReply(
  mode: BridgeConfig['replyMode'],
  sessionId: string,
  startCursor: number,
  config: BridgeConfig,
  sink: ReplySink
): Promise<ReplyResult> {
  return mode === 'stream'
    ? replyStream(sessionId, startCursor, config, sink)
    : replyComplete(sessionId, startCursor, config, sink);
}
