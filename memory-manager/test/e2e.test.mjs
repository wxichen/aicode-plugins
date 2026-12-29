/**
 * 以真实进程方式驱动 dist/main.js，验证页面会调用的 handler 全链路。
 * 宿主侧的 IPC 是逐行 NDJSON，这里按同样的协议发请求，并模拟宿主处理插件发出的 `host.fs.*`。
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, statSync, readdirSync, unlinkSync, copyFileSync, constants } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

const sandbox = mkdtempSync(path.join(tmpdir(), 'memory-e2e-'));
// 造一个假的 aicodeDir：<sandbox>/aicode/plugins/data/wxichen.memory
const aicodeDir = path.join(sandbox, 'aicode');
const dataDir = path.join(aicodeDir, 'plugins', 'data', 'wxichen.memory');
mkdirSync(dataDir, { recursive: true });
mkdirSync(path.join(aicodeDir, 'memory'), { recursive: true });

// 本地模式：容器里看到的是 /root/workspace，宿主真实目录是 workspaceDir。
const HOME = '/root';
const CONTAINER_WORKSPACE = `${HOME}/workspace`;
const workspaceDir = path.join(sandbox, 'host-projects', 'demo');
mkdirSync(workspaceDir, { recursive: true });

function toHostPath(containerPath) {
  const p = containerPath.trim();
  if (p === CONTAINER_WORKSPACE) return workspaceDir;
  if (p.startsWith(`${CONTAINER_WORKSPACE}/`)) {
    return path.join(workspaceDir, p.slice(CONTAINER_WORKSPACE.length + 1));
  }
  throw Object.assign(new Error(`mock host 不认识的路径: ${p}`), { code: 'NOT_FOUND' });
}

/** 模拟宿主 PluginHostPaths 的 host.fs.* 行为。 */
let fault = '';
function serveHost(method, params) {
  if (method === 'host.fs.copy') {
    assert.equal(params.overwrite, false);
    copyFileSync(toHostPath(params.from), toHostPath(params.to), constants.COPYFILE_EXCL);
    return { ok: true };
  }
  if (fault === method && params.path.endsWith('.md')) throw new Error('模拟宿主故障');
  const path_ = String(params.path ?? '');
  const target = toHostPath(path_);
  if (method === 'host.fs.read') {
    if (!existsSync(target) || statSync(target).isDirectory()) {
      throw Object.assign(new Error(`not a file: ${path_}`), { code: 'NOT_FOUND' });
    }
    const content = readFileSync(target, 'utf8');
    return { content, size: Buffer.byteLength(content) };
  }
  if (method === 'host.fs.write') {
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, String(params.content ?? ''), 'utf8');
    return { ok: true };
  }
  if (method === 'host.fs.mkdir') {
    mkdirSync(target, { recursive: true });
    return { ok: true };
  }
  if (method === 'host.fs.list') {
    if (!existsSync(target) || !statSync(target).isDirectory()) {
      throw Object.assign(new Error(`not a directory: ${path_}`), { code: 'NOT_FOUND' });
    }
    return {
      entries: readdirSync(target).map((name) => {
        const stat = statSync(path.join(target, name));
        return { name, isDir: stat.isDirectory(), size: stat.size };
      })
    };
  }
  if (method === 'host.fs.stat') {
    if (!existsSync(target)) return { exists: false, isDir: false, size: 0 };
    const stat = statSync(target);
    return { exists: true, isDir: stat.isDirectory(), size: stat.isFile() ? stat.size : 0 };
  }
  if (method === 'host.fs.delete') {
    if (!existsSync(target)) throw Object.assign(new Error(`not found: ${path_}`), { code: 'NOT_FOUND' });
    if (statSync(target).isDirectory()) throw new Error('mock 不支持目录删除');
    unlinkSync(target);
    return { ok: true };
  }
  throw Object.assign(new Error(`METHOD_UNKNOWN: ${method}`), { code: 'METHOD_UNKNOWN' });
}

const child = spawn(process.execPath, [path.resolve('dist/main.js')], {
  env: { ...process.env, AICODE_DATA_DIR: dataDir },
  stdio: ['pipe', 'pipe', 'inherit']
});
const lines = createInterface({ input: child.stdout });

let seq = 0;
const pending = new Map();
function reply(id, payload) {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, ...payload }) + '\n');
}
lines.on('line', (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  if (message.method) {
    // 插件进程发出的宿主调用
    if (!message.method.startsWith('host.')) return;
    try {
      reply(message.id, { result: serveHost(message.method, message.params ?? {}) });
    } catch (error) {
      reply(message.id, { error: { code: error.code || 'HOST_ERROR', message: error.message } });
    }
    return;
  }
  const waiter = pending.get(String(message.id));
  if (!waiter) return;
  pending.delete(String(message.id));
  if (message.error) waiter.reject(new Error(`${message.error.code}: ${message.error.message}`));
  else waiter.resolve(message.result);
});

function invoke(handler, args) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(String(id), { resolve, reject });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'ui.invoke', params: { handler, args } }) + '\n');
  });
}

const localArgs = { workspace: CONTAINER_WORKSPACE, home: HOME };

try {
  const context = await invoke('pages.memory.context', localArgs);
  assert.equal(context.aicodeRoot, aicodeDir);
  assert.equal(context.globalRoot, path.join(aicodeDir, 'memory'));
  assert.equal(context.projectRoot, `${CONTAINER_WORKSPACE}/.aicode/memory`);
  assert.equal(context.currentProjectDir, '', '本地模式的目录不在 projects/ 下，不能把它当项目目录名回传');

  // 空列表
  let global = await invoke('pages.memory.list', { scope: 'global', ...localArgs });
  assert.deepEqual(global.items, []);

  // 新建全局记忆（走本进程文件系统）
  await invoke('pages.memory.save', {
    scope: 'global', ...localArgs,
    name: 'my pref', description: '一句话: 摘要', content: '正文一\n正文二', fileName: ''
  });
  const file = path.join(aicodeDir, 'memory', 'my-pref.md');
  assert.ok(existsSync(file), '应按 sanitizeName 生成 my-pref.md');

  global = await invoke('pages.memory.list', { scope: 'global', ...localArgs });
  assert.equal(global.items.length, 1);
  assert.equal(global.items[0].name, 'my pref');
  assert.equal(global.items[0].description, '一句话: 摘要');
  assert.ok(!('content' in global.items[0]));

  // 读原文
  const raw = await invoke('pages.memory.read', { scope: 'global', ...localArgs, fileName: 'my-pref.md' });
  assert.equal(raw.content, '正文一\n正文二');
  const base = { scope: 'global', ...localArgs, root: raw.root, version: raw.version, fileName: raw.fileName };
  const original = readFileSync(file, 'utf8');
  const rev = () => invoke('pages.memory.revision', base).then(result => result.signature);
  const before = await rev();
  for (const name of ['my pref', 'my-pref']) {
    assert.equal((await invoke('pages.memory.save', { ...base, name, fileName: '' })).conflict, 'exists');
    assert.equal(readFileSync(file, 'utf8'), original);
  }
  for (const edited of [original.replace('一', '二'), original + '!']) {
    writeFileSync(file, edited);
    assert.notEqual(before, await rev());
    const changes = await invoke('pages.memory.save', { ...base, name: 'my pref', content: 'mine' });
    assert.equal(changes.conflict, 'changed');
    assert.equal(changes.disk, edited);
    assert.equal(readFileSync(file, 'utf8'), edited);
  }
  writeFileSync(file, original);
  await assert.rejects(invoke('pages.memory.save', { ...base, root: 'wrong', name: 'other' }), /目录已变化/);
  const occupied = path.join(raw.root, 'occupied.md');
  writeFileSync(occupied, 'old');
  assert.equal((await invoke('pages.memory.save', { ...base, name: 'occupied' })).conflict, 'exists');
  assert.equal(readFileSync(occupied, 'utf8'), 'old');
  unlinkSync(occupied);

  // 编辑：改名会连带改文件名，旧文件应消失
  await invoke('pages.memory.save', {
    scope: 'global', ...localArgs,
    version: raw.version, root: raw.root,
    name: 'renamed', description: '改了', content: '新正文', fileName: 'my-pref.md'
  });
  assert.ok(!existsSync(file), '旧文件名应被清理');
  assert.ok(existsSync(path.join(aicodeDir, 'memory', 'renamed.md')));

  // 本地模式项目记忆：首次打开时目录尚不存在，列表调用应负责初始化目录
  const projectMemoryDir = path.join(workspaceDir, '.aicode', 'memory');
  assert.equal(existsSync(projectMemoryDir), false);
  const emptyProject = await invoke('pages.memory.list', { scope: 'project', ...localArgs });
  assert.equal(existsSync(projectMemoryDir), true, '首次读取项目记忆应创建宿主目录');
  assert.deepEqual(emptyProject.items, []);
  await invoke('pages.memory.save', {
    scope: 'project', ...localArgs,
    name: 'proj-note', description: 'pi', content: 'pc', fileName: ''
  });
  assert.ok(
    existsSync(path.join(workspaceDir, '.aicode', 'memory', 'proj-note.md')),
    '本地项目记忆应写到宿主真实项目目录'
  );
  const project = await invoke('pages.memory.list', { scope: 'project', ...localArgs });
  assert.equal(project.items.length, 1);
  assert.equal(project.items[0].name, 'proj-note');
  // 页面会先拿 context 的 currentProjectDir 再回传 projectDir，本地模式必须仍然列得到
  const projectAfterCtx = await invoke('pages.memory.list', {
    scope: 'project', ...localArgs, projectDir: context.currentProjectDir
  });
  assert.equal(projectAfterCtx.items.length, 1);
  // 读与删除同样走 host.fs.*
  const projectRaw = await invoke('pages.memory.read', { scope: 'project', ...localArgs, fileName: 'proj-note.md' });
  assert.equal(projectRaw.name, 'proj-note');
  const projectArgs = { ...localArgs, ...projectRaw };
  const edits = await Promise.all(['a', 'b'].map(content => invoke('pages.memory.save', { ...projectArgs, content })));
  assert.equal(edits.filter(v => v.conflict === 'changed').length, 1);
  const latest = await invoke('pages.memory.read', projectArgs);
  const updated = { ...localArgs, ...latest };
  fault = 'host.fs.stat';
  await assert.rejects(invoke('pages.memory.remove', updated), /模拟宿主故障/);
  fault = 'host.fs.delete';
  const partial = await invoke('pages.memory.save', { ...updated, name: 'other' });
  assert.match(partial.warning, /新文件已保存/);
  assert.ok(existsSync(path.join(projectMemoryDir, 'other.md')));
  fault = '';
  const removedProject = await invoke('pages.memory.remove', updated);
  assert.equal((await invoke('pages.memory.remove', updated)).removed, false);
  assert.equal(removedProject.removed, true);
  assert.ok(!existsSync(path.join(workspaceDir, '.aicode', 'memory', 'proj-note.md')));

  // 路径穿越必须被拒
  await assert.rejects(
    () => invoke('pages.memory.remove', { scope: 'global', ...localArgs, fileName: '../../etc/passwd' }),
    /非法记忆文件名/
  );

  // 删除
  const renamed = await invoke('pages.memory.read', { ...base, fileName: 'renamed.md' });
  await invoke('pages.memory.remove', { ...localArgs, ...renamed });
  global = await invoke('pages.memory.list', { scope: 'global', ...localArgs });
  assert.deepEqual(global.items, []);

  // 远端模式：工作区不在本机 → 命中 projects/<名>-<hash>
  const remoteHome = '/root';
  const remoteWorkspace = '/home/u/.aicode/workspaces/ywdb';
  const remote = path.join(aicodeDir, 'memory', 'projects', 'ywdb-1a2b3c4d');
  mkdirSync(remote, { recursive: true });
  writeFileSync(path.join(remote, 'r.md'), '---\nname: r\ndescription: d\n---\nbody');
  const remoteList = await invoke('pages.memory.list', {
    scope: 'project', workspace: remoteWorkspace, home: remoteHome
  });
  assert.equal(remoteList.items.length, 1);
  assert.equal(remoteList.root, remote);

  // 同名项目两个副本 → 不猜，要求选择
  mkdirSync(path.join(aicodeDir, 'memory', 'projects', 'ywdb-99999999'), { recursive: true });
  const ambiguous = await invoke('pages.memory.list', {
    scope: 'project', workspace: remoteWorkspace, home: remoteHome
  });
  assert.equal(ambiguous.items.length, 0);
  assert.match(ambiguous.note, /请选择/);
  const chosen = await invoke('pages.memory.list', {
    scope: 'project', workspace: remoteWorkspace, home: remoteHome, projectDir: 'ywdb-1a2b3c4d'
  });
  assert.equal(chosen.items.length, 1);

  // 远程模式唯一候选：context 应给出 projects/ 下的目录名，页面回传后仍能列出
  rmSync(path.join(aicodeDir, 'memory', 'projects', 'ywdb-99999999'), { recursive: true, force: true });
  const remoteCtx = await invoke('pages.memory.context', { workspace: remoteWorkspace, home: remoteHome });
  assert.equal(remoteCtx.currentProjectDir, 'ywdb-1a2b3c4d');
  const remoteAfterCtx = await invoke('pages.memory.list', {
    scope: 'project', workspace: remoteWorkspace, home: remoteHome, projectDir: remoteCtx.currentProjectDir
  });
  assert.equal(remoteAfterCtx.items.length, 1);

  const big = 'x'.repeat(8192);
  for (let i = 0; i < 300; i++) writeFileSync(path.join(raw.root, `${i}.md`), big);
  const start = performance.now();
  const first = await invoke('pages.memory.list', { scope: 'global', ...localArgs });
  const bytes = Buffer.byteLength(JSON.stringify(first));
  assert.equal(first.total, 300);
  assert.equal(first.next, 24);
  assert.ok(bytes < 8192 && first.items.every(i => !('content' in i)));
  console.log(`300 × 8KiB 首批 ${first.items.length} 条，${bytes} 字节，${(performance.now() - start).toFixed(2)}ms`);
  console.log('端到端测试通过');
} finally {
  child.stdin.end();
  rmSync(sandbox, { recursive: true, force: true });
}
