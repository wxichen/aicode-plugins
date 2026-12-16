/**
 * 旧宿主（无 host.providers.register）回归：宿主返回 HOST_ERROR + unknown host method，
 * 插件应忽略该错误并按清单里的 contributes.providers 继续 setApiKey / addModel。
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

const sandbox = mkdtempSync(path.join(tmpdir(), 'bohrium-gateway-oldhost-'));
const dataDir = path.join(sandbox, 'aicode', 'plugins', 'data', 'wxichen.bohrium-gateway');
mkdirSync(dataDir, { recursive: true });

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
const secrets = new Map([
  [
    'bohrium-settings',
    JSON.stringify({
      gatewayToken: '',
      autoDailyEnabled: false,
      autoDailyTime: '09:05',
      models: [modelA],
      modelsAt: Date.now(),
      modelsSource: 'sigma-llm-v2'
    })
  ]
]);
const provider = { apiKey: '', models: ['stale-model'], selectedModel: 'stale-model' };
const hostCalls = [];

const child = spawn(process.execPath, [path.resolve('dist/main.cjs')], {
  env: {
    ...process.env,
    AICODE_DATA_DIR: dataDir,
    AICODE_IPC_SOCKET: path.join(sandbox, 'ipc-should-not-be-used.sock'),
    AICODE_IPC_TOKEN: 'dummy-ipc-token'
  },
  stdio: ['pipe', 'pipe', 'pipe']
});
const rl = createInterface({ input: child.stdout });
let seq = 0;
const pending = new Map();

rl.on('line', (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.id !== undefined && typeof message.id === 'string' && message.id.startsWith('host-')) {
    const params = message.params ?? {};
    hostCalls.push({ method: message.method, params });
    if (message.method === 'host.providers.register') {
      child.stdin.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          error: { code: 'HOST_ERROR', message: 'unknown host method: host.providers.register' }
        }) + '\n'
      );
      return;
    }
    let result = { ok: true };
    if (message.method === 'host.secrets.get') {
      result = { value: secrets.get(params.key) ?? '' };
    } else if (message.method === 'host.secrets.set') {
      secrets.set(params.key, params.value);
    } else if (message.method === 'host.providers.setApiKey') {
      provider.apiKey = params.apiKey;
      result = { providerId: 'plugin:wxichen.bohrium-gateway:bohrium', hasKey: true };
    } else if (message.method === 'host.providers.addModel') {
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
      result = {
        providerId: 'plugin:wxichen.bohrium-gateway:bohrium',
        model: params.model,
        models: [...provider.models],
        selectedModel: provider.selectedModel,
        removed: true
      };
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
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: { handler, args } }) + '\n');
  });
}

try {
  const hookResult = await invokeHandler('hook.invoke', 'hooks.init', {});
  assert.equal(hookResult.ok, true);
  assert.equal(hookResult.server.providerReady, true, '旧宿主无 register 时应回退继续同步');
  assert.ok(
    hostCalls.some((c) => c.method === 'host.providers.register'),
    '应先尝试调用 host.providers.register'
  );
  assert.ok(
    hostCalls.some((c) => c.method === 'host.providers.setApiKey'),
    'register 不可用后仍应调用 setApiKey'
  );
  assert.ok(provider.apiKey.length === 48, '应写入本地网关令牌');
  console.log('bohrium-gateway 旧宿主回退测试通过');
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
