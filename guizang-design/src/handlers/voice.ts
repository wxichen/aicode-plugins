import { type PluginHandler, hostCall } from '@jieapi/plugin-sdk';
import { addNote, NO_PROFILE, readProfile, saveProfile, writeCorpus } from '../lib/voice';

interface ChatSession {
  id: string;
  title?: string;
}

interface ChatMessage {
  id: string;
  role: string;
  content: string;
  timestamp: number;
  isError?: boolean;
}

function requireAction(args: Record<string, unknown>): string {
  const action = typeof args.action === 'string' ? args.action : '';
  if (!['show', 'note', 'save', 'collect'].includes(action)) {
    throw new Error('action 只能是 show / note / save / collect');
  }
  return action;
}

/** 从当前工作区的会话里挑用户亲手发的成段文字。 */
async function collectFromChat(): Promise<{
  messages: { text: string; time: number; title: string }[];
  sessions: number;
  scanned: number;
}> {
  const listed = await hostCall<{ sessions: ChatSession[] }>('host.chat.listSessions', { limit: 50 });
  const sessions = listed.sessions || [];
  const messages: { text: string; time: number; title: string }[] = [];
  let scanned = 0;
  for (const session of sessions) {
    const page = await hostCall<{ messages: ChatMessage[]; hasMore: boolean }>('host.chat.listMessages', {
      sessionId: session.id,
      limit: 200
    }).catch(() => ({ messages: [] as ChatMessage[], hasMore: false }));
    for (const message of page.messages || []) {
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

  const { messages, sessions, scanned } = await collectFromChat();
  const result = await writeCorpus(messages, { sessions });
  return {
    text: result.messages
      ? `从 ${sessions} 个会话（${scanned} 条消息）里整理了 ${result.messages} 条素材（约 ${result.chars} 字），已写到数据目录的 voice-corpus.md，用 plugin__wxichen_guizang_design__package（action: read, kind: data, path: voice-corpus.md）读取建档。`
      : `${sessions} 个会话里还没有 30 字以上的用户消息。请用户给几篇自己写过的文章。`,
    ...result
  };
};
