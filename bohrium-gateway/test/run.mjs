import { build } from 'esbuild';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const outfile = path.join(os.tmpdir(), `bohrium-gateway-test-${process.pid}.cjs`);

try {
  await build({
    entryPoints: ['test/core.test.ts'],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    logLevel: 'warning'
  });
  await import(pathToFileURL(outfile).href);
} finally {
  await rm(outfile, { force: true });
}
