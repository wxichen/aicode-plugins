/** 端到端：同目录多条记忆各自打标签，互不干扰；改名迁移、删除清理。 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';

const hash8 = (s) => createHash('md5').update(s, 'utf8').digest('hex').slice(0, 8);
const sandbox = mkdtempSync(path.join(tmpdir(), 'lbl-e2e-'));
const aicodeDir = path.join(sandbox, 'aicode');
const dataDir = path.join(aicodeDir, 'plugins', 'data', 'wxichen.memory');
mkdirSync(dataDir, { recursive: true });

const ws = '/home/u/workspace/default';
const dirName = `default-${hash8(ws)}`;
const memDir = path.join(aicodeDir, 'memory', 'projects', dirName);
mkdirSync(memDir, { recursive: true });
for (const n of ['aicode-new-build', 'qqbot', 'novel-renamer']) {
  writeFileSync(path.join(memDir, `${n}.md`), `---\nname: ${n}\ndescription: d\n---\nbody`);
}

const child = spawn(process.execPath, [path.resolve('dist/main.js')], {
  env: { ...process.env, AICODE_DATA_DIR: dataDir },
  stdio: ['pipe', 'pipe', 'inherit']
});
const lines = createInterface({ input: child.stdout });
let seq = 0; const pending = new Map();
lines.on('line', (l) => {
  if (!l.trim()) return;
  const m = JSON.parse(l); const w = pending.get(m.id);
  if (!w) return; pending.delete(m.id);
  m.error ? w.reject(new Error(m.error.code + ': ' + m.error.message)) : w.resolve(m.result);
});
const invoke = (h, a) => new Promise((res, rej) => {
  const id = ++seq; pending.set(id, { resolve: res, reject: rej });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'ui.invoke', params: { handler: h, args: a } }) + '\n');
});

try {
  // 初始：三条都没有标签
  let list = await invoke('pages.memory.list', { scope: 'project', workspace: ws });
  assert.equal(list.items.length, 3);
  assert.equal(list.items.every((i) => i.label === ''), true, '未打标签时 label 为空');

  // 分别打不同标签
  await invoke('pages.label.set', { scope: 'project', workspace: ws, fileName: 'aicode-new-build.md', label: 'aicode-new' });
  await invoke('pages.label.set', { scope: 'project', workspace: ws, fileName: 'qqbot.md', label: 'qqbot' });

  list = await invoke('pages.memory.list', { scope: 'project', workspace: ws });
  const byName = Object.fromEntries(list.items.map((i) => [i.name, i.label]));
  assert.equal(byName['aicode-new-build'], 'aicode-new');
  assert.equal(byName['qqbot'], 'qqbot');
  assert.equal(byName['novel-renamer'], '', '没打标签的仍为空');

  // 改名：标签应跟到新文件名
  await invoke('pages.memory.save', {
    scope: 'project', workspace: ws, name: 'aicode-new', description: 'd', content: 'b',
    fileName: 'aicode-new-build.md'
  });
  list = await invoke('pages.memory.list', { scope: 'project', workspace: ws });
  const renamed = list.items.find((i) => i.fileName === 'aicode-new.md');
  assert.ok(renamed, '应生成新文件名');
  assert.equal(renamed.label, 'aicode-new', '改名后标签不能丢');

  // 删除：标签一并清掉
  await invoke('pages.memory.remove', { scope: 'project', workspace: ws, fileName: 'qqbot.md' });
  const labels = JSON.parse(readFileSync(path.join(dataDir, 'labels.json'), 'utf8'));
  assert.equal(Object.keys(labels).some((k) => k.includes('qqbot')), false, '删除后标签应清理');

  console.log('标签端到端通过');
} finally {
  child.stdin.end();
  rmSync(sandbox, { recursive: true, force: true });
}
