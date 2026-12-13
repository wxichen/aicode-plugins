/**
 * 验证 Git 凭据编解码与 MCP 请求头读写。
 * 编码规则必须与宿主 git-credential-aicode 一致，否则 git 取不到凭据。
 */

import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  decodeCredentialsFile,
  encodeCredentialsFile,
  parseCredentialLine,
  readCredentials,
  toView,
  upsertCredential,
  deleteCredential
} from '../src/handlers/git';
import { maskSecret } from '../src/handlers/secrets';
import { listServers, setHeader, clearHeaders } from '../src/handlers/mcp';

// ── 编解码往返 ──
const content = 'https://wxichen:ghp_exampletoken@github.com\n';
const encoded = encodeCredentialsFile(content);
assert.equal(decodeCredentialsFile(encoded), content, '编码后必须能无损解回');
// 与宿主真实文件同一构造：base64 后整体反转
assert.equal(encoded, Buffer.from(content, 'utf8').toString('base64').split('').reverse().join(''));

// 解析：口令里含 @ 或 : 也要能正确切分
const entry = parseCredentialLine('https://user:p@ss:word@github.com')!;
assert.equal(entry.username, 'user');
assert.equal(entry.password, 'p@ss:word');
assert.equal(entry.host, 'github.com');

// URL 编码参与：含特殊字符的 token
assert.equal(parseCredentialLine('https://u:a%2Fb%40c@github.com')!.password, 'a/b@c');

// 掩码只露末 4 位
assert.ok(maskSecret('ghp_1234567890abcdef').endsWith('cdef'));
assert.ok(!maskSecret('ghp_1234567890abcdef').includes('1234'));
// 固定 24 星：短值与长值掩码长度一致，不向外透露真实长度
assert.equal(maskSecret('ab'), '*'.repeat(24));
assert.equal(maskSecret('a'.repeat(80)).length, 28);
assert.equal(maskSecret(''), '');

// ── 文件读写 ──
const root = mkdtempSync(path.join(tmpdir(), 'tok-'));
try {
  // 新增
  let views = upsertCredential(root, { host: 'github.com', username: 'wxichen', password: 'ghp_one' });
  assert.equal(views.length, 1);
  assert.equal(views[0].host, 'github.com');
  assert.equal(views[0].masked.endsWith('one'), true);
  assert.equal(views[0].id, 'https://wxichen@github.com', '每条凭据都要有稳定 id');
  assert.equal(views[0].tokenType, 'ghp_', '识别 token 前缀');
  assert.equal(views[0].masked.length, 28, '掩码固定长度，不透出真实长度');

  const file = path.join(root, 'git-credentials');
  assert.ok(existsSync(file));
  assert.equal(readCredentials(root)[0].password, 'ghp_one');

  // 新增第二条
  views = upsertCredential(root, { host: 'gitlab.com', username: 'wx', password: 'glpat_two' });
  assert.equal(views.length, 2);

  // 同主机同用户名 → 替换口令，不新增
  views = upsertCredential(root, { host: 'github.com', username: 'wxichen', password: 'ghp_two' });
  assert.equal(views.length, 2);
  assert.equal(readCredentials(root).find((e) => e.host === 'github.com')!.password, 'ghp_two');

  // 不同用户名同主机 → 视为不同条目
  views = upsertCredential(root, { host: 'github.com', username: 'other', password: 'ghp_three' });
  assert.equal(views.length, 3);

  // 删除
  views = deleteCredential(root, 0);
  assert.equal(views.length, 2);

  // 空口令被拒
  assert.throws(() => upsertCredential(root, { host: 'x.com', username: 'u', password: '' }), /请填写访问令牌/);

  // 写回后必须是 host 行格式且以换行结尾
  const decoded = decodeCredentialsFile(readFileSync(file, 'utf8'));
  assert.ok(decoded.endsWith('\n'));
  assert.ok(/^https:\/\/[^\n]*@github\.com$/m.test(decoded));

  // 备份文件存在（首次写入时原文件不存在，故第二类操作后才有）
  upsertCredential(root, { host: 'a.com', username: 'u', password: 'p' });
  assert.ok(existsSync(file + '.bak'), '写入前应已备份');
} finally {
  rmSync(root, { recursive: true, force: true });
}

// ── MCP 请求头 ──
const ws = mkdtempSync(path.join(tmpdir(), 'mcp-'));
try {
  const cfgDir = path.join(ws, '.aicode');
  mkdirSync(cfgDir, { recursive: true });
  writeFileSync(path.join(cfgDir, 'mcp.json'), JSON.stringify({
    mcpServers: {
      github: { url: 'https://api.example.com/mcp', headers: { Authorization: 'Bearer abc123456' }, enabled: true },
      local: { command: 'node', args: ['s.js'], env: { A: '1' } }
    }
  }, null, 2));

  // 必填字段：插件不认识 host 将来新增的字段，不能覆盖
  let servers = listServers(ws, ws, true);
  assert.equal(servers.length, 2);
  const gh = servers.find((s) => s.name === 'github')!;
  assert.equal(gh.transport, 'http');
  assert.equal(gh.headers[0].name, 'Authorization');
  assert.equal(gh.headers[0].value, 'Bearer abc123456');
  assert.ok(gh.headers[0].maskValue.startsWith('Bearer '));
  assert.ok(!gh.headers[0].maskValue.includes('abc1'));

  // 隐藏值时 value 为空
  servers = listServers(ws, ws, false);
  assert.equal(servers.find((s) => s.name === 'github')!.headers[0].value, '');

  // 改写一个头，其余字段必须保留
  setHeader(ws, ws, { scope: 'project', server: 'github', name: 'Authorization', value: 'Bearer new9999' });
  const after = JSON.parse(readFileSync(path.join(cfgDir, 'mcp.json'), 'utf8'));
  assert.equal(after.mcpServers.github.headers.Authorization, 'Bearer new9999');
  assert.equal(after.mcpServers.github.url, 'https://api.example.com/mcp');
  assert.equal(after.mcpServers.github.enabled, true);
  assert.deepEqual(after.mcpServers.local.env, { A: '1' }, '其它服务器不受影响');

  // 新增第二个头
  setHeader(ws, ws, { scope: 'project', server: 'github', name: 'X-Api-Key', value: 'k123' });
  assert.equal(JSON.parse(readFileSync(path.join(cfgDir, 'mcp.json'), 'utf8')).mcpServers.github.headers['X-Api-Key'], 'k123');

  // 值为空 → 删除该头
  setHeader(ws, ws, { scope: 'project', server: 'github', name: 'X-Api-Key', value: '' });
  assert.equal(JSON.parse(readFileSync(path.join(cfgDir, 'mcp.json'), 'utf8')).mcpServers.github.headers['X-Api-Key'], undefined);

  // 非法头名被拒
  assert.throws(() => setHeader(ws, ws, { scope: 'project', server: 'github', name: 'bad header', value: 'x' }), /不合法/);

  // 不存在的服务器
  assert.throws(() => setHeader(ws, ws, { scope: 'project', server: 'nope', name: 'A', value: 'b' }), /未找到/);

  // 清空所有头
  clearHeaders(ws, ws, { scope: 'project', server: 'github' });
  assert.deepEqual(JSON.parse(readFileSync(path.join(cfgDir, 'mcp.json'), 'utf8')).mcpServers.github.headers, {});
} finally {
  rmSync(ws, { recursive: true, force: true });
}

console.log('token-manager 测试通过');
