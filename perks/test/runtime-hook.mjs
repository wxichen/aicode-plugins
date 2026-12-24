/**
 * 运行时 hook 测试：以 JSON-RPC 驱动 dist/main.js，模拟宿主接口。
 * 验证 app.started / plugin.enabled 会拉镜像测速列表、拉远程清单并写入 data://cache.json；
 * 刚同步过的缓存不重复拉；镜像失败自动回退到下一个候选。
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const entry = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'main.js');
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
    .catch((error) => send({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: error.message || String(error) } }));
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
hostHandlers.set('host.providers.setApiKey', async (params) => {
  providerRegistrations.push({ kind: 'apiKey', providerId: params.providerId });
  return { hasKey: Boolean(params.apiKey) };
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

try {
  // 1) app.started → 拉镜像列表、拉清单、写缓存
  await invokeHandler('hooks.boot', { launchId: 'test' });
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

  console.log('runtime hook test ok');
  child.kill();
  process.exit(0);
} catch (error) {
  console.error('runtime hook test failed:', error.message);
  child.kill();
  process.exit(1);
}
