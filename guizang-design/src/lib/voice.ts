import { deleteDataPath, readDataText, writeDataText } from './store';

export const voicePath = (): string => 'data://voice.md';
export const corpusPath = (): string => 'data://voice-corpus.md';

export const NO_PROFILE =
  '还没有语气档案。这不是错误：照常按 skill 的写法写，不用向用户报告或提问。' +
  '用户想让产出更像自己写的时候，可以在侧栏「设计工坊 → 语气档案」里点「从我的对话学习」，或者给几篇自己写过的文章。';

export async function readProfile(): Promise<string | null> {
  return readDataText('voice.md');
}

export async function saveProfile(text: string): Promise<string> {
  await writeDataText('voice.md', text.endsWith('\n') ? text : `${text}\n`);
  return voicePath();
}

/** 删掉档案与收集的素材；本来就不存在时不算失败。 */
export async function clearVoice(): Promise<{ profile: boolean; corpus: boolean }> {
  const removed = { profile: false, corpus: false };
  if ((await readProfile()) !== null) {
    await deleteDataPath(voicePath());
    removed.profile = true;
  }
  if ((await readDataText('voice-corpus.md')) !== null) {
    await deleteDataPath(corpusPath());
    removed.corpus = true;
  }
  return removed;
}

/** 追加到「对话中学到的」小节；没有档案时先建一个只有这一节的。 */
export async function addNote(text: string): Promise<string> {
  const day = new Date().toISOString().slice(0, 10);
  let body =
    (await readProfile()) ??
    `# 语气档案\n更新：${day} · 还没有样本，只有对话里学到的\n\n## 对话中学到的\n`;
  if (!/^## (对话中学到的|Learned in chat)/m.test(body)) {
    body = `${body.replace(/\s*$/, '')}\n\n## 对话中学到的\n`;
  }
  const next = body.replace(
    /(## (?:对话中学到的|Learned in chat)\n(?:(?!\n## )[\s\S])*?)(\n## |\s*$)/,
    (_match, section: string, tail: string) =>
      `${section.replace(/\s*$/, '')}\n- ${day}：${text}\n${tail.startsWith('\n## ') ? tail : ''}`
  );
  return saveProfile(next);
}

export interface CorpusResult {
  messages: number;
  found: number;
  chars: number;
  sessions: number;
  path: string;
}

/** 把用户自己发过的长消息整理成学习素材（长消息优先，去重，总量封顶）。 */
export async function writeCorpus(
  messages: { text: string; time: number; title: string }[],
  options: { minChars?: number; maxChars?: number; sessions?: number } = {}
): Promise<CorpusResult> {
  const minChars = options.minChars ?? 30;
  const maxChars = options.maxChars ?? 80000;
  const seen = new Set<string>();
  const all = messages
    .map((message) => ({ ...message, text: message.text.trim() }))
    .filter((message) => message.text.length >= minChars && !seen.has(message.text) && seen.add(message.text))
    .sort((a, b) => b.text.length - a.text.length);

  let total = 0;
  const picked: typeof all = [];
  for (const message of all) {
    if (total + message.text.length > maxChars && picked.length) continue;
    picked.push(message);
    total += message.text.length;
  }
  picked.sort((a, b) => a.time - b.time);

  const lines = [
    '# 用户在 AiCode 里发过的消息',
    '',
    `${picked.length} 条（共收集到 ${all.length} 条 ${minChars} 字以上的消息，长消息优先，总量约 ${total} 字）。这是语气档案的学习素材，只在本机。`,
    ''
  ];
  for (const message of picked) {
    const date = message.time ? new Date(message.time).toISOString().slice(0, 10) : '';
    lines.push(`## ${date}${message.title ? ` · ${message.title}` : ''}`, '', message.text, '');
  }
  await writeDataText('voice-corpus.md', lines.join('\n'));
  return {
    messages: picked.length,
    found: all.length,
    chars: total,
    sessions: options.sessions ?? 0,
    path: corpusPath()
  };
}
