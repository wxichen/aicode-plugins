#!/usr/bin/env node
/**
 * 用 esbuild 把 src/lib 与 src/handlers 打进一个临时 CJS，配上桩宿主跑 handler。
 *
 * 插件进程与宿主同进程跑测试是唯一能覆盖路径语义的办法：作品登记与缺失判断
 * 必须走 host.fs（SSH 模式下才指向远端），不能被 node:fs 悄悄兜住。
 */
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function loadHandlers(host) {
  const stub = `
const handlers = new Map();
export function hostCall(method, params) {
  const handler = handlers.get(method);
  if (!handler) return Promise.reject(Object.assign(new Error('METHOD_UNKNOWN ' + method), { code: 'METHOD_UNKNOWN' }));
  return Promise.resolve(handler(params));
}
export function emit() {}
export function log() {}
export function definePlugin() {}
export function __setHost(pairs) {
  handlers.clear();
  for (const [method, fn] of pairs) handlers.set(method, fn);
}
`;
  const result = await build({
    stdin: {
      contents: `
        import { __setHost } from 'host-stub';
        import { libraryHandler } from './src/handlers/library';
        import { voiceHandler } from './src/handlers/voice';
        export { __setHost, libraryHandler, voiceHandler };
      `,
      resolveDir: ROOT,
      loader: 'ts'
    },
    plugins: [
      {
        name: 'host-stub',
        setup(build) {
          build.onResolve({ filter: /^host-stub$/ }, () => ({ path: 'host-stub', namespace: 'stub' }));
          build.onResolve({ filter: /^@jieapi\/plugin-sdk$/ }, () => ({ path: 'host-stub', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: stub, loader: 'js' }));
        }
      }
    ],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    write: false,
    logLevel: 'silent'
  });
  const module = { exports: {} };
  const source = result.outputFiles[0].text;
  new Function('module', 'exports', 'require', source)(module, module.exports, require);
  module.exports.__setHost(Object.entries(host));
  return module.exports;
}
