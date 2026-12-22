// 引擎层测试：transport 抽象下的本地模式与远端桥模式（同一套断言）。
// 运行：node test/engine.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createEngine, createLocalTransport } from '../src/engine/engine.js';
import { build } from 'esbuild';

const ROOT = path.resolve(import.meta.dirname, '..');
let passed = 0;
function ok(label) {
  passed += 1;
  console.log('  ok  ' + label);
}
function tmpDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'artex-' + tag + '-'));
}

function startFixture() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const p = url.pathname;
      if (p === '/') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<html><head><title>Lab</title></head><body><script src="/app.js"></script><a href="/orders">orders</a></body></html>');
        return;
      }
      if (p === '/app.js') {
        res.writeHead(200, { 'content-type': 'application/javascript' });
        res.end("fetch('/api/v2/orders?id=1'); axios.post('/api/v2/login');");
        return;
      }
      if (p === '/search') {
        const q = url.searchParams.get('q') ?? '';
        if (q.includes("'")) {
          res.writeHead(500, { 'content-type': 'text/plain' });
          res.end('You have an error in your SQL syntax near ' + q);
          return;
        }
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<html>no results for ' + q + '</html>');
        return;
      }
      if (p === '/orders') {
        const id = url.searchParams.get('id') ?? '';
        const cookie = String(req.headers.cookie ?? '');
        if (id === '1' && cookie.includes('role=user')) {
          res.writeHead(403, { 'content-type': 'application/json' });
          res.end('{"error":"forbidden"}');
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id, item: 'keyboard', amount: 199 }));
        return;
      }
      if (p === '/admin') {
        if (!String(req.headers.cookie ?? '').includes('admin')) {
          res.writeHead(403, { 'content-type': 'text/plain' });
          res.end('forbidden');
          return;
        }
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('admin panel');
        return;
      }
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

function httpGet(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    }).on('error', reject);
  });
}

async function waitFor(fn, ms = 3000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

async function buildBridgeBundle(dir) {
  const out = path.join(dir, 'bridge.cjs');
  await build({
    entryPoints: [path.join(ROOT, 'src/bridge/bridge.mjs')],
    outfile: out,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    logLevel: 'error',
  });
  return out;
}

function createRemoteTransportLike(bridgePort, token) {
  const call = async (p, body = {}) => {
    const response = await fetch('http://127.0.0.1:' + bridgePort + p, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-artex-token': token },
      body: JSON.stringify(body),
    });
    const parsed = await response.json();
    if (parsed.ok === false) throw new Error(parsed.error);
    return parsed.result;
  };
  return {
    mode: 'remote',
    async request(options) {
      const r = await call('/request', {
        url: options.url,
        rawPath: options.rawPath ?? '',
        method: options.method ?? 'GET',
        headers: options.headers ?? {},
        body: options.body ?? null,
        timeoutMs: options.timeoutMs,
        followRedirect: options.followRedirect === true,
        maxRedirects: options.maxRedirects ?? 5,
        rejectUnauthorized: options.rejectUnauthorized !== false,
        maxBytes: options.maxBytes ?? 8 * 1024 * 1024,
      });
      return {
        ...r,
        body: Buffer.from(r.bodyBase64 ?? '', 'base64').toString('utf8'),
      };
    },
    oobEnsure: (config) => call('/oob/ensure', { config }),
    oobInfo: () => call('/oob/info', {}),
    oobHits: (options = {}) => call('/oob/hits', { sinceId: options.sinceId ?? 0, limit: options.limit ?? 500 }),
    oobClose: () => call('/oob/close', {}),
    recorderStart: (options) => call('/recorder/start', { port: options.port, upstream: options.upstream ?? '' }),
    recorderStop: () => call('/recorder/stop', {}),
    recorderInfo: () => call('/recorder/info', {}),
    recorderList: (limit) => call('/recorder/list', { limit }),
    recorderClear: () => call('/recorder/clear', {}),
    recorderIngest: (rows) => call('/recorder/ingest', { rows }),
    recorderHar: () => call('/recorder/har', {}),
    readEnvFile: async (file) => (await call('/file/read', { path: file })).content,
    writeEnvFile: (file, content) => call('/file/write', { path: file, content }),
    async close() {
      await call('/shutdown', {}).catch(() => undefined);
    },
  };
}

async function scenario({ label, transportFactory, dataDir, base }) {
  console.log('\n[' + label + ']');
  const transport = await transportFactory();
  const engine = createEngine({ dataDir, oob: { port: 0 } }, transport);
  try {
    assert.equal(engine.tools.length, 31);
    ok('31 个工具');

    await engine.call('pt_mission', { action: 'start', goal: '验证本地靶场', scope: ['127.0.0.1'] });
    const chain = await engine.call('pt_chain_plan', { title: 'sqli 链', steps: [{ title: '确认报错', post: ['fact:sqli-hit'] }] });
    assert.equal(chain.id.startsWith('chain-'), true);
    await engine.call('pt_asset', { action: 'add', assets: [{ type: 'app', name: base, host: new URL(base).host, url: base }] });
    ok('mission/chain/asset 状态层');

    const probe = await engine.call('pt_oob_new', { kind: 'http', note: 'engine-test' });
    assert.equal(probe.listener.listening, true);
    assert.match(probe.url, /^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]+$/);
    const status = await httpGet(probe.url);
    assert.equal(status, 200);
    const polled = await waitFor(async () => {
      const result = await engine.call('pt_oob_poll', { id: probe.id });
      return result.count === 1 ? result : false;
    });
    assert.ok(polled);
    ok('OOB 回连记录（' + probe.url + '）');

    const sqli = await engine.call('pt_probe', { action: 'run', classId: 'sqli', url: base + '/search', param: 'q', oob: false });
    assert.equal(sqli.verdict, 'hit');
    ok('pt_probe sqli 命中');

    const authz = await engine.call('pt_authz', {
      action: 'run',
      url: base + '/orders?id={{ID}}',
      ids: [1],
      identities: [{ name: 'owner', headers: { cookie: 'role=admin' } }, { name: 'user', headers: { cookie: 'role=user' } }],
    });
    assert.equal(authz.flags.length, 0);
    assert.equal(authz.rows.length, 1);
    ok('pt_authz 矩阵请求');

    const bypass = await engine.call('pt_bypass', { action: 'run', url: base + '/admin', groups: ['path'] });
    assert.equal(bypass.baseline.status, 403);
    assert.equal(bypass.variants.length > 0, true);
    ok('pt_bypass 变体执行');

    const recon = await engine.call('pt_recon', { action: 'scan', url: base + '/' });
    assert.ok(recon.endpoints.some((row) => row.path === '/api/v2/orders'));
    ok('pt_recon 静态发现');

    const ingest = await engine.call('pt_record', {
      action: 'ingest',
      entries: [{ method: 'GET', url: base + '/orders?id=1', status: 200, responseHeaders: { 'content-type': 'application/json' }, responseBody: '{"item":"keyboard"}' }],
    });
    assert.equal(ingest.ingested, 1);
    const har = await engine.call('pt_record', { action: 'har' });
    assert.equal(har.entries, 1);
    const imported = await engine.call('pt_record', { action: 'import' });
    assert.ok(imported.saved.endpoints >= 0);
    ok('pt_record ingest/har/import');

    const nuclei = await engine.call('pt_nuclei', {
      action: 'map',
      json: JSON.stringify([{ 'template-id': 'sqli-test', info: { name: 'SQLi', severity: 'high', tags: ['sqli'] }, 'matched-at': base + '/search?q=1' }]),
    });
    assert.equal(nuclei.total, 1);
    ok('pt_nuclei 映射');

    const state = await engine.call('pt_state', {});
    assert.ok(state.mission);
    ok('pt_state 汇总');
  } finally {
    await engine.close().catch(() => undefined);
    await transport.close().catch(() => undefined);
  }
}

async function main() {
  const fixture = await startFixture();
  const base = 'http://127.0.0.1:' + fixture.port;
  try {
    await scenario({
      label: 'local transport',
      base,
      dataDir: tmpDir('local'),
      transportFactory: async () => createLocalTransport(),
    });

    const bridgeDir = tmpDir('bridge');
    const bundle = await buildBridgeBundle(bridgeDir);
    const token = 'testtoken1234';
    const child = spawn(process.execPath, [bundle, '--port', '0', '--token', token], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const port = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('bridge start timeout: ' + out)), 10000);
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        out += chunk;
        const at = out.indexOf('ARTEX_BRIDGE_READY ');
        if (at >= 0) {
          const line = out.slice(at).split('\n')[0];
          try {
            const payload = JSON.parse(line.slice('ARTEX_BRIDGE_READY '.length));
            clearTimeout(timer);
            resolve(payload.port);
          } catch {}
        }
      });
      child.on('error', reject);
    });
    try {
      await scenario({
        label: 'remote bridge transport',
        base,
        dataDir: tmpDir('remote'),
        transportFactory: async () => createRemoteTransportLike(port, token),
      });
      const transport = createRemoteTransportLike(port, token);
      const envFile = path.join(bridgeDir, 'note.txt');
      await transport.writeEnvFile(envFile, 'hello-bridge');
      assert.equal(await transport.readEnvFile(envFile), 'hello-bridge');
      ok('远端桥文件读写');
      await transport.close();
    } finally {
      child.kill('SIGTERM');
    }
  } finally {
    fixture.server.close();
  }
  console.log('\nPASS ' + passed + ' 项');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
