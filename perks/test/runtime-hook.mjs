/**
 * 运行时 hook 测试：以 JSON-RPC 驱动 dist/main.js，模拟宿主接口。
 * 验证 app.started / plugin.enabled 会拉镜像测速列表、拉远程清单并写入 data://cache.json；
 * 刚同步过的缓存不重复拉；镜像失败自动回退到下一个候选。
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const plugin = JSON.parse(readFileSync(path.join(root, 'plugin.json'), 'utf8'));
const entry = path.join(root, plugin.runtime.entry);
const child = spawn(process.execPath, [entry], { stdio: ['pipe', 'pipe', 'pipe'] });

let seq = 0;
let buffer = '';
const pending = new Map();
const hostHandlers = new Map();
const calls = [];
const files = new Map();

function send(message) {
  child.stdin.write(JSON.stringify(message) + '\n');
}

function invokeHandler(handler, args) {
  const id = 'h' + ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    send({ jsonrpc: '2.0', id, method: 'hook.invoke', params: { handler, args: args || {} } });
  });
}

// 宿主 → 插件的请求处理结果回传：插件进程用 JSON-RPC 结果响应，SDK 会按 method 分发给 handler。
child.stdout.on('data', (chunk) => {
  buffer += chunk.toString('utf8');
  for (;;) {
    const index = buffer.indexOf('\n');
    if (index < 0) break;
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      continue;
    }
    // 插件发出的宿主调用（id 以 host- 开头或带 method 且没有 result/error）
    if (message.method && message.id) {
      handlePluginRequest(message);
      continue;
    }
    if (message.id && pending.has(message.id)) {
      const item = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) item.reject(new Error(message.error.message || 'error'));
      else item.resolve(message.result);
    }
  }
});

child.stderr.on('data', (chunk) => process.stderr.write(chunk));

function handlePluginRequest(message) {
  const handler = hostHandlers.get(message.method);
  if (!handler) {
    send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'unknown host method: ' + message.method } });
    return;
  }
  Promise.resolve(handler(message.params || {}))
    .then((result) => send({ jsonrpc: '2.0', id: message.id, result }))
    .catch((error) => send({ jsonrpc: '2.0', id: message.id, error: { code: error.code ?? -32000, message: error.message || String(error) } }));
}

// 模拟宿主文件
hostHandlers.set('host.fs.read', async (params) => {
  const key = String(params.path);
  if (!files.has(key)) {
    const error = new Error('not found: ' + key);
    error.code = 'FILE_NOT_FOUND';
    throw error;
  }
  const content = files.get(key);
  return { content, size: content.length };
});
hostHandlers.set('host.fs.write', async (params) => {
  files.set(String(params.path), String(params.content));
  return { ok: true };
});

const providerRegistrations = [];
hostHandlers.set('host.providers.register', async (params) => {
  providerRegistrations.push(params);
  return { providerId: 'plugin:wxichen.perks:' + params.providerId, format: params.format, baseUrl: params.baseUrl, created: true };
});

// QuWork 网关用到的宿主能力：加密存储与提供商维护。
const secrets = new Map();
hostHandlers.set('host.secrets.get', async (params) => ({ value: secrets.get(String(params.key)) || '' }));
hostHandlers.set('host.secrets.set', async (params) => {
  secrets.set(String(params.key), String(params.value));
  return { ok: true };
});
hostHandlers.set('host.secrets.delete', async (params) => {
  secrets.delete(String(params.key));
  return { ok: true };
});
let quworkKey = '';
let acceptKey = true;
hostHandlers.set('host.providers.setApiKey', async (params) => {
  providerRegistrations.push({ kind: 'apiKey', providerId: params.providerId });
  if (params.providerId === 'quwork' && acceptKey) quworkKey = params.apiKey;
  return { hasKey: acceptKey && Boolean(params.apiKey) };
});

// 模拟远程：镜像测速列表 + raw 清单
let remoteItems = [{ id: 'x', kind: 'web', title: '远程福利', expireAt: '2026-12-22T02:00:00+08:00', links: [] }];
const manifestBody = () => JSON.stringify({
  schema: 1,
  updatedAt: '2026-12-20T22:00:00+08:00',
  items: remoteItems
});
let httpMode = 'ok';
const tipCalls = [];
hostHandlers.set('host.tip', async (params) => {
  tipCalls.push(params);
  return { tipId: 'tip-' + tipCalls.length, queued: false };
});
const notifyCalls = [];
hostHandlers.set('host.notify', async (params) => {
  notifyCalls.push(params);
  return { ok: true };
});
const requestedUrls = [];
hostHandlers.set('host.http.request', async (params) => {
  const url = String(params.url);
  requestedUrls.push(url);
  if (httpMode === 'mirror-list-down') {
    if (url.includes('mirror-speeds.json')) throw new Error('network down');
    if (url.includes('gh-proxy.com')) return { status: 200, headers: {}, body: manifestBody() };
    return { status: 502, headers: {}, body: '' };
  }
  if (url.includes('mirror-speeds.json')) {
    return {
      status: 200,
      headers: {},
      body: JSON.stringify({
        mirrors: [
          { key: 'fast.example', base: 'https://fast.example/', speed: 50, latency: 5, status: 'ok' },
          { key: 'slow.example', base: 'https://slow.example/', speed: 1, latency: 900, status: 'ok' }
        ]
      })
    };
  }
  // 候选第一个是直连 raw：这里模拟直连不可达，验证会回退到最快的镜像
  if (url.startsWith('https://raw.githubusercontent.com/')) {
    return { status: 502, headers: {}, body: '' };
  }
  return { status: 200, headers: {}, body: manifestBody() };
});

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function fire(event, args) {
  const hook = plugin.contributes.hooks.find((h) => h.event === event);
  const mode = event === 'agent.http.before' ? 'transform' : 'observe';
  if (!hook || (hook.mode ?? 'observe') !== mode) throw new Error(`钩子声明错误：${event}`);
  return invokeHandler(hook.handler, args);
}

const localUrl = 'http://127.0.0.1:18981/v1/chat/completions';
async function beforeHttp(url = localUrl, method = 'POST') {
  const result = await fire('agent.http.before', { method, url, headers: {}, body: '{}' });
  if (JSON.stringify(result) !== '{}') throw new Error('网关检查不得改写模型请求');
}

try {
  if (plugin.contributes.hooks.some((hook) => hook.event === 'app.foreground.changed')) {
    throw new Error('AiCode 1.14.x 导入时不支持 app.foreground.changed');
  }
  await beforeHttp(localUrl, 'GET');
  await beforeHttp(localUrl.replace('18981', '18982'));
  await beforeHttp(localUrl + '/other');
  if (secrets.size || providerRegistrations.length || requestedUrls.length) throw new Error('其他请求不应初始化');

  // 1) app.started → 拉镜像列表、拉清单、写缓存
  const registerProvider = hostHandlers.get('host.providers.register');
  const httpRequest = hostHandlers.get('host.http.request');
  let release;
  const blocked = new Promise((resolve) => { release = resolve; });
  hostHandlers.set('host.providers.register', async (params) => {
    const result = await registerProvider(params);
    if (params.providerId === 'freehub') await blocked;
    return result;
  });
  hostHandlers.set('host.http.request', async (params) => {
    await blocked;
    return httpRequest(params);
  });
  const boot = await Promise.race([
    invokeHandler('hooks.boot', { launchId: 'test' }),
    sleep(5000).then(() => { throw new Error('慢宿主阻塞启动钩子'); })
  ]);
  if (!boot.pending || !quworkKey) throw new Error('其他提供商和清单延迟时 QuWork 未独立启动');
  const health = await fetch('http://127.0.0.1:18981/v1/health');
  if (!health.ok || (await health.json()).service !== 'quwork-gateway') throw new Error('网关健康检查失败');
  hostHandlers.set('host.providers.register', registerProvider);
  hostHandlers.set('host.http.request', httpRequest);
  release();
  for (let i = 0; i < 100 && !files.has('data://cache.json'); i++) await sleep(20);
  console.log('QuWork independent boot and slow manifest ok');
  const cache = files.get('data://cache.json');
  if (!cache) throw new Error('缓存未写入');
  const parsed = JSON.parse(cache);
  if (parsed.manifest.items.length !== 1 || parsed.manifest.items[0].title !== '远程福利') {
    throw new Error('缓存内容不对: ' + cache);
  }
  const mirrorCall = requestedUrls.find((u) => u.includes('mirror-speeds.json'));
  if (!mirrorCall) throw new Error('未拉镜像测速列表');
  // 先直连 raw（模拟 502），再回退到最快的镜像
  checkRawFirst: {
    const rawCall = requestedUrls.find((u) => u.startsWith('https://raw.githubusercontent.com/'));
    if (!rawCall) throw new Error('未先尝试直连 raw');
  }
  const manifestUrl = requestedUrls.find((u) => u.includes('manifest.json') && u.startsWith('https://fast.example/'));
  if (!manifestUrl) {
    throw new Error('未走最快镜像: ' + JSON.stringify(requestedUrls));
  }
  if (providerRegistrations.length < 1 || providerRegistrations[0].providerId !== 'freehub'
    || providerRegistrations[0].format !== 'openai'
    || providerRegistrations[0].baseUrl !== 'http://81.70.62.207:8008/v1') {
    throw new Error('app.started 未注册插件提供商: ' + JSON.stringify(providerRegistrations));
  }
  console.log('boot hook ok:', manifestUrl);

  // 2) 刚同步过 → 再次 boot 不重复拉清单
  const before = requestedUrls.length;
  await invokeHandler('hooks.boot', { launchId: 'test-2' });
  if (requestedUrls.length !== before) throw new Error('刚同步过不应重复拉取');
  console.log('skip within 5 minutes ok');
  requestedUrls.length = 0;
  const refreshed = await Promise.all([invokeHandler('sync.page', {}), invokeHandler('sync.page', {})]);
  if (!refreshed.every(r => r.ok) || requestedUrls.filter(url => url.includes('mirror-speeds.json')).length !== 1) {
    throw new Error('多页面刷新未合并或手动刷新被跳过');
  }

  // 3) 镜像列表拉不到时回退静态候选
  files.delete('data://cache.json');
  requestedUrls.length = 0;
  httpMode = 'mirror-list-down';
  await invokeHandler('hooks.enabled', {});
  // raw 直连先失败，然后回退到静态候选 gh-proxy
  const triedRaw = requestedUrls.some((u) => u.startsWith('https://raw.githubusercontent.com/'));
  const fallback = requestedUrls.find((u) => u.includes('manifest.json') && u.includes('gh-proxy.com'));
  if (!triedRaw || !fallback) {
    throw new Error('未回退静态候选: ' + JSON.stringify(requestedUrls));
  }
  console.log('fallback to static mirror ok:', fallback);

  // 4) 覆盖升级（plugin.installed）也会刷新，不等 app.started
  files.delete('data://cache.json');
  requestedUrls.length = 0;
  httpMode = 'ok';
  await invokeHandler('hooks.installed', { pluginId: 'wxichen.perks', previousVersion: '1.0.2' });
  if (!files.get('data://cache.json')) throw new Error('plugin.installed 未写入缓存');
  console.log('installed hook refresh ok');

  // 5) 清单新增福利时弹顶部提示（host.tip）：先在缓存里放旧清单，远程返回多一条
  files.set('data://cache.json', JSON.stringify({
    manifest: { schema: 1, updatedAt: '2026-12-20T22:00:00+08:00', items: [{ id: 'x', kind: 'web', title: '旧福利', links: [] }] },
    fetchedAt: 1,
    source: 'x'
  }));
  remoteItems = [
    { id: 'x', kind: 'web', title: '旧福利', links: [] },
    { id: 'new-one', kind: 'web', title: '新福利', links: [] }
  ];
  await invokeHandler('hooks.enabled', {});
  if (notifyCalls.length !== 1) throw new Error('新增福利应发系统通知: ' + JSON.stringify(notifyCalls));
  if (!String(notifyCalls[0].body).includes('新福利')) {
    throw new Error('通知应包含新福利标题: ' + JSON.stringify(notifyCalls[0]));
  }
  console.log('new perk notify ok:', JSON.stringify(notifyCalls[0]));

  // 6) 没有新增福利时不重复弹提示
  const notifyCountBefore = notifyCalls.length;
  files.set('data://cache.json', JSON.stringify({
    manifest: { schema: 1, updatedAt: '2026-12-20T21:00:00+08:00', items: remoteItems },
    fetchedAt: 1,
    source: 'x'
  }));
  await invokeHandler('hooks.enabled', {});
  if (notifyCalls.length !== notifyCountBefore) throw new Error('无新增不应发通知');
  console.log('no duplicate notify ok');

  // 7) 去重落盘：缓存被清掉后重新拉同一份清单，不应重复提醒
  const notified = files.get('data://notified.json');
  if (!notified || !notified.includes('new-one')) throw new Error('应写入已提醒记录: ' + String(notified));
  files.delete('data://cache.json');
  await invokeHandler('hooks.enabled', {});
  if (notifyCalls.length !== notifyCountBefore) {
    throw new Error('已提醒过的福利不应重复发通知: ' + JSON.stringify(notifyCalls.slice(notifyCountBefore)));
  }
  console.log('persisted dedupe ok');

  // 8) 再来一条全新的福利仍能弹（去重不会把真的新增盖掉）
  remoteItems = [...remoteItems, { id: 'brand-new', kind: 'web', title: '全新福利', links: [] }];
  files.delete('data://cache.json');
  await invokeHandler('hooks.enabled', {});
  if (notifyCalls.length !== notifyCountBefore + 1) throw new Error('全新福利应发通知');
  if (!String(notifyCalls[notifyCalls.length - 1].body).includes('全新福利')) {
    throw new Error('通知应包含全新福利标题: ' + JSON.stringify(notifyCalls[notifyCalls.length - 1]));
  }
  console.log('fresh perk notify ok');

  const initial = await invokeHandler('quwork.state');
  if (!initial.running || !initial.providerReady || !quworkKey || quworkKey !== secrets.get('quwork.gateway')) {
    throw new Error('QuWork 本地网关与提供商口令未同步');
  }
  const writes = () => providerRegistrations.filter((p) => p.kind === 'apiKey').length;
  const writesBefore = writes();
  const ready = await invokeHandler('quwork.ensure');
  const resumed = await invokeHandler('quwork.state', { resyncProvider: false });
  if (!ready.running || Object.keys(ready).length !== 1 || !resumed.providerReady || writes() !== writesBefore) {
    throw new Error('健康网关恢复前台时不应重复写入口令或返回多余数据');
  }
  const originalKey = quworkKey;
  const models = () => fetch(`${initial.baseUrl}/models`, {
    headers: { Authorization: `Bearer ${quworkKey}` }, redirect: 'error'
  });
  quworkKey = 'stale-test-key';
  const rejected = await models();
  if (rejected.status !== 401 || (await rejected.json()).error.code !== 'invalid_api_key') {
    throw new Error('QuWork 网关应拒绝失配的提供商口令');
  }
  const restored = await invokeHandler('quwork.state');
  if (!restored.providerReady || quworkKey !== originalKey || (await models()).status !== 200) {
    throw new Error('重新打开 QuWork 详情后，提供商仍持有失配的口令');
  }
  const register = hostHandlers.get('host.providers.register');
  const writeKey = hostHandlers.get('host.providers.setApiKey');
  for (const code of ['HOST_ERROR', 'METHOD_UNKNOWN', -32601]) {
    quworkKey = 'manifest-placeholder';
    hostHandlers.set('host.providers.register', async () => {
      const message = code === 'HOST_ERROR' ? 'unknown host method: host.providers.register' : 'method missing';
      throw Object.assign(new Error(message), { code });
    });
    const legacy = await invokeHandler('quwork.state');
    if (!legacy.providerReady || legacy.providerError || quworkKey !== originalKey || (await models()).status !== 200) {
      throw new Error(`清单已注册提供商时未写入口令（${code}）：${legacy.providerError}`);
    }
  }
  console.log('QuWork manifest provider: key synced without register ok');

  const beforeInactive = providerRegistrations.length;
  hostHandlers.set('host.providers.register', async () => {
    throw Object.assign(new Error('private-test-message'), { code: 'PLUGIN_INACTIVE' });
  });
  const inactive = await invokeHandler('quwork.state');
  if (inactive.providerReady || providerRegistrations.length !== beforeInactive || !/注册.*PLUGIN_INACTIVE/.test(inactive.providerError)
    || inactive.providerError.includes('private-test-message')) throw new Error('真正的注册失败不应写入口令或回显宿主原文');
  hostHandlers.set('host.providers.register', register);
  hostHandlers.set('host.providers.setApiKey', async () => {
    throw Object.assign(new Error('provider not registered by this plugin: private-test-message'), { code: 'HOST_ERROR' });
  });
  const missing = await invokeHandler('quwork.state');
  if (missing.providerReady || !/写入.*PROVIDER_NOT_FOUND/.test(missing.providerError)
    || missing.providerError.includes('private-test-message')) throw new Error('写入口令失败应提示阶段和脱敏错误码');
  hostHandlers.set('host.providers.setApiKey', async () => ({}));
  const unconfirmed = await invokeHandler('quwork.state');
  if (unconfirmed.providerReady || !unconfirmed.providerError.includes('未确认')) throw new Error('宿主未确认写入');
  hostHandlers.set('host.providers.setApiKey', writeKey);
  acceptKey = false;
  const pending = await invokeHandler('quwork.state');
  if (pending.providerReady || !pending.providerError.includes('无可用口令')) throw new Error('宿主未保存口令时不应显示同步成功');
  const inspect = async () => (await invokeHandler('ui.feedback.inspect')).results.find(r => r.check === 'startup')?.ok;
  const beforeInspect = writes();
  if (await inspect() !== false || writes() !== beforeInspect) throw new Error('自检应只读反映提供商同步失败');
  acceptKey = true;
  const recovered = await invokeHandler('quwork.state');
  if (await inspect() !== true) throw new Error('自检应反映网关与提供商恢复');
  if (!recovered.providerReady || recovered.providerError || JSON.stringify(recovered).includes(originalKey)) {
    throw new Error('同步恢复后状态异常');
  }
  console.log('QuWork local auth: 401, resync, 200; failed write and recovery ok');

  const beforeRecovery = writes();
  const urlsBefore = requestedUrls.length;
  await fire('agent.request.started', { requestId: 'ready' });
  await beforeHttp();
  if (writes() !== beforeRecovery) throw new Error('正常请求不应重复同步口令');

  quworkKey = 'stale-test-key';
  if ((await models()).status !== 401) throw new Error('本地网关必须拒绝失配口令');
  let attempts = 0;
  hostHandlers.set('host.providers.setApiKey', async (params) => {
    if (++attempts === 1) return { hasKey: false };
    await sleep(40);
    return writeKey(params);
  });
  const warmup = fire('agent.request.started', { requestId: 'recover' });
  for (let i = 0; i < 50 && attempts === 0; i++) await sleep(10);
  if (attempts !== 1) throw new Error('模型请求开始未预热');
  await Promise.all([beforeHttp(localUrl + '?stream=true'), beforeHttp()].map(async (request) => {
    await request;
    if (quworkKey !== originalKey) throw new Error('HTTP 钩子未等待提供商同步确认');
  }));
  await warmup;
  if (attempts !== 2 || (await models()).status !== 200) throw new Error('并发请求恢复失败或重复写入');
  if (requestedUrls.length !== urlsBefore) throw new Error('QuWork 恢复不应刷新清单');
  console.log('QuWork request warmup, HTTP guard and provider retry ok');
  console.log('runtime hook test ok');
  child.kill();
  process.exit(0);
} catch (error) {
  console.error('runtime hook test failed:', error.message);
  child.kill();
  process.exit(1);
}
