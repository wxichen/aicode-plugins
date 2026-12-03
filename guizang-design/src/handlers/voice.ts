import { type PluginHandler, hostCall } from '@jieapi/plugin-sdk';
import { addNote, clearVoice, NO_PROFILE, readProfile, saveProfile, writeCorpus } from '../lib/voice';

interface ChatSession {
  id: string;
  title?: string;
  updatedAt?: number;
  messageCount?: number;
}

interface ChatMessage {
  id: string;
  role: string;
  content: string;
  timestamp: number;
  isError?: boolean;
}

const ACTIONS = ['show', 'note', 'save', 'collect', 'clear', 'sessions'];

function requireAction(args: Record<string, unknown>): string {
  const action = typeof args.action === 'string' ? args.action : '';
  if (!ACTIONS.includes(action)) {
    throw new Error(`action 只能是 ${ACTIONS.join(' / ')}`);
  }
  return action;
}

/** 页面多选后传进来的会话 id 列表。 */
function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

/** 从会话里挑用户亲手发的成段文字。 */
async function collectFromChat(sessionIds: string[]): Promise<{
  messages: { text: string; time: number; title: string }[];
  sessions: number;
  scanned: number;
}> {
  const listed = await hostCall<{ sessions: ChatSession[] }>('host.chat.listSessions', { limit: 200 });
  const all = listed.sessions || [];
  // 页面给了 id 就只读这些；没给（模型直接调用）才退回到全部会话
  const sessions = sessionIds.length ? all.filter((session) => sessionIds.includes(session.id)) : all;
  const messages: { text: string; time: number; title: string }[] = [];
  let scanned = 0;
  for (const session of sessions) {
    for (const message of await sessionMessages(session.id)) {
      scanned += 1;
      if (message.role !== 'user' || message.isError) continue;
      // 去掉开头的 /skill 命令与注入的上下文块：那不算用户自己的文字
      const text = String(message.content || '')
        .replace(/^\/[a-z0-9-]+\s*/i, '')
        .replace(/<[^>]+>[\s\S]*?<\/[^>]+>/g, '')
        .trim();
      if (!text) continue;
      messages.push({ text, time: message.timestamp || 0, title: session.title || '' });
    }
  }
  return { messages, sessions: sessions.length, scanned };
}

/** 单次最多 200 条，历史长的会话要按时间戳往前翻；封顶 10 页避免拖太久。 */
async function sessionMessages(sessionId: string): Promise<ChatMessage[]> {
  const all: ChatMessage[] = [];
  let before: number | undefined;
  for (let page = 0; page < 10; page += 1) {
    const result = await hostCall<{ messages: ChatMessage[]; hasMore: boolean }>('host.chat.listMessages', {
      sessionId,
      limit: 200,
      ...(before ? { before } : {})
    }).catch(() => null);
    if (!result) break;
    const batch = result.messages || [];
    if (!batch.length) break;
    all.push(...batch);
    if (!result.hasMore) break;
    const oldest = batch.reduce((min, item) => Math.min(min, item.timestamp || 0), Infinity);
    if (!Number.isFinite(oldest) || oldest <= 0 || oldest === before) break;
    before = oldest;
  }
  return all;
}

export const voiceHandler: PluginHandler = async (args) => {
  const action = requireAction(args);
  const text = typeof args.text === 'string' ? args.text : '';

  if (action === 'show') {
    return { text: (await readProfile()) ?? NO_PROFILE };
  }

  if (action === 'note' || action === 'save') {
    if (!text.trim()) throw new Error(`${action} 需要 text`);
    if (action === 'note') return { text: `已记下（${await addNote(text.trim())}）` };
    if (!/^# /.test(text.trimStart())) throw new Error('档案要以「# 语气档案」这样的一级标题开头');
    return { text: `已保存（${await saveProfile(text)}）。把档案内容给用户过目。` };
  }

  if (action === 'clear') {
    const removed = await clearVoice();
    return {
      text: removed.profile
        ? `已清空语气档案${removed.corpus ? '和收集的素材' : ''}。以后再学需要重新建档。`
        : '还没有语气档案，不需要清空。',
      ...removed
    };
  }

  if (action === 'sessions') {
    const listed = await hostCall<{ sessions: ChatSession[] }>('host.chat.listSessions', { limit: 200 });
    const sessions = (listed.sessions || []).map((session) => ({
      id: session.id,
      title: session.title || '',
      updatedAt: session.updatedAt || 0,
      messageCount: session.messageCount || 0
    }));
    return { sessions, count: sessions.length };
  }

  const { messages, sessions, scanned } = await collectFromChat(stringList(args.sessionIds));
  const result = await writeCorpus(messages, { sessions });
  return {
    text: result.messages
      ? `从 ${sessions} 个会话（${scanned} 条消息）里整理了 ${result.messages} 条素材（约 ${result.chars} 字），已写到数据目录的 voice-corpus.md，用 plugin__wxichen_guizang_design__package（action: read, kind: data, path: voice-corpus.md）读取建档。`
      : `${sessions} 个会话里还没有 30 字以上的用户消息。请用户给几篇自己写过的文章。`,
    ...result
  };
};
