/** 端到端：AI 工具能读写凭据，且默认不吐明文。 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

const sb = mkdtempSync(path.join(tmpdir(), 'tools-e2e-'));
const aicodeDir = path.join(sb, 'aicode');
const dataDir = path.join(aicodeDir, 'plugins', 'data', 'wxichen.tokens');
mkdirSync(dataDir, { recursive: true });

const child = spawn(process.execPath, [path.resolve('dist/main.js')], {
  env: { ...process.env, AICODE_DATA_DIR: dataDir },
  stdio: ['pipe', 'pipe', 'inherit']
});
const rl = createInterface({ input: child.stdout });
let seq = 0; const pend = new Map();
// 插件会先向宿主发 host.secrets.* 请求，本地无宿主，这里用内存表充当应答器
const secretStore = new Map();
rl.on('line', (l) => {
  if (!l.trim()) return;
  const m = JSON.parse(l);
  if (m.method && m.id !== undefined && String(m.id).startsWith('host-')) {
    let result;
    if (m.method === 'host.secrets.list') result = { keys: [...secretStore.keys()] };
    else if (m.method === 'host.secrets.get') result = { value: secretStore.get(m.params.key) ?? '' };
    else if (m.method === 'host.secrets.set') { secretStore.set(m.params.key, m.params.value); result = { ok: true }; }
    else if (m.method === 'host.secrets.delete') { secretStore.delete(m.params.key); result = { ok: true }; }
    else result = { ok: true };
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\n');
    return;
  }
  const w = pend.get(m.id); if (!w) return; pend.delete(m.id);
  m.error ? w.reject(new Error(m.error.code + ': ' + m.error.message)) : w.resolve(m.result);
});
const call = (handler, args) => new Promise((res, rej) => {
  const id = ++seq; pend.set(id, { resolve: res, reject: rej });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tool.invoke', params: { handler, args } }) + '\n');
});

try {
  // 写入一条凭据
  let r = await call('tools.gitSave', { host: 'github.com', username: 'u', password: 'ghp_secret_value_123' });
  assert.equal(r.saved.host, 'github.com');
  assert.ok(!JSON.stringify(r).includes('ghp_secret_value_123'), '写入后回显不得含明文');

  // 列表默认掩码
  r = await call('tools.list', {});
  assert.equal(r.git.length, 1);
  assert.equal(r.git[0].host, 'github.com');
  assert.ok(!JSON.stringify(r).includes('ghp_secret_value_123'), '默认列表不得含明文');
  assert.equal(r.git[0].masked, '************************_123', '掩码固定 24 星 + 末 4 位');
  assert.equal(r.git[0].id, 'https://u@github.com', '应给出稳定 id');
  assert.equal(r.git[0].tokenType, 'ghp_', '应识别 token 类型前缀');

  // 显式 reveal 才给明文
  r = await call('tools.list', { reveal: true });
  assert.equal(r.git[0].value, 'ghp_secret_value_123', 'reveal=true 时才返回明文');

  // 同主机同用户名 → 替换，不重复
  await call('tools.gitSave', { host: 'github.com', username: 'u', password: 'ghp_new_456' });
  r = await call('tools.list', {});
  assert.equal(r.git.length, 1, '不应重复新增');

  // 删除
  r = await call('tools.gitRemove', { index: 0 });
  assert.equal(r.git.length, 0);

  // MCP 头读写
  const ws = path.join(sb, 'ws');
  mkdirSync(path.join(ws, '.aicode'), { recursive: true });
  writeFileSync(path.join(ws, '.aicode', 'mcp.json'), JSON.stringify({
    mcpServers: { gh: { url: 'https://x/mcp', headers: {}, enabled: false } }
  }, null, 2));
  await call('tools.mcpSave', { workspace: ws, scope: 'project', server: 'gh', name: 'Authorization', value: 'Bearer tok123' });
  r = await call('tools.list', { workspace: ws });
  const gh = r.mcp.find((s) => s.name === 'gh');
  assert.equal(gh.headers[0].name, 'Authorization');
  assert.ok(!JSON.stringify(r).includes('tok123'), 'MCP 默认也不得吐明文');
  const cfg = JSON.parse(readFileSync(path.join(ws, '.aicode', 'mcp.json'), 'utf8'));
  assert.equal(cfg.mcpServers.gh.headers.Authorization, 'Bearer tok123');
  assert.equal(cfg.mcpServers.gh.enabled, false, '其它字段须保留');

  console.log('AI 工具端到端通过');
} finally {
  child.stdin.end();
  rmSync(sb, { recursive: true, force: true });
}
