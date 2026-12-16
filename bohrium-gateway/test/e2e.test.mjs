/**
 * 用模拟宿主进程驱动 dist/main.cjs，验证运行时协议与页面/工具 handler。
 * host.*（secrets / providers / log / notify）由脚本应答，不触碰真实宿主数据。
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

function b64url(value) {
  return Buffer.from(JSON.stringify(value))
    .toString('base64')
    .replace(/=+$/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function makeToken() {
  const exp = Math.floor(Date.now() / 1000) + 90 * 86400;
  return `${b64url({ alg: 'RS256', typ: 'JWT' })}.${b64url({
    exp,
    identity: { userId: 990001, orgId: 990002, bizCode: 'bohr' }
  })}.sig`;
}

const sandbox = mkdtempSync(path.join(tmpdir(), 'bohrium-gateway-e2e-'));
const dataDir = path.join(sandbox, 'aicode', 'plugins', 'data', 'wxichen.bohrium-gateway');
mkdirSync(dataDir, { recursive: true });

const child = spawn(process.execPath, [path.resolve('dist/main.cjs')], {
  env: {
    ...process.env,
    AICODE_DATA_DIR: dataDir,
    AICODE_IPC_SOCKET: path.join(sandbox, 'ipc-should-not-be-used.sock'),
    AICODE_IPC_TOKEN: 'dummy-ipc-token'
  },
  stdio: ['pipe', 'pipe', 'pipe']
});
let sawIpcReady = false;
const rl = createInterface({ input: child.stdout });
let seq = 0;
const pending = new Map();
const modelA = {
  id: 'demo-model-a',
  name: 'Demo Model A',
  ctx: 65536,
  maxOut: 8192,
  vision: true,
  reasoning: true,
  efforts: ['low', 'high'],
  protocols: ['chat'],
  vendor: 'model-gateway'
};
const modelB = {
  id: 'demo-model-b',
  name: 'Demo Model B',
  ctx: 131072,
  maxOut: 16384,
  vision: false,
  reasoning: false,
  efforts: [],
  protocols: ['chat'],
  vendor: 'model-gateway'
};
const secrets = new Map([
  [
    'bohrium-settings',
    JSON.stringify({
      gatewayToken: '',
      autoDailyEnabled: true,
      autoDailyTime: '09:05',
      models: [modelA, modelB],
      modelsAt: Date.now(),
      modelsSource: 'sigma-llm-v2'
    })
  ]
]);
const provider = { apiKey: '', models: ['stale-model'], selectedModel: 'stale-model' };
const hostCalls = [];

rl.on('line', (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.method === 'ipc.ready') sawIpcReady = true;
  if (message.id !== undefined && typeof message.id === 'string' && message.id.startsWith('host-')) {
    const params = message.params ?? {};
    hostCalls.push({ method: message.method, params });
    let result = { ok: true };
    if (message.method === 'host.secrets.get') {
      result = { value: secrets.get(params.key) ?? '' };
    } else if (message.method === 'host.secrets.set') {
      secrets.set(params.key, params.value);
    } else if (message.method === 'host.secrets.delete') {
      secrets.delete(params.key);
    } else if (message.method === 'host.secrets.list') {
      result = { keys: [...secrets.keys()] };
    } else if (message.method === 'host.providers.register') {
      assert.equal(params.providerId, 'bohrium');
      assert.equal(params.format, 'openai');
      assert.match(params.baseUrl, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
      result = {
        providerId: 'plugin:wxichen.bohrium-gateway:bohrium',
        format: 'openai',
        baseUrl: params.baseUrl,
        useResponseApi: false,
        useResponseWebSocket: false,
        created: true
      };
    } else if (message.method === 'host.providers.setApiKey') {
      assert.equal(params.providerId, 'bohrium');
      provider.apiKey = params.apiKey;
      result = { providerId: 'plugin:wxichen.bohrium-gateway:bohrium', hasKey: true };
    } else if (message.method === 'host.providers.listModels') {
      result = {
        providerId: 'plugin:wxichen.bohrium-gateway:bohrium',
        models: [...provider.models],
        selectedModel: provider.selectedModel
      };
    } else if (message.method === 'host.providers.addModel') {
      assert.equal(params.providerId, 'bohrium');
      if (!provider.models.includes(params.model)) provider.models.push(params.model);
      if (!provider.selectedModel) provider.selectedModel = params.model;
      result = {
        providerId: 'plugin:wxichen.bohrium-gateway:bohrium',
        model: params.model,
        models: [...provider.models],
        selectedModel: provider.selectedModel
      };
    } else if (message.method === 'host.providers.deleteModel') {
      provider.models = provider.models.filter((m) => m !== params.model);
      if (provider.selectedModel === params.model) provider.selectedModel = provider.models[0] ?? '';
      result = {
        providerId: 'plugin:wxichen.bohrium-gateway:bohrium',
        model: params.model,
        models: [...provider.models],
        selectedModel: provider.selectedModel,
        removed: true
      };
    } else if (message.method === 'host.log' || message.method === 'host.notify') {
      result = { ok: true };
    }
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\n');
    return;
  }
  if (message.id === undefined) return;
  const waiter = pending.get(message.id);
  if (!waiter) return;
  pending.delete(message.id);
  if (message.error) waiter.reject(new Error(`${message.error.code}: ${message.error.message}`));
  else waiter.resolve(message.result);
});

function invokeHandler(method, handler, args) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    child.stdin.write(
      JSON.stringify({ jsonrpc: '2.0', id, method, params: { handler, args } }) + '\n'
    );
  });
}

const call = (handler, args = {}) => invokeHandler('ui.invoke', handler, args);

try {
  const hookResult = await invokeHandler('hook.invoke', 'hooks.init', {});
  assert.equal(hookResult.ok, true);
  assert.equal(hookResult.server.running, true);
  assert.equal(sawIpcReady, false, '应禁用二进制 IPC，强制走 NDJSON 宿主通道');
  assert.equal(hookResult.server.providerReady, true);
  assert.match(provider.apiKey, /^[0-9a-f]{48}$/);
  assert.deepEqual(provider.models, ['demo-model-a', 'demo-model-b']);
  assert.equal(provider.selectedModel, 'demo-model-a');
  const addCalls = hostCalls.filter((c) => c.method === 'host.providers.addModel');
  assert.equal(addCalls.length, 2);
  assert.equal(addCalls[0].params.contextTokens, 65536);
  assert.equal(addCalls[0].params.inputTokens, 65536);
  assert.equal(addCalls[0].params.outputTokens, 8192);
  assert.equal(addCalls[0].params.displayName, 'Demo Model A');
  assert.equal(addCalls[0].params.supportsTools, true);
  assert.equal(addCalls[0].params.supportsVision, true);
  assert.equal(addCalls[0].params.supportsReasoning, true);
  assert.equal(addCalls[0].params.supportsCustomTemperature, true);
  assert.deepEqual(addCalls[0].params.reasoningLevels, ['low', 'high']);
  assert.equal(addCalls[0].params.reasoningCanDisable, false);
  assert.equal(addCalls[1].params.supportsReasoning, false);
  assert.equal(addCalls[1].params.supportsVision, false);
  assert.ok(hostCalls.some((c) => c.method === 'host.providers.deleteModel' && c.params.model === 'stale-model'));

  let state = await call('page.state');
  assert.equal(state.models.count, 2);
  assert.equal(state.server.running, true);
  assert.equal(state.server.baseUrl, 'http://127.0.0.1:18980/v1');
  assert.equal(state.server.providerReady, true);
  assert.equal(state.accounts.length, 0);
  assert.equal(state.notice.inviteClosed, true);
  assert.equal(state.notice.noviceClosed, true);
  assert.equal(state.settings.autoDailyEnabled, true);
  assert.ok(!JSON.stringify(state).includes(provider.apiKey), '状态不得泄露本地网关令牌');

  await call('page.saveSettings', { autoDailyEnabled: false, autoDailyTime: '08:30' });
  state = await call('page.state');
  assert.equal(state.settings.autoDailyEnabled, false);
  assert.equal(state.settings.autoDailyTime, '08:30');
  await assert.rejects(() => call('page.saveSettings', { autoDailyEnabled: true, autoDailyTime: '25:00' }), /HH:mm/);

  const loginStart = await call('page.phoneLoginStart');
  assert.ok(loginStart.sessionId.length >= 32);
  assert.match(loginStart.url, /^http:\/\/127\.0\.0\.1:18980\/login\?s=/);
  const loginPage = await fetch(loginStart.url);
  assert.equal(loginPage.status, 200);
  const loginHtml = await loginPage.text();
  assert.ok(loginHtml.includes('Bohrium 官方登录'));
  assert.ok(loginHtml.includes('platform.bohrium.com/login'));
  assert.ok(loginHtml.includes('accept-token'));
  assert.ok(loginHtml.includes("addEventListener('message'"));
  const pendingPoll = await call('page.phoneLoginPoll', { sessionId: loginStart.sessionId });
  assert.equal(pendingPoll.status, 'pending');
  const missingPoll = await call('page.phoneLoginPoll', { sessionId: '0'.repeat(48) });
  assert.equal(missingPoll.status, 'missing');

  const token = makeToken();
  const imported = await call('page.importAccounts', { text: token });
  assert.equal(imported.imported.length, 1);
  assert.equal(imported.imported[0].uid, '990001');
  assert.ok(!JSON.stringify(imported).includes(token), '导入结果不得回显 token');
  assert.ok(!JSON.stringify(imported).includes('accessToken'));

  state = await call('page.state');
  assert.equal(state.accounts.length, 1);
  assert.ok(!JSON.stringify(state).includes(token), '状态不得泄露 token');
  const encryptedBlob = secrets.get('bohrium-a-u990001');
  assert.ok(encryptedBlob && encryptedBlob.includes(token), '账号凭证应写入宿主加密存储');

  const toolStatus = await invokeHandler('tool.invoke', 'tools.status', {});
  assert.equal(toolStatus.accounts.length, 1);
  assert.equal(toolStatus.notice.inviteClosed, true);
  assert.ok(!JSON.stringify(toolStatus).includes(token));

  const badImport = await call('page.importAccounts', { text: 'not a valid token' });
  assert.equal(badImport.imported.length, 0);
  assert.ok(badImport.errors.length > 0);
  await assert.rejects(
    () => call('page.runAction', { accountId: 'u990001', action: 'bad' }),
    /action 必须是/
  );

  await call('page.deleteAccount', { accountId: 'u990001' });
  state = await call('page.state');
  assert.equal(state.accounts.length, 0);

  const providerCalls = hostCalls.filter((c) => c.method.startsWith('host.providers.'));
  const registerAt = hostCalls.findIndex((c) => c.method === 'host.providers.register');
  const apiKeyAt = hostCalls.findIndex((c) => c.method === 'host.providers.setApiKey');
  assert.ok(registerAt >= 0, '新版宿主应先调用 host.providers.register');
  assert.ok(apiKeyAt > registerAt, 'register 必须在 setApiKey 之前');
  assert.ok(providerCalls.some((c) => c.method === 'host.providers.setApiKey'));
  assert.ok(provider.apiKey.length === 48);
  console.log('bohrium-gateway 宿主模拟端到端通过');
} finally {
  child.stdin.end();
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, 2000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
  rmSync(sandbox, { recursive: true, force: true });
}
