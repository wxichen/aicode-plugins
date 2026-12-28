'use strict';

/**
 * 素材下载的取消行为。
 *
 * 关键约束：点「取消」必须立刻停，不能等当前文件下完（最长 60 秒），
 * 否则界面上看就是「点了没反应」。
 */

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const BUNDLE = path.join(__dirname, '.asset-bundle.cjs');

function loadAssetPack() {
  const esbuild = require(path.join(ROOT, 'node_modules', 'esbuild'));
  esbuild.buildSync({
    stdin: {
      resolveDir: ROOT,
      contents: `
        import { setMirrorsForTest } from './src/host/mirrors';
        setMirrorsForTest([]);
        export * from './src/assetPack';
      `
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    outfile: BUNDLE,
    logLevel: 'error',
    external: ['@jieapi/plugin-sdk']
  });
  const exports = {};
  const sdk = { hostCall: async () => ({}), log() {} };
  const source = require('node:fs').readFileSync(BUNDLE, 'utf8');
  const bundle = { exports };
  require('node:vm').compileFunction(source, ['module', 'exports', 'require'])(
    bundle, exports, (id) => id === '@jieapi/plugin-sdk' ? sdk : require(id)
  );
  return bundle.exports;
}

test('收到响应头后取消仍会中断两路正文下载', { timeout: 3000 }, async (t) => {
  const { EventEmitter } = require('node:events');
  const destroyed = [];
  const requests = t.mock.method(require('node:https'), 'get', (_url, _opts, callback) => {
    const req = new EventEmitter();
    req.destroy = (error) => {
      destroyed.push(error.name);
      req.emit('error', error);
      req.emit('close');
    };
    queueMicrotask(() => callback(Object.assign(new EventEmitter(), { statusCode: 200, headers: {} })));
    return req;
  });
  const mod = loadAssetPack();
  mod.setAssetStateForTest(['chatgpt--idle', 'other']);
  assert.strictEqual(mod.assetStatus().installed, 0);
  const pending = mod.downloadAssetPack();
  await new Promise(resolve => setImmediate(resolve));
  assert.strictEqual(requests.mock.callCount(), 2);
  for (const call of requests.mock.calls) assert.match(String(call.arguments[0]), /\.webm$/);
  mod.cancelDownload();
  assert.deepStrictEqual(destroyed, ['CancelledError', 'CancelledError']);
  assert.strictEqual((await pending).cancelled, true);
  assert.strictEqual(requests.mock.callCount(), 2);
  assert.strictEqual(mod.isDownloading(), false);
});

test('取消后再次启动会复位取消标志', () => {
  const mod = loadAssetPack();
  mod.cancelDownload();
  const started = mod.startDownloadInBackground();
  assert.strictEqual(started.ok, true, '应能重新启动');
});

test('图鉴预览仅下载待机，安装整套角色时复用已有片段', async (t) => {
  const { EventEmitter } = require('node:events');
  const requests = t.mock.method(require('node:https'), 'get', (_url, _opts, callback) => {
    const req = new EventEmitter();
    queueMicrotask(() => {
      const res = Object.assign(new EventEmitter(), { statusCode: 200, headers: {} });
      callback(res);
      const name = decodeURIComponent(new URL(_url).pathname.split('/').pop()).slice(0, -5);
      const bytes = Buffer.alloc(role.bytes[name]);
      bytes.writeUInt32BE(0x1a45dfa3);
      bytes.write('webm V_VP9', 4);
      res.emit('data', bytes);
      res.emit('end');
      req.emit('close');
    });
    return req;
  });
  const mod = loadAssetPack();
  mod.setAssetStateForTest([]);
  const role = mod.roleCatalog().find(r => r.id === 'chatgpt');
  const preview = await mod.downloadRole(role.id, true);
  assert.equal(preview.okCount, 1);
  assert.equal(requests.mock.callCount(), 1);
  assert.ok(mod.isInstalled(`${role.id}--${role.animations.idle[0]}`));
  assert.equal(mod.roleInstalled(role), false);
  const full = await mod.downloadRole(role.id);
  assert.equal(full.okCount, role.assets.length - 1);
  assert.equal(requests.mock.callCount(), role.assets.length);
  assert.equal(mod.roleInstalled(role), true);
});

test('角色下载可入队，取消会清空队列', async () => {
  const mod = loadAssetPack();
  mod.cancelDownload();
  assert.deepStrictEqual(mod.queuedRoles(), [], '取消后队列应为空');
  // 角色列表来自构建内联的角色包；测试不碰宿主 fs，直接用内存初始化。
  mod.setAssetStateForTest([]);
  // 未下载过的角色应能入队；正在扩充素材下载时则不行（当前未在下载）。
  const started = mod.startRoleDownloadInBackground('chatgpt');
  assert.strictEqual(started.ok, true, '应能启动角色下载');
  // 紧接着同一角色再点一次不应重复入队。
  const again = mod.startRoleDownloadInBackground('chatgpt');
  assert.strictEqual(again.started, false, '重复点同一角色不应再次启动');
  // 未下载的第二个角色应进入队列。
  const second = mod.startRoleDownloadInBackground('gemini');
  assert.strictEqual(second.ok, true, '第二个角色应能入队');
  assert.ok(mod.queuedRoles().includes('gemini'), '第二个角色应在队列里');
  // 取消会立刻清空角色队列。
  mod.cancelDownload();
  assert.deepStrictEqual(mod.queuedRoles(), [], '取消后队列必须清空');
});
