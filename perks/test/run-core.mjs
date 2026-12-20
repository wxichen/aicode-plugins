/**
 * 运行 test/core.test.ts：先用 esbuild 打成临时 cjs 再执行，
 * 测试源码可按无扩展名 TS import 书写。
 */
import { build } from 'esbuild';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const outfile = path.join(os.tmpdir(), `perks-core-test-${process.pid}.cjs`);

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
  await import(pathToFileURL(outfile).href);
} finally {
  await rm(outfile, { force: true });
}
