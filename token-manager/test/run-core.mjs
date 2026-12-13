/**
 * 运行 test/core.test.ts。
 *
 * 测试源码用无扩展名的 TS import，Node 的 ESM 解析器不接受，
 * 所以先打成一个临时 cjs 再执行，而不改测试本身的写法。
 */
import { build } from 'esbuild';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const outfile = path.join(os.tmpdir(), `token-manager-core-test-${process.pid}.cjs`);

await build({
  entryPoints: ['test/core.test.ts'],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  logLevel: 'warning'
});

try {
  await import('node:url').then(({ pathToFileURL }) => import(pathToFileURL(outfile).href));
  console.log('核心逻辑测试通过');
} finally {
  await rm(outfile, { force: true });
}
