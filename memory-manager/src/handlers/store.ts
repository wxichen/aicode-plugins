/**
 * 记忆文件的读写与格式对齐。
 *
 * 格式必须与宿主 `MemoryParser` 逐字一致，否则 AI 读到的名字/描述会与页面显示不符：
 * - 正文以 `---\n` 开头时，取到下一个 `\n---` 之前作为 frontmatter；
 * - `name` 缺失时回退为去掉扩展名的文件名；
 * - 正文取 frontmatter 之后、去掉首尾空白的内容。
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface Memory {
  scope: 'global' | 'project';
  /** 磁盘文件名（含 .md），页面用它定位条目。 */
  fileName: string;
  /** frontmatter 里的 name，缺失时回退为文件名。 */
  name: string;
  description: string;
  content: string;
}

const MAX_DESCRIPTION_CHARS = 500;

/** 与宿主 MemorySource.sanitizeName 一致：非字母数字且非 `-`/`_` 的字符替换为 `-`，去掉首尾 `-`。 */
export function sanitizeName(raw: string): string {
  const cleaned = Array.from(raw)
    .map((ch) => (/[\p{L}\p{N}_-]/u.test(ch) ? ch : '-'))
    .join('')
    .replace(/^-+|-+$/g, '');
  return cleaned.length > 0 ? cleaned : 'memory';
}

export function memoryFileName(name: string): string {
  return `${sanitizeName(name)}.md`;
}

/** 与宿主 MemoryParser.format 一致；两个字段一律加引号并转义，避免冒号/引号破坏 frontmatter。 */
export function formatMemory(name: string, description: string, content: string): string {
  const scalar = (value: string): string =>
    `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  return `---\nname: ${scalar(name)}\ndescription: ${scalar(description)}\n---\n${content}`;
}

function unquote(value: string): string {
  const text = value.trim();
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    return text.slice(1, -1).replace(/\\\\/g, '\\').replace(/\\"/g, '"');
  }
  if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) {
    return text.slice(1, -1).replace(/''/g, "'");
  }
  return text;
}

export function parseMemory(text: string, fileName: string, scope: 'global' | 'project'): Memory {
  let name = fileName.replace(/\.md$/i, '');
  let description = '';
  let body = text;

  const normalized = text.replace(/\r\n/g, '\n');
  if (normalized.startsWith('---\n')) {
    const end = normalized.indexOf('\n---', 3);
    if (end >= 0) {
      const front = normalized.slice(4, end);
      const nameMatch = /^name:[ \t]*(.*)$/m.exec(front);
      const descMatch = /^description:[ \t]*(.*)$/m.exec(front);
      if (nameMatch && unquote(nameMatch[1])) name = unquote(nameMatch[1]);
      if (descMatch) description = unquote(descMatch[1]).slice(0, MAX_DESCRIPTION_CHARS);
      body = normalized.slice(end + 4).replace(/^\n/, '');
    }
  }

  return {
    scope,
    fileName,
    name,
    description,
    content: body.trim()
  };
}

export function listMemories(root: string, scope: 'global' | 'project'): Memory[] {
  if (!existsSync(root)) return [];
  let names: string[];
  try {
    names = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.md'))
      .map((entry) => entry.name);
  } catch {
    return [];
  }

  return names
    .map((fileName) => {
      try {
        return parseMemory(readFileSync(path.join(root, fileName), 'utf8'), fileName, scope);
      } catch {
        return null;
      }
    })
    .filter((item): item is Memory => item !== null)
    .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

/** 只接受目录内已存在的 .md 文件名，杜绝页面传来的路径穿越。 */
export function safeFileName(fileName: string): string {
  const base = path.basename(fileName);
  if (base !== fileName || !/\.md$/i.test(base) || base.length > 200) {
    throw new Error(`非法记忆文件名：${fileName}`);
  }
  return base;
}

export function readMemoryFile(root: string, fileName: string): string | null {
  const target = path.join(root, safeFileName(fileName));
  if (!existsSync(target)) return null;
  return readFileSync(target, 'utf8');
}

export function writeMemoryFile(root: string, fileName: string, text: string): void {
  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, safeFileName(fileName)), text, { encoding: 'utf8', mode: 0o600 });
}

export function deleteMemoryFile(root: string, fileName: string): boolean {
  const target = path.join(root, safeFileName(fileName));
  if (!existsSync(target)) return false;
  rmSync(target);
  return true;
}
