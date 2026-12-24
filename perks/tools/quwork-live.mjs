/**
 * 真上游烟测（手动跑，不进 npm test）：用真实 QuWork Key 走本地网关调模型。
 * 运行：node tools/quwork-live.mjs <apiKey>
 */
import http from 'node:http';
import { build } from 'esbuild';
import os from 'node:os';
import path from 'node:path';
import { rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const apiKey = process.argv[2] || '';
if (!apiKey) {
  console.error('用法: node tools/quwork-live.mjs <apiKey>');
  process.exit(1);
}

const outfile = path.join(os.tmpdir(), `perks-quwork-live-${process.pid}.cjs`);
await build({
  entryPoints: ['src/core/quwork/gateway.ts'],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  logLevel: 'warning',
  external: ['@jieapi/plugin-sdk']
});
const { QuworkGateway } = await import(pathToFileURL(outfile).href);

const gateway = new QuworkGateway(
  {
    account: () => ({ apiKey }),
    models: () => [
      { id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', contextWindow: 1000000, maxTokens: 384000, supportsImage: true, sort: 1 }
    ],
    authToken: () => 'LIVE',
    log: (m) => console.log('[gw]', m)
  },
  0,
  '127.0.0.1',
  'https://llm.quwork.cn/v1'
);
const port = await gateway.start();
console.log('gateway on', gateway.baseUrl, 'port', port);

function request(method, url, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const req = http.request(url, {
      method,
      headers: {
        Authorization: 'Bearer LIVE',
        ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}),
        ...headers
      }
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

try {
  const models = await request('GET', `${gateway.baseUrl}/models`);
  console.log('models', models.status, models.text.slice(0, 80));

  const nonStream = await request('POST', `${gateway.baseUrl}/chat/completions`, {
    model: 'deepseek-flash',
    messages: [{ role: 'user', content: '只回答两个字：你好' }],
    stream: false
  });
  console.log('non-stream', nonStream.status, nonStream.text.slice(0, 300));

  const stream = await request('POST', `${gateway.baseUrl}/chat/completions`, {
    model: 'qwen3.8-max',
    messages: [{ role: 'user', content: '只回答两个字：你好' }],
    stream: true
  });
  console.log('stream', stream.status, stream.headers['content-type'], stream.text.slice(0, 300));
  console.log('stream has DONE:', stream.text.includes('[DONE]'));
} finally {
  await gateway.stop();
  await rm(outfile, { force: true });
}
