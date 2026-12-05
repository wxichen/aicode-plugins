/**
 * 端到端验证「项目记忆带上别名」与新 handler。
 * 造一个远端形态的 projects/<名>-<hash> 目录，验证自动绑定与列表字段。
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';

const hash8 = (s) => createHash('md5').update(s, 'utf8').digest('hex').slice(0, 8);

const sandbox = mkdtempSync(path.join(tmpdir(), 'alias-e2e-'));
const aicodeDir = path.join(sandbox, 'aicode');
const dataDir = path.join(aicodeDir, 'plugins', 'data', 'wxichen.memory');
mkdirSync(dataDir, { recursive: true });

const remotePath = '/home/u/workspace/default';
const dirName = `default-${hash8(remotePath)}`;
const memDir = path.join(aicodeDir, 'memory', 'projects', dirName);
mkdirSync(memDir, { recursive: true });
writeFileSync(path.join(memDir, 'note.md'), '---\nname: note\ndescription: d\n---\nbody');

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
const invoke = (handler, args) => new Promise((res, rej) => {
  const id = ++seq; pending.set(id, { resolve: res, reject: rej });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'ui.invoke', params: { handler, args } }) + '\n');
});

try {
  // 唯一候选 + 当前工作区 → 应自动绑定并通过哈希校验
  const ctx = await invoke('pages.memory.context', { workspace: remotePath });
  assert.equal(ctx.projectCandidates.length, 1);
  assert.equal(ctx.projectCandidates[0].dir, dirName);
  assert.equal(ctx.projectCandidates[0].verified, true, '自动绑定应通过哈希校验');
  assert.equal(ctx.projectCandidates[0].path, remotePath);

  // 列表应带上所属项目
  const list = await invoke('pages.memory.list', { scope: 'project', workspace: remotePath });
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].projectDir, dirName);
  assert.ok(list.items[0].projectAlias, '应带别名');

  // 改名
  const set = await invoke('pages.alias.set', { dir: dirName, alias: '主工作区', path: remotePath });
  assert.equal(set.verified, true);
  assert.equal(set.display, '主工作区');
  const list2 = await invoke('pages.memory.list', { scope: 'project', workspace: remotePath });
  assert.equal(list2.items[0].projectAlias, '主工作区');

  // 全局记忆不应带这些字段
  const gl = await invoke('pages.memory.list', { scope: 'global', workspace: remotePath });
  assert.equal(gl.items.every((i) => i.projectDir === undefined), true);

  // 错误路径 → 未确认
  const bad = await invoke('pages.alias.set', { dir: dirName, alias: 'x', path: '/wrong/path' });
  assert.equal(bad.verified, false);
  assert.equal(bad.display, 'x?', '未确认应带 ? 标记');

  // 不存在的目录被拒
  await assert.rejects(() => invoke('pages.alias.set', { dir: 'nope-12345678', alias: 'a' }), /记忆目录不存在/);

  // 清除
  const cleared = await invoke('pages.alias.clear', { dir: dirName });
  const remain = cleared.aliases.find((a) => a.dir === dirName);
  assert.equal(remain.verified, false, '清除后不应保留已确认的绑定');
  assert.equal(remain.path, '');

  console.log('别名端到端通过');
} finally {
  child.stdin.end();
  rmSync(sandbox, { recursive: true, force: true });
}
