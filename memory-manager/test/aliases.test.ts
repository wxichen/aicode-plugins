/**
 * 别名与哈希回算校验。
 * 校验的意义在于：别名可以随便起，但「这个目录到底对应哪个工作区」必须由哈希说了算。
 */

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  dirBaseName,
  dirHash,
  displayName,
  projectHash,
  readAliases,
  removeAlias,
  setAlias,
  verifyBinding
} from '../src/handlers/aliases';

// ── 目录名拆分 ──
assert.equal(dirBaseName('default-8c14e7ae'), 'default');
assert.equal(dirBaseName('my-proj-1a2b3c4d'), 'my-proj');
assert.equal(dirHash('default-8c14e7ae'), '8c14e7ae');
assert.equal(dirHash('no-hash-here'), '');

// ── 哈希回算：本地模式（identity = 路径） ──
const localPath = '/home/u/workspace/default';
const localDir = `default-${projectHash(localPath)}`;
assert.equal(localDir, `default-${projectHash(localPath)}`);
assert.ok(verifyBinding(localDir, { path: localPath, host: '' }), '本地路径应校验通过');
assert.ok(!verifyBinding(localDir, { path: '/home/u/workspace/other', host: '' }), '换路径应校验失败');
assert.ok(!verifyBinding(localDir, { path: localPath, host: '10.0.0.9:22' }), '多给了 host 应校验失败（identity 变了）');

// ── 哈希回算：远端模式（identity = host:port:路径） ──
const remotePath = '/home/u/workspace/ywdb';
const host = '10.0.0.2:22';
const remoteDir = `ywdb-${projectHash(`${host}:${remotePath}`)}`;
assert.ok(verifyBinding(remoteDir, { path: remotePath, host }), '远端规则应校验通过');
assert.ok(!verifyBinding(remoteDir, { path: remotePath, host: '' }), '缺 host 时应失败');
assert.ok(!verifyBinding(remoteDir, { path: remotePath, host: '10.0.0.3:22' }), '换 host 应失败');

// ── 项目名不同但 hash 相同也不能混 ──
assert.ok(!verifyBinding(`other-${projectHash(localPath)}`, { path: localPath, host: '' }), '项目名不符应失败');

// ── 别名读写 ──
const dir = mkdtempSync(path.join(tmpdir(), 'alias-'));
try {
  // 空文件 → 空映射
  assert.deepEqual(readAliases(dir), {});

  // 设置一个通过校验的别名
  const r1 = setAlias(dir, localDir, { alias: '主工作区', path: localPath });
  assert.equal(r1.verified, true);
  assert.equal(r1.record.alias, '主工作区');
  assert.ok(r1.record.updatedAt > 0);

  // 落盘且可读回
  assert.ok(existsSync(path.join(dir, 'aliases.json')));
  const map = readAliases(dir);
  assert.equal(map[localDir].alias, '主工作区');
  assert.equal(map[localDir].verified, true);

  // 只改别名，沿用旧路径 → 仍然 verified
  const r2 = setAlias(dir, localDir, { alias: '新名字' });
  assert.equal(r2.verified, true);
  assert.equal(readAliases(dir)[localDir].alias, '新名字');

  // 路径不对 → verified 变 false，但别名仍保存
  const r3 = setAlias(dir, localDir, { alias: '错的', path: '/not/the/path' });
  assert.equal(r3.verified, false);
  assert.equal(readAliases(dir)[localDir].alias, '错的');

  // 别名超长截断到 40
  const longName = 'x'.repeat(80);
  setAlias(dir, localDir, { alias: longName, path: localPath });
  assert.equal(readAliases(dir)[localDir].alias.length, 40);

  // 展示名：未验证带 ? 标记
  assert.equal(displayName(localDir, { alias: 'a', path: localPath, host: '', verified: true, updatedAt: 1 }), 'a');
  assert.equal(displayName(localDir, { alias: 'a', path: '', host: '', verified: false, updatedAt: 1 }), 'a?');
  assert.equal(displayName('bare-12345678', undefined), 'bare');

  // 删除
  removeAlias(dir, localDir);
  assert.deepEqual(readAliases(dir), {});

  // 损坏文件不应抛异常
  writeFileSync(path.join(dir, 'aliases.json'), '{not json');
  assert.deepEqual(readAliases(dir), {});

  // 数组也不是合法结构
  writeFileSync(path.join(dir, 'aliases.json'), '[]');
  assert.deepEqual(readAliases(dir), {});
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log('aliases 测试通过');
