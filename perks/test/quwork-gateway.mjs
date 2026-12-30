/**
 * QuWork 网关端到端测试：起一个假上游（模拟 llm.quwork.cn/v1），
 * 验证请求头（pi UA / X-QurWork-*）、请求体补全、流式与非流式转发、鉴权。
 * 运行：node test/quwork-gateway.mjs
 */
import http from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import os from 'node:os';
import { rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const outfile = path.join(os.tmpdir(), `perks-quwork-gw-${process.pid}.cjs`);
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
const mod = await import(pathToFileURL(outfile).href);
const { QuworkGateway } = mod;

let failed = 0;
function check(name, cond, detail = '') {
  if (cond) return;
  failed += 1;
  console.error(`FAIL: ${name}${detail ? ' - ' + detail : ''}`);
}
function eq(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  check(name, ok, `actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);
}

// ---- 假上游 ----
const seen = [];
const upstream = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    seen.push({ url: req.url, headers: req.headers, body });
    if (req.url.endsWith('/v1/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'deepseek-flash' }, { id: 'qwen3.8-max' }] }));
      return;
    }
    if (req.headers.authorization !== 'Bearer GOODKEY') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Invalid token' } }));
      return;
    }
    const parsed = JSON.parse(body);
    if (['split','cut','empty','short'].includes(parsed.model)) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (parsed.model === 'empty') return res.end('data: [DONE]\n\n');
      const bytes = Buffer.from('data: {"choices":[{"delta":{"content":"中文"}}]}\n\n');
      const offset = bytes.indexOf('中') + 1;
      res.write(bytes.subarray(0, offset));
      return setTimeout(() => {
        res.write(bytes.subarray(offset));
        if (parsed.model === 'cut') return setTimeout(() => res.destroy(), 10);
        res.end(parsed.model === 'short' ? '' : 'data: [DONE]');
      }, 10);
    }
    // 上游恒 SSE（客户端形态）
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ id: 'c1', model: parsed.model, choices: [{ index: 0, delta: { role: 'assistant', content: '' } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ id: 'c1', model: parsed.model, choices: [{ index: 0, delta: { content: '你好' } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ id: 'c1', model: parsed.model, choices: [{ index: 0, delta: { content: '世界' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
  });
});
await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
const upstreamPort = upstream.address().port;

const logs = [];
const gateway = new QuworkGateway(
  {
    account: () => ({ apiKey: 'GOODKEY' }),
    models: () => [
      { id: 'deepseek-flash', name: 'DeepSeek-Flash', contextWindow: 1000000, maxTokens: 384000, supportsImage: true, sort: 1 }
    ],
    authToken: () => 'LOCALTOKEN',
    log: (message) => logs.push(message)
  },
  0,
  '127.0.0.1',
  `http://127.0.0.1:${upstreamPort}/v1`
);
await gateway.start();

function post(url, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': data.length, ...headers }
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8'), headers: res.headers }));
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

function get(url, headers = {}) {
  return new Promise((resolve, reject) => {
    http.get(url, { headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
    }).on('error', reject);
  });
}

try {
  // 无鉴权 → 401
  const noAuth = await get(`${gateway.baseUrl}/models`);
  eq('无鉴权返回 401', noAuth.status, 401);
  const wrong = await post(`${gateway.baseUrl}/chat/completions`, { messages: [] }, { Authorization: 'Bearer stale-test-key' });
  eq('本地口令失配返回 401', wrong.status, 401);
  eq('本地错误码', JSON.parse(wrong.text).error.code, 'invalid_api_key');
  eq('本地拒绝不请求上游', seen.length, 0);
  const lower = await get(`${gateway.baseUrl}/models`, { Authorization: 'bearer LOCALTOKEN' });
  eq('Bearer 方案名不区分大小写', lower.status, 200);
  const wrongCase = await get(`${gateway.baseUrl}/models`, { Authorization: 'Bearer localtoken' });
  eq('口令仍区分大小写', wrongCase.status, 401);

  // 有鉴权 → 模型列表
  const models = await get(`${gateway.baseUrl}/models`, { Authorization: 'Bearer LOCALTOKEN' });
  eq('模型列表 200', models.status, 200);
  eq('模型列表含 deepseek-flash', JSON.parse(models.text).data[0].id, 'deepseek-flash');

  // 非流式对话：请求体补 stream，上游拿到正确头和体，本地聚合回 JSON
  const nonStream = await post(`${gateway.baseUrl}/chat/completions`, {
    model: 'deepseek-flash',
    messages: [{ role: 'user', content: 'hi' }],
    stream: false
  }, { Authorization: 'Bearer LOCALTOKEN' });
  eq('非流式 200', nonStream.status, 200);
  const completion = JSON.parse(nonStream.text);
  eq('非流式聚合正文', completion.choices[0].message.content, '你好世界');
  eq('非流式 usage', completion.usage.total_tokens, 15);
  const sent = seen[seen.length - 1];
  check('上游收到 pi UA', /^pi\/1\.5\.0 /.test(String(sent.headers['user-agent'])));
  eq('上游收到 X-QurWork-Env', sent.headers['x-qurwork-env'], 'prod');
  eq('上游收到 X-QurWork-Version', sent.headers['x-qurwork-version'], '1.7.5');
  eq('上游收到 Bearer 模型 Key', sent.headers.authorization, 'Bearer GOODKEY');
  const sentBody = JSON.parse(sent.body);
  eq('请求体 stream 补为 true', sentBody.stream, true);
  eq('请求体补 stream_options', sentBody.stream_options, { include_usage: true });
  eq('deepseek 补 thinking', sentBody.thinking, { type: 'enabled' });
  eq('deepseek 补 reasoning_effort', sentBody.reasoning_effort, 'high');
  eq('messages 不改', sentBody.messages, [{ role: 'user', content: 'hi' }]);

  // 流式对话：原样透传 SSE
  const streamRes = await post(`${gateway.baseUrl}/chat/completions`, {
    model: 'deepseek-flash',
    messages: [{ role: 'user', content: 'hi' }],
    stream: true
  }, { Authorization: 'Bearer LOCALTOKEN' });
  eq('流式 200', streamRes.status, 200);
  check('流式 content-type 是 SSE', String(streamRes.headers['content-type']).includes('text/event-stream'));
  check('流式含正文', streamRes.text.includes('你好'));
  check('流式以 [DONE] 结束', streamRes.text.includes('data: [DONE]'));
  for (const stream of [false, true]) {
    for (const model of ['split','cut','empty','short']) {
      const reply = await post(`${gateway.baseUrl}/chat/completions`, {
        stream, model, messages: [{ role: 'user', content: 'test' }]
      }, { Authorization: `Bearer ${gateway.hooks.authToken()}` });
      if (model === 'split') check('跨包中文正确', reply.status === 200 && reply.text.includes('中文'));
      else {
        check(`错误流 ${model} 不伪装完成`, reply.text.includes('upstream_stream_error') && !reply.text.includes('[DONE]'));
        if (!stream || model === 'empty') eq('提交前失败返回 502', reply.status, 502);
      }
    }
  }

  // 上游 401 → 透传 401 并触发 onUnauthorized
  const badKeyGateway = new QuworkGateway(
    {
      account: () => ({ apiKey: 'BADKEY' }),
      models: () => [],
      authToken: () => 'LOCALTOKEN',
      log: () => {}
    },
    0,
    '127.0.0.1',
    `http://127.0.0.1:${upstreamPort}/v1`
  );
  await badKeyGateway.start();
  const unauthorized = await post(`${badKeyGateway.baseUrl}/chat/completions`, {
    model: 'deepseek-flash', messages: [{ role: 'user', content: 'hi' }], stream: false
  }, { Authorization: 'Bearer LOCALTOKEN' });
  eq('上游 401 透传', unauthorized.status, 401);
  eq('上游错误码与本地不同', JSON.parse(unauthorized.text).error.code, 'http_401');
  check('错误消息透传', unauthorized.text.includes('Invalid token'));
  await badKeyGateway.stop();

  // 未登录账号 → 503
  const loggedOutGateway = new QuworkGateway(
    { account: () => null, models: () => [], authToken: () => 'LOCALTOKEN', log: () => {} },
    0,
    '127.0.0.1',
    `http://127.0.0.1:${upstreamPort}/v1`
  );
  await loggedOutGateway.start();
  const notLogged = await post(`${loggedOutGateway.baseUrl}/chat/completions`, {
    model: 'deepseek-flash', messages: [{ role: 'user', content: 'hi' }], stream: false
  }, { Authorization: 'Bearer LOCALTOKEN' });
  eq('未登录返回 503', notLogged.status, 503);
  await loggedOutGateway.stop();
} finally {
  await gateway.stop();
  await new Promise((resolve) => upstream.close(resolve));
  await rm(outfile, { force: true });
}

if (failed > 0) {
  console.error(`QuWork gateway test failed: ${failed} 项`);
  process.exit(1);
}
console.log('QuWork gateway test ok');
