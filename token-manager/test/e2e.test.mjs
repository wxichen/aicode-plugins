/**
 * 以真实进程驱动 dist/main.js，验证页面会调用的 handler 全链路。
 * 作用域限制在临时目录内的凭据副本上，不触碰真实配置。
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

const sandbox = mkdtempSync(path.join(tmpdir(), 'toke2e-'));
const aicodeDir = path.join(sandbox, 'aicode');
const dataDir = path.join(aicodeDir, 'plugins', 'data', 'wxichen.tokens');
mkdirSync(dataDir, { recursive: true });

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
  // Git 凭据：空 → 新增 → 列表 → 揭示 → 删除
  let r = await invoke('pages.git.list', {});
  assert.deepEqual(r.entries, []);

  r = await invoke('pages.git.save', { host: 'github.com', username: 'wxichen', password: 'ghp_e2e' });
  assert.equal(r.entries.length, 1);
  assert.equal(r.entries[0].host, 'github.com');

  const file = path.join(aicodeDir, 'git-credentials');
  assert.ok(existsSync(file));

  r = await invoke('pages.git.reveal', { index: 0 });
  assert.equal(r.password, 'ghp_e2e');

  r = await invoke('pages.git.list', {});
  assert.ok(!JSON.stringify(r.entries).includes('ghp_e2e'), '列表不得包含明文口令');

  r = await invoke('pages.git.delete', { index: 0 });
  assert.deepEqual(r.entries, []);

  // MCP：写请求头，保留其它字段
  const ws = path.join(sandbox, 'workspace');
  mkdirSync(path.join(ws, '.aicode'), { recursive: true });
  writeFileSync(path.join(ws, '.aicode', 'mcp.json'), JSON.stringify({
    mcpServers: { gh: { url: 'https://x/mcp', headers: { Authorization: 'Bearer old12345' }, enabled: false } }
  }, null, 2));

  r = await invoke('pages.mcp.list', { workspace: ws });
  assert.equal(r.servers.length, 1);
  assert.equal(r.servers[0].headers[0].value, '', '默认不返回明文');
  assert.ok(r.servers[0].headers[0].maskValue.startsWith('Bearer '));

  r = await invoke('pages.mcp.reveal', { workspace: ws, server: 'gh', scope: 'project' });
  assert.equal(r.headers[0].value, 'Bearer old12345');

  r = await invoke('pages.mcp.save', { workspace: ws, server: 'gh', scope: 'project', name: 'Authorization', value: 'Bearer new999' });
  const cfg = JSON.parse(readFileSync(path.join(ws, '.aicode', 'mcp.json'), 'utf8'));
  assert.equal(cfg.mcpServers.gh.headers.Authorization, 'Bearer new999');
  assert.equal(cfg.mcpServers.gh.enabled, false, '其它字段必须保留');

  // 非法输入
  await assert.rejects(() => invoke('pages.git.save', { host: 'a.com', username: 'u', password: '' }), /请填写访问令牌/);
  await assert.rejects(() => invoke('pages.secret.save', { key: 'bad key!', value: 'x' }), /键名只允许/);
  await assert.rejects(() => invoke('pages.mcp.save', { workspace: ws, server: 'gh', scope: 'project', name: 'bad header', value: 'x' }), /不合法/);

  console.log('token-manager 端到端通过');
} finally {
  child.stdin.end();
  rmSync(sandbox, { recursive: true, force: true });
}
