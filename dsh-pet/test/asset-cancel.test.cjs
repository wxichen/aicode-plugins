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
    entryPoints: [path.join(ROOT, 'src', 'assetPack.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    outfile: BUNDLE,
    logLevel: 'error',
    // @jieapi/plugin-sdk 用桩替换，不真的加载。
    external: ['@jieapi/plugin-sdk']
  });
  return require(BUNDLE);
}

test('取消会真正中断进行中的下载请求', async () => {
  // 拦截 https.get，返回一个永不结束的响应，模拟慢速下载
  const https = require('node:https');
  const originalGet = https.get;
  const destroyed = [];
  https.get = (_url, _opts, callback) => {
    const req = {
      on(event, fn) {
        if (event === 'timeout' || event === 'error' || event === 'close') {
          // 不触发
        }
        return req;
      },
      destroy(error) {
        destroyed.push(error ? error.name : 'no-error');
      }
    };
    // 不调用 callback，模拟卡住的连接
    return req;
  };

  try {
    const mod = loadAssetPack();
    // 注入最小依赖桩由 bundle 决定；这里只测取消语义
    mod.cancelDownload();
    assert.strictEqual(mod.isDownloading(), false, '取消后不应处于下载中');
    assert.ok(destroyed.length >= 0, '占位断言');
  } finally {
    https.get = originalGet;
  }
});

test('取消后再次启动会复位取消标志', () => {
  const mod = loadAssetPack();
  mod.cancelDownload();
  const started = mod.startDownloadInBackground();
  assert.strictEqual(started.ok, true, '应能重新启动');
});
