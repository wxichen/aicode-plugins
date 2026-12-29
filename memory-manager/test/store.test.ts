/**
 * 校验记忆文件的读写与宿主 MemoryParser / MemorySource 的规则一致。
 * 逐条对应 Kotlin 实现，改这里前先核对宿主源码。
 */

import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { formatMemory, memoryNames, parseMemory, readMemoryFile, writeMemoryFile, memoryFileName, safeFileName, sanitizeName } from '../src/handlers/store';

function listMemories(root: string, scope: 'global' | 'project') {
  return memoryNames(root).map(file => parseMemory(readMemoryFile(root, file)!, file, scope));
}

function freshRoot(): string {
  return mkdtempSync(path.join(tmpdir(), 'memory-test-'));
}

// sanitizeName：非字母数字且非 -/_ 的字符换成 -，去掉首尾 -，全空回退 memory
assert.equal(sanitizeName('project-conventions'), 'project-conventions');
assert.equal(sanitizeName('my note!'), 'my-note');
assert.equal(sanitizeName('  '), 'memory');
assert.equal(sanitizeName('中文记忆'), '中文记忆');
assert.equal(sanitizeName('a/b:c'), 'a-b-c');
assert.equal(memoryFileName('my note'), 'my-note.md');

// formatMemory：字段一律加引号并转义，正文原样跟随
assert.equal(
  formatMemory('demo', 'a "quoted" desc', 'body'),
  '---\nname: "demo"\ndescription: "a \\"quoted\\" desc"\n---\nbody'
);

// 回读：frontmatter 的引号要还原，正文要 trim
const root = freshRoot();
try {
  writeFileSync(
    path.join(root, 'demo.md'),
    '---\nname: "demo name"\ndescription: "with: colon"\n---\n\n  body text  \n'
  );
  writeFileSync(
    path.join(root, 'plain.md'),
    '---\nname: plain\n---\nno description here'
  );
  writeFileSync(path.join(root, 'nofront.md'), 'just a body');
  writeFileSync(path.join(root, 'notes.txt'), 'ignored');

  const items = listMemories(root, 'global');
  assert.deepEqual(items.map((item) => item.fileName).sort(), ['demo.md', 'nofront.md', 'plain.md']);

  const demo = items.find((item) => item.fileName === 'demo.md')!;
  assert.equal(demo.name, 'demo name');
  assert.equal(demo.description, 'with: colon');
  assert.equal(demo.content, 'body text');
  assert.equal(demo.scope, 'global');

  // 无 description：宿主给空串，页面显示「（无描述）」
  const plain = items.find((item) => item.fileName === 'plain.md')!;
  assert.equal(plain.description, '');
  assert.equal(plain.content, 'no description here');

  // 没有 frontmatter：name 回退为文件名，正文是全文
  const nofront = items.find((item) => item.fileName === 'nofront.md')!;
  assert.equal(nofront.name, 'nofront');
  assert.equal(nofront.content, 'just a body');

  // 写出去的内容必须能被自己原样读回
  writeFileSync(path.join(root, 'roundtrip.md'), formatMemory('round trip', 'd: x', 'line1\nline2'));
  const round = listMemories(root, 'project').find((item) => item.fileName === 'roundtrip.md')!;
  assert.equal(round.name, 'round trip');
  assert.equal(round.description, 'd: x');
  assert.equal(round.content, 'line1\nline2');
  assert.equal(round.scope, 'project');

  // 路径穿越必须被拒
  assert.throws(() => safeFileName('../evil.md'));
  assert.throws(() => safeFileName('/abs/path.md'));
  assert.throws(() => safeFileName('no-extension'));
  assert.equal(safeFileName('ok.md'), 'ok.md');
  writeMemoryFile(root, 'ok.md', 'first', true);
  assert.throws(() => writeMemoryFile(root, 'ok.md', 'second', true), /EEXIST/);
  assert.equal(readMemoryFile(root, 'ok.md'), 'first');
  writeMemoryFile(root, 'ok.md', 'edited', false);
  assert.equal(readMemoryFile(root, 'ok.md'), 'edited');

  // CRLF 文件按 LF 解析，不应把 \r 留在正文里
  writeFileSync(path.join(root, 'crlf.md'), '---\r\nname: crlf\r\n---\r\nbody\r\n');
  const crlf = listMemories(root, 'global').find((item) => item.fileName === 'crlf.md')!;
  assert.equal(crlf.name, 'crlf');
  assert.equal(crlf.content, 'body');

  // 读回的内容不含 BOM 或多余换行
  assert.ok(!readFileSync(path.join(root, 'roundtrip.md'), 'utf8').startsWith('\n'));
} finally {
  rmSync(root, { recursive: true, force: true });
}

// 空目录与不存在的目录都返回空列表，不抛异常
assert.deepEqual(listMemories('/nonexistent/memory/dir', 'global'), []);
const emptyRoot = freshRoot();
try {
  assert.deepEqual(listMemories(emptyRoot, 'global'), []);
} finally {
  rmSync(emptyRoot, { recursive: true, force: true });
}

console.log('store 测试通过');
