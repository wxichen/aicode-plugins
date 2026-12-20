'use strict';

/**
 * 镜像测速：启动时按实测速度重排镜像，而不是盲信远程列表里的网友数据。
 */

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const https = require('node:https');

const ROOT = path.join(__dirname, '..');
const BUNDLE = path.join(__dirname, '.mirrors-bundle.cjs');

function loadMirrors() {
  const esbuild = require(path.join(ROOT, 'node_modules', 'esbuild'));
  esbuild.buildSync({
    entryPoints: [path.join(ROOT, 'src', 'host', 'mirrors.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    outfile: BUNDLE,
    logLevel: 'error',
    external: ['@jieapi/plugin-sdk']
  });
  return require(BUNDLE);
}

/**
 * 伪造 https.get：按 host 返回不同速度的响应。
 * kinds: { host: 'fast' | 'slow' }，未列出的 host 视为连接失败。
 */
function mockHttps(kinds) {
  const original = https.get;
  https.get = (url, options, callback) => {
    if (typeof options === 'function') {
      callback = options;
      options = {};
    }
    const host = new URL(String(url)).host;
    const kind = kinds[host];
    const listeners = {};
    const req = {
      on(ev, fn) {
        listeners[ev] = fn;
        return req;
      },
      destroy() {
        return req;
      }
    };
    if (!kind) {
      setImmediate(() => {
        if (listeners.error) listeners.error(new Error('mock connect fail'));
      });
      return req;
    }
    const res = {
      statusCode: 206,
      complete: false,
      on(ev, fn) {
        listeners['res:' + ev] = fn;
        return res;
      },
      resume() {}
    };
    setImmediate(() => {
      if (typeof callback === 'function') callback(res);
      if (kind === 'fast') {
        if (listeners['res:data']) listeners['res:data'](Buffer.alloc(65536));
        return;
      }
      // slow：分两批、间隔 40ms
      if (listeners['res:data']) listeners['res:data'](Buffer.alloc(32768));
      setTimeout(() => {
        if (listeners['res:data']) listeners['res:data'](Buffer.alloc(32768));
      }, 40);
    });
    return req;
  };
  return () => {
    https.get = original;
  };
}

test('probeMirrors 按实测速度重排镜像', async () => {
  const mirrors = loadMirrors();
  mirrors.setMirrorsForTest([
    { key: 'slow.example', base: 'https://slow.example/', pathPrefix: 'https://github.com', speed: 50, latency: 100 },
    { key: 'fast.example', base: 'https://fast.example/', pathPrefix: 'https://github.com', speed: 1, latency: 900 }
  ]);
  const restore = mockHttps({ 'fast.example': 'fast', 'slow.example': 'slow' });
  try {
    // 远程列表走一个必然失败的地址，只用注入的测试镜像
    await mirrors.probeMirrors({ listUrl: 'https://127.0.0.1:1/unreachable' });
  } finally {
    restore();
  }
  const status = mirrors.mirrorStatus();
  assert.ok(status.mirrors.length >= 2, '应有测速后的镜像');
  assert.strictEqual(status.mirrors[0].key, 'fast.example', '快的镜像应排第一');
  assert.strictEqual(status.dead.length, 0, '测速失败不应拉黑镜像（可能只是限流）');
});

test('测速失败的镜像排到最后但仍保留', async () => {
  const mirrors = loadMirrors();
  mirrors.resetMirrorHealth();
  mirrors.setMirrorsForTest([
    { key: 'ok.example', base: 'https://ok.example/', pathPrefix: 'https://github.com', speed: 1, latency: 1 },
    { key: 'broken.example', base: 'https://broken.example/', pathPrefix: 'https://github.com', speed: 99, latency: 1 }
  ]);
  const restore = mockHttps({ 'ok.example': 'fast' });
  try {
    await mirrors.probeMirrors({ listUrl: 'https://127.0.0.1:1/unreachable' });
  } finally {
    restore();
  }
  const status = mirrors.mirrorStatus();
  assert.strictEqual(status.mirrors[0].key, 'ok.example', '测速成功的应在前');
  assert.ok(status.mirrors.some((m) => m.key === 'broken.example'), '失败的镜像应保留作后备');
  assert.ok(
    status.mirrors.findIndex((m) => m.key === 'broken.example') > 0,
    '失败的镜像应排在后面'
  );
});

test('buildCandidates 能把 raw.githubusercontent.com 也走镜像（角色素材加速）', () => {
  const mirrors = loadMirrors();
  const list = [
    { key: 'm1.example', base: 'https://m1.example/', pathPrefix: 'https://github.com', speed: 10, latency: 1 },
    { key: 'm2.example', base: 'https://m2.example/', pathPrefix: 'https://github.com', speed: 5, latency: 1 }
  ];
  const raw = 'https://raw.githubusercontent.com/owner/repo/v1/pet/a.webm';
  const cands = mirrors.buildCandidates(raw, list);
  assert.ok(cands.length >= 1, '应给出候选');
  assert.ok(
    cands.some((c) => c.mirror && c.url === 'https://m1.example/' + raw),
    'raw 地址应能被镜像前缀转发'
  );
  // 非 GitHub 域名不应套镜像，只留原地址。
  const other = mirrors.buildCandidates('https://example.com/a.webm', list);
  assert.strictEqual(other.length, 1, '非 GitHub 域名只应有一个原始候选');
  assert.strictEqual(other[0].mirror, null, '非 GitHub 域名不应走镜像');
});
