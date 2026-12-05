/**
 * 验证密钥库工具的参数校验与请求构造。
 *
 * host.secrets.* 必须由宿主进程应答，本地无宿主，因此这里用一个
 * MySQL 式的最小应答器：收到 host.secrets.* 请求就回当前内存里的键值表，
 * 以此验证工具的读写链路与「默认不回显明文」的行为。
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

const store = new Map();
const sb = mkdtempSync(path.join(tmpdir(), 'sec-'));
const dataDir = path.join(sb, 'aicode', 'plugins', 'data', 'wxichen.tokens');
mkdirSync(dataDir, { recursive: true });

const child = spawn(process.execPath, [path.resolve('dist/main.js')], {
  env: { ...process.env, AICODE_DATA_DIR: dataDir },
  stdio: ['pipe', 'pipe', 'inherit']
});
const rl = createInterface({ input: child.stdout });
let seq = 0; const pend = new Map();

rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  // 插件发往宿主的 host.* 请求：这里充当宿主应答
  if (msg.method && msg.id !== undefined && String(msg.id).startsWith('host-')) {
    let result;
    if (msg.method === 'host.secrets.list') result = { keys: [...store.keys()] };
    else if (msg.method === 'host.secrets.get') result = { value: store.get(msg.params.key) ?? '' };
    else if (msg.method === 'host.secrets.set') { store.set(msg.params.key, msg.params.value); result = { ok: true }; }
    else if (msg.method === 'host.secrets.delete') { store.delete(msg.params.key); result = { ok: true }; }
    else result = { ok: true };
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\n');
    return;
  }
  const w = pend.get(msg.id); if (!w) return; pend.delete(msg.id);
  msg.error ? w.reject(new Error(msg.error.code + ': ' + msg.error.message)) : w.resolve(msg.result);
});

const call = (handler, args) => new Promise((res, rej) => {
  const id = ++seq; pend.set(id, { resolve: res, reject: rej });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tool.invoke', params: { handler, args } }) + '\n');
});

try {
  // 写入
  let r = await call('tools.secretSave', { key: 'github-token', value: 'ghp_secret_abcd' });
  assert.equal(r.saved, 'github-token');
  assert.ok(!JSON.stringify(r).includes('ghp_secret_abcd'), '写入后回显不得含明文');

  // 列表默认掩码
  r = await call('tools.list', {});
  assert.equal(r.secrets.length, 1);
  assert.equal(r.secrets[0].key, 'github-token');
  assert.ok(!JSON.stringify(r).includes('ghp_secret_abcd'), '默认列表不得含明文');
  assert.ok(r.secrets[0].value.includes('*'), '应为掩码');

  // reveal 才给明文
  r = await call('tools.list', { reveal: true });
  assert.equal(r.secrets[0].value, 'ghp_secret_abcd');

  // 同名覆盖
  await call('tools.secretSave', { key: 'github-token', value: 'ghp_new_9999' });
  r = await call('tools.list', { reveal: true });
  assert.equal(r.secrets.length, 1, '同名应覆盖而非新增');
  assert.equal(r.secrets[0].value, 'ghp_new_9999');

  // 多键排序
  await call('tools.secretSave', { key: 'aaa-key', value: 'v1' });
  r = await call('tools.list', {});
  assert.deepEqual(r.secrets.map((s) => s.key), ['aaa-key', 'github-token'], '应按键名排序');

  // 删除
  r = await call('tools.secretRemove', { key: 'aaa-key' });
  assert.equal(r.secrets.length, 1);

  // 非法键名被拒
  await assert.rejects(() => call('tools.secretSave', { key: 'bad key!', value: 'x' }), /键名只允许/);
  // 空值被拒
  await assert.rejects(() => call('tools.secretSave', { key: 'ok', value: '' }), /请填写密钥内容/);

  console.log('密钥库工具测试通过');
} finally {
  child.stdin.end();
  rmSync(sb, { recursive: true, force: true });
}
