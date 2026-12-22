/**
 * 以真实进程方式驱动 dist/main.js，验证页面会调用的 handler 全链路。
 * 宿主侧的 IPC 是逐行 NDJSON，这里按同样的协议发请求。
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

const sandbox = mkdtempSync(path.join(tmpdir(), 'memory-e2e-'));
// 造一个假的 aicodeDir：<sandbox>/aicode/plugins/data/wxichen.memory
const aicodeDir = path.join(sandbox, 'aicode');
const dataDir = path.join(aicodeDir, 'plugins', 'data', 'wxichen.memory');
mkdirSync(dataDir, { recursive: true });
mkdirSync(path.join(aicodeDir, 'memory'), { recursive: true });

const child = spawn(process.execPath, [path.resolve('dist/main.js')], {
  env: { ...process.env, AICODE_DATA_DIR: dataDir },
  stdio: ['pipe', 'pipe', 'inherit']
});
const lines = createInterface({ input: child.stdout });

let seq = 0;
const pending = new Map();
lines.on('line', (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  const waiter = pending.get(message.id);
  if (!waiter) return;
  pending.delete(message.id);
  if (message.error) waiter.reject(new Error(`${message.error.code}: ${message.error.message}`));
  else waiter.resolve(message.result);
});

function invoke(handler, args) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'ui.invoke', params: { handler, args } }) + '\n');
  });
}

const workspace = path.join(sandbox, 'workspace');
mkdirSync(workspace, { recursive: true });

try {
  const context = await invoke('pages.memory.context', { workspace });
  assert.equal(context.aicodeRoot, aicodeDir);
  assert.equal(context.globalRoot, path.join(aicodeDir, 'memory'));
  assert.equal(context.projectRoot, path.join(workspace, '.aicode', 'memory'));
  assert.equal(context.currentProjectDir, '', '本地模式的目录不在 projects/ 下，不能把它当项目目录名回传');

  // 空列表
  let global = await invoke('pages.memory.list', { scope: 'global', workspace });
  assert.deepEqual(global.items, []);

  // 新建全局记忆
  await invoke('pages.memory.save', {
    scope: 'global', workspace,
    name: 'my pref', description: '一句话: 摘要', content: '正文一\n正文二', fileName: ''
  });
  const file = path.join(aicodeDir, 'memory', 'my-pref.md');
  assert.ok(existsSync(file), '应按 sanitizeName 生成 my-pref.md');

  global = await invoke('pages.memory.list', { scope: 'global', workspace });
  assert.equal(global.items.length, 1);
  assert.equal(global.items[0].name, 'my pref');
  assert.equal(global.items[0].description, '一句话: 摘要');
  assert.equal(global.items[0].content, '正文一\n正文二');

  // 读原文
  const raw = await invoke('pages.memory.read', { scope: 'global', workspace, fileName: 'my-pref.md' });
  assert.match(raw.raw, /^---\nname: "my pref"\n/);

  // 编辑：改名会连带改文件名，旧文件应消失
  await invoke('pages.memory.save', {
    scope: 'global', workspace,
    name: 'renamed', description: '改了', content: '新正文', fileName: 'my-pref.md'
  });
  assert.ok(!existsSync(file), '旧文件名应被清理');
  assert.ok(existsSync(path.join(aicodeDir, 'memory', 'renamed.md')));

  // 项目记忆（本地模式：工作区在本机存在）
  await invoke('pages.memory.save', {
    scope: 'project', workspace,
    name: 'proj-note', description: 'pi', content: 'pc', fileName: ''
  });
  assert.ok(existsSync(path.join(workspace, '.aicode', 'memory', 'proj-note.md')));
  const project = await invoke('pages.memory.list', { scope: 'project', workspace });
  assert.equal(project.items.length, 1);
  // 页面会先拿 context 的 currentProjectDir 再回传 projectDir，本地模式必须仍然列得到
  const projectAfterCtx = await invoke('pages.memory.list', {
    scope: 'project', workspace, projectDir: context.currentProjectDir
  });
  assert.equal(projectAfterCtx.items.length, 1);

  // 路径穿越必须被拒
  await assert.rejects(
    () => invoke('pages.memory.remove', { scope: 'global', workspace, fileName: '../../etc/passwd' }),
    /非法记忆文件名/
  );

  // 删除
  await invoke('pages.memory.remove', { scope: 'global', workspace, fileName: 'renamed.md' });
  global = await invoke('pages.memory.list', { scope: 'global', workspace });
  assert.deepEqual(global.items, []);

  // 远端模式：工作区不在本机 → 命中 projects/<名>-<hash>
  const remote = path.join(aicodeDir, 'memory', 'projects', 'ywdb-1a2b3c4d');
  mkdirSync(remote, { recursive: true });
  writeFileSync(path.join(remote, 'r.md'), '---\nname: r\ndescription: d\n---\nbody');
  const remoteWorkspace = '/home/u/workspace/ywdb';
  const remoteList = await invoke('pages.memory.list', { scope: 'project', workspace: remoteWorkspace });
  assert.equal(remoteList.items.length, 1);
  assert.equal(remoteList.root, remote);

  // 同名项目两个副本 → 不猜，要求选择
  mkdirSync(path.join(aicodeDir, 'memory', 'projects', 'ywdb-99999999'), { recursive: true });
  const ambiguous = await invoke('pages.memory.list', { scope: 'project', workspace: remoteWorkspace });
  assert.equal(ambiguous.items.length, 0);
  assert.match(ambiguous.note, /请选择/);
  const chosen = await invoke('pages.memory.list', {
    scope: 'project', workspace: remoteWorkspace, projectDir: 'ywdb-1a2b3c4d'
  });
  assert.equal(chosen.items.length, 1);

  // 远程模式唯一候选：context 应给出 projects/ 下的目录名，页面回传后仍能列出
  rmSync(path.join(aicodeDir, 'memory', 'projects', 'ywdb-99999999'), { recursive: true, force: true });
  const remoteCtx = await invoke('pages.memory.context', { workspace: remoteWorkspace });
  assert.equal(remoteCtx.currentProjectDir, 'ywdb-1a2b3c4d');
  const remoteAfterCtx = await invoke('pages.memory.list', {
    scope: 'project', workspace: remoteWorkspace, projectDir: remoteCtx.currentProjectDir
  });
  assert.equal(remoteAfterCtx.items.length, 1);

  console.log('端到端测试通过');
} finally {
  child.stdin.end();
  rmSync(sandbox, { recursive: true, force: true });
}
