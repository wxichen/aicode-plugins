/**
 * 把 Markdown 正文压成适合聊天窗口的纯文本。
 *
 * QQ 和微信都不渲染 Markdown，`**粗体**` 会原样显示成星号，表格会挤成一堆竖线。
 * 这里只做「读起来不刺眼」的最小处理，不试图保留格式。
 */

/** 代码围栏里的内容原样保留，不做任何替换。 */
export function toPlainText(input: string): string {
  if (!input) return '';

  const blocks: string[] = [];
  // 先把代码块抠出来，避免里面的下划线和星号被当成标记
  let text = input.replace(/```[\w-]*\n?([\s\S]*?)```/g, (_match, code: string) => {
    blocks.push(code.replace(/\s+$/, ''));
    return `\u0000CODE${blocks.length - 1}\u0000`;
  });

  text = text
    // 图片只留 alt，链接留「文字（地址）」
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1（$2）')
    // 行内代码去掉反引号
    .replace(/`([^`]+)`/g, '$1')
    // 粗体、斜体、删除线
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(\*|_)(.+?)\1/g, '$2')
    .replace(/~~(.+?)~~/g, '$1')
    // 标题井号、引用符号、分隔线
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s{0,3}([-*_])\s*(\1\s*){2,}$/gm, '');

  // 表格：先删掉分隔行（例如 |---|:--:|）。这种行只含 - : | 和空格，
  // 再按列拼每行。顺序不能反，否则数据行会被误删。
  text = text
    .split('\n')
    .filter((line) => !/^[\s|:-]*-[\s|:-]*$/.test(line))
    .join('\n')
    .replace(/^\s*\|(.*)\|\s*$/gm, (_match, row: string) =>
      row
        .split('|')
        .map((cell) => cell.trim())
        .filter(Boolean)
        .join('　')
    );

  // 列表符号统一成中点
  text = text.replace(/^\s*[-*+]\s+/gm, '· ');

  // 三个以上换行压成两个
  text = text.replace(/\n{3,}/g, '\n\n');

  // 放回代码块
  text = text.replace(/\u0000CODE(\d+)\u0000/g, (_match, index: string) => blocks[Number(index)] ?? '');

  return text.trim();
}

/** 单条消息的硬上限：QQ 单条文本约 1000 字，超了会直接 400。 */
const QQ_TEXT_LIMIT = 1000;

/**
 * 按长度切分，优先在空行、再在换行处断开。
 * limit 超过 QQ 的硬上限时会被压到 1000。
 */
export function splitForChat(text: string, limit: number, capAt1000 = false): string[] {
  const ceiling = capAt1000 ? QQ_TEXT_LIMIT : Number.MAX_SAFE_INTEGER;
  const requested = Math.round(limit) || 900;
  const max = Math.min(ceiling, Math.max(1, requested));
  if (!text) return [];
  if (text.length <= max) return [text];

  const parts: string[] = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n\n', max);
    if (cut < max * 0.5) cut = rest.lastIndexOf('\n', max);
    if (cut < max * 0.5) cut = max;
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) parts.push(rest);
  return parts.filter(Boolean);
}
