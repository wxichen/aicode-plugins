#!/usr/bin/env node
/**
 * 端到端验证：起一个模拟宿主，把打包产物的 handler 跑一遍。
 *
 * 宿主协议是 NDJSON：进程从 stdin 收 `{id, method: 'tool.invoke', params: {handler, args}}`，
 * 通过 stdout 回 `host.*` 请求与最终结果。这里把阅读内容落到真实文件系统里的临时目录，
 * 用来验证「截图 → data:// 缩略图 → 作品列表带上缩略图」这条链路。
 */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtempSync, readFileSync, statSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const entry = process.argv[2];
const page = process.argv[3];
if (!entry || !page) {
  console.error('用法：node tools/e2e-host.mjs dist/main.js <作品 html>');
  process.exit(1);
}

const dataDir = mkdtempSync(path.join(tmpdir(), 'guizang-e2e-data-'));
const store = new Map();

const child = spawn(process.execPath, [entry], {
  stdio: ['pipe', 'pipe', 'inherit'],
  env: { ...process.env, NODE_PATH: process.env.NODE_PATH || '' }
});

const pending = new Map();
let seq = 0;

const host = {
  'host.fs.read': ({ path: p }) => {
    if (!store.has(p)) throw Object.assign(new Error('not a file'), { code: 'NOT_FOUND' });
    return { content: store.get(p), size: store.get(p).length };
  },
  'host.fs.write': ({ path: p, content }) => {
    store.set(p, content);
    return null;
  },
  'host.fs.stat': ({ path: p }) => {
    if (store.has(p)) return { exists: true, isDir: false, size: String(store.get(p)).length };
    try {
      const info = statSync(p);
      return { exists: true, isDir: info.isDirectory(), size: info.size };
    } catch {
      return { exists: false, isDir: false, size: 0 };
    }
  },
  'host.fs.list': ({ path: p }) => {
    const entries = readdirSync(p, { withFileTypes: true }).map((e) => ({
      name: e.name,
      isDir: e.isDirectory(),
      size: e.isDirectory() ? 0 : statSync(path.join(p, e.name)).size
    }));
    return { entries };
  },
  'host.fs.readBinary': ({ path: p }) => {
    if (store.has(p)) return { base64: Buffer.from(store.get(p)).toString('base64'), size: store.get(p).length };
    const bytes = readFileSync(p);
    return { base64: bytes.toString('base64'), size: bytes.length };
  },
  'host.fs.writeBinary': ({ path: p, base64 }) => {
    const bytes = Buffer.from(base64, 'base64');
    store.set(p, bytes);
    // 同时落盘，方便人工看一眼生成图
    const out = path.join(dataDir, path.basename(p));
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(out, bytes);
    return null;
  }
};

function respond(id, result) {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
}

createInterface({ input: child.stdout }).on('line', (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  if (message.method && message.id !== undefined) {
    try {
      const handler = host[message.method];
      if (!handler) throw Object.assign(new Error(message.method), { code: 'METHOD_UNKNOWN' });
      respond(message.id, handler(message.params || {}));
    } catch (error) {
      child.stdin.write(
        JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: error.code || 'HOST_ERROR', message: String(error.message) } }) + '\n'
      );
    }
    return;
  }
  const waiter = pending.get(message.id);
  if (waiter) {
    pending.delete(message.id);
    message.error ? waiter.reject(Object.assign(new Error(message.error.message), { code: message.error.code })) : waiter.resolve(message.result);
  }
});

function invoke(handler, args) {
  const id = `req-${++seq}`;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tool.invoke', params: { handler, args } }) + '\n');
  });
}

try {
  const added = await invoke('tools.library', { action: 'add', path: page, skill: 'ppt', title: 'E2E 作品' });
  console.log('add:', added.summary);

  const before = await invoke('tools.library', { action: 'list' });
  console.log('list(未生成):', { count: before.count, thumb: before.works[0].thumb });

  const thumb = await invoke('tools.library', { action: 'thumb', id: added.id });
  console.log('thumb:', thumb.summary);

  const after = await invoke('tools.library', { action: 'list' });
  const work = after.works[0];
  const size = work.thumb ? Buffer.from(work.thumb.split(',')[1], 'base64').length : 0;
  console.log('list(已生成):', { count: after.count, missing: work.missing, thumbBytes: size, head: String(work.thumb).slice(0, 22) });
  console.log('落盘目录:', dataDir);

  const ok = work.thumb?.startsWith('data:image/png;base64,') && size > 1000 && !work.missing;
  console.log(ok ? 'E2E OK' : 'E2E FAILED');
  process.exitCode = ok ? 0 : 1;
} catch (error) {
  console.error('E2E 失败：', error.message);
  process.exitCode = 1;
} finally {
  child.stdin.end();
  child.kill();
}
