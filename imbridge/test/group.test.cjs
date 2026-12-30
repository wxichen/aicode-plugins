'use strict';

/**
 * 群聊链路的端到端验证。
 *
 * 在**同一进程**里加载 dist/main.cjs：插件用 readline 读 stdin、写 stdout，
 * 这里把两者换成内存流，并接管 fetch 与 WebSocket，确保不会发起任何外网连接。
 * 用子进程会让 fetch 替身失效（替身只作用于当前进程），请求会被真实网关拒掉。
 *
 * 覆盖：
 * - GROUP_AT_MESSAGE_CREATE 被解析，@ 标记被剥掉
 * - 群聊默认关闭，未放行的群 @ 机器人不回复
 * - 放行后回复发往群接口（/v2/groups/<群>/messages），而不是私聊接口
 * - 每个群一个独立会话，与该群成员的私聊互不串
 * - 群回复不占用私聊的 4 条额度
 * - 关闭群聊后名单仍保留
 */

const { PassThrough } = require('node:stream');
const path = require('node:path');
const { createRequire } = require('node:module');

const entry = path.join(__dirname, '..', 'dist', 'main.cjs');

// ── 宿主侧状态 ──────────────────────────────────────────────
const kv = new Map();
const sent = [];
const chatMessages = [];
const createdSessions = [];
const wsInstances = [];
const polls = [];
let holdGateway;
let sessionSeq = 0;

const qqAccount = {
  id: 'qq-test',
  kind: 'qq',
  label: 'QQ 机器人 1',
  enabled: true,
  sessionId: '',
  sessionTitle: '',
  externalId: '102012345',
  ownerId: '',
  botName: '测试机器人'
};

kv.set(
  'secret:bridge-config',
  JSON.stringify({
    replyMode: { qq: 'complete', weixin: 'stream' },
    streamMinChars: 200,
    autoAllowTools: [],
    maxChunkChars: 1800,
    streamIntervalMs: 1000,
    typingHint: false,
    accounts: [qqAccount, { ...qqAccount, id: 'wx-test', kind: 'weixin', label: '微信测试', enabled: false }],
    allowList: { allowAll: false, qqUsers: ['owner-openid'] },
    qqGroups: { enabled: false, groupIds: [] }
  })
);
kv.set('secret:qqbot-app-secret:qq-test', 'test-secret');

kv.set('secret:weixin-credential:wx-test', JSON.stringify({ botToken: 'fixture', botId: 'wx' }));

// ── 拦截网络：token、网关与发送都走固定响应 ──────────────────
globalThis.fetch = async (url, options = {}) => {
  const target = String(url);
  if (target.includes('/app/getAppAccessToken')) {
    return new Response(JSON.stringify({ access_token: 'token', expires_in: 7200 }), { status: 200 });
  }
  if (target.endsWith('/ilink/bot/getupdates')) {
    return new Promise((resolve, reject) => polls.push({
      reply: data => resolve(Response.json(data)), reject, signal: options.signal
    }));
  }
  if (target.endsWith('/gateway')) {
    if (holdGateway) return holdGateway();
    return new Response(JSON.stringify({ url: 'wss://gateway.invalid' }), { status: 200 });
  }
  const message = target.match(/\/v2\/(users|groups)\/([^/]+)\/messages/);
  if (message) {
    sent.push({
      kind: message[1],
      target: decodeURIComponent(message[2]),
      body: JSON.parse(options.body ?? '{}')
    });
    return new Response('{}', { status: 200 });
  }
  if (target.includes('/files')) {
    return new Response(JSON.stringify({ file_info: 'file-info-stub' }), { status: 200 });
  }
  return new Response('{}', { status: 200 });
};

class FakeWebSocket {
  constructor(url) {
    this.url = url;
    this.readyState = 1;
    this.listeners = new Map();
    wsInstances.push(this);
  }
  addEventListener(type, listener) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  close() { this.readyState = 3; }
  hello() {
    this.emit('message', { data: JSON.stringify({ op: 10, d: { heartbeat_interval: 30000 } }) });
  }
  send(raw) {
    let payload = null;
    try {
      payload = JSON.parse(String(raw));
    } catch {
      return;
    }
    // 收到 Identify 后回一条 READY，让通道进入 connected
    if (payload.op === 2) {
      setTimeout(() => {
        this.emit('message', {
          data: JSON.stringify({
            op: 0,
            s: 1,
            t: 'READY',
            d: { session_id: 'sess', user: { id: 'bot', username: '机器人' } }
          })
        });
      }, 5);
    }
  }
  emit(type, detail) {
    for (const listener of this.listeners.get(type) ?? []) listener(detail);
  }
  /** 模拟网关下发一条事件。 */
  dispatch(event) {
    this.emit('message', { data: JSON.stringify({ op: 0, s: 2, t: event.t, d: event.d }) });
  }
}
globalThis.WebSocket = FakeWebSocket;

// ── 宿主 ↔ 插件 的 JSON-RPC 通道 ────────────────────────────
const toPlugin = new PassThrough();
toPlugin.setEncoding('utf8');
const pending = new Map();
let invokeSeq = 0;

const hostHandlers = new Map();
hostHandlers.set('host.log', () => ({ ok: true }));
hostHandlers.set('host.secrets.get', ({ key }) => ({ value: kv.get(`secret:${key}`) ?? '' }));
hostHandlers.set('host.secrets.set', ({ key, value }) => {
  kv.set(`secret:${key}`, value);
  return { ok: true };
});
hostHandlers.set('host.secrets.delete', ({ key }) => {
  kv.delete(`secret:${key}`);
  return { ok: true };
});
hostHandlers.set('host.app.info', () => ({ workspace: process.cwd() }));
hostHandlers.set('host.fs.mkdir', () => ({ ok: true }));
hostHandlers.set('host.fs.stat', () => ({ exists: true, isDir: false, size: 1 }));
hostHandlers.set('host.fs.writeBinary', () => ({ ok: true }));
hostHandlers.set('host.fs.readBinary', () => ({ base64: '', size: 0 }));
hostHandlers.set('host.chat.listSessions', () => ({ sessions: createdSessions }));
hostHandlers.set('host.chat.createSession', ({ title }) => {
  const session = {
    id: `sess-${++sessionSeq}`,
    title: title ?? '',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    mode: 'build',
    isPinned: false
  };
  createdSessions.push(session);
  return { session };
});
hostHandlers.set('host.chat.getSession', ({ sessionId }) => {
  const session = createdSessions.find((item) => item.id === sessionId);
  if (!session) throw new Error('SESSION_NOT_FOUND');
  return { session };
});
hostHandlers.set('host.chat.sendMessage', ({ sessionId, text }) => {
  chatMessages.push({ sessionId, text });
  return { sessionId, accepted: true };
});
hostHandlers.set('host.chat.getRunState', ({ sessionId }) => {
  // 每轮先报一次 running：replyComplete 会先等一个启动宽限，
  // 一直报 idle 会让它误判「没跑过」而跳过回传。
  // 轮次按该会话收到的消息数计，每轮只报一次 running。
  const rounds = chatMessages.filter((item) => item.sessionId === sessionId).length;
  const seen = Number(kv.get(`polled:${sessionId}`) ?? 0);
  if (seen < rounds) {
    kv.set(`polled:${sessionId}`, String(seen + 1));
    return { sessionId, run: { running: true, status: 'running' } };
  }
  return { sessionId, run: { running: false, status: 'success' } };
});
hostHandlers.set('host.chat.listMessages', ({ sessionId }) => {
  const mine = chatMessages.filter((item) => item.sessionId === sessionId);
  const messages = [];
  mine.forEach((item, index) => {
    messages.push({ id: `u${index}`, role: 'user', content: item.text, timestamp: 1000 + index * 2 });
    messages.push({
      id: `a${index}`,
      role: 'assistant',
      content: '收到',
      timestamp: 1001 + index * 2,
      isError: false,
      isCompacted: false,
      isContextSummary: false,
      isCompactionMarker: false,
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0
    });
  });
  return { sessionId, messages, hasMore: false };
});
hostHandlers.set('host.chat.waitForRun', ({ sessionId }) => ({
  sessionId,
  timedOut: false,
  run: { running: false, status: 'success' }
}));
hostHandlers.set('host.chat.listApprovals', ({ sessionId }) => ({
  sessionId,
  tool: null,
  question: null,
  plan: null
}));
hostHandlers.set('host.chat.stop', ({ sessionId }) => ({ sessionId, accepted: true }));
hostHandlers.set('host.chat.renameSession', () => ({ ok: true }));

function writeToPlugin(message) {
  toPlugin.write(`${JSON.stringify(message)}\n`);
}

function replyToHost(id, payload) {
  writeToPlugin({ jsonrpc: '2.0', id, ...payload });
}

function invoke(handler, args = {}) {
  const id = `inv-${++invokeSeq}`;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    writeToPlugin({ jsonrpc: '2.0', id, method: 'ui.invoke', params: { handler, args } });
  });
}

let outputBuffer = '';
function handlePluginLine(line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }

  // 插件向宿主发起的调用
  if (message.method && message.id !== undefined) {
    const handler = hostHandlers.get(message.method);
    if (!handler) {
      replyToHost(message.id, { error: { code: 'METHOD_UNKNOWN', message: message.method } });
      return;
    }
    Promise.resolve(handler(message.params ?? {}))
      .then((result) => replyToHost(message.id, { result }))
      .catch((error) =>
        replyToHost(message.id, {
          error: { code: error?.code ?? 'HOST_ERROR', message: String(error?.message ?? error) }
        })
      );
    return;
  }

  // 插件回给 invoke 的结果
  if (message.id !== undefined && pending.has(String(message.id))) {
    const { resolve, reject } = pending.get(String(message.id));
    pending.delete(String(message.id));
    if (message.error) reject(new Error(message.error.message ?? 'invoke failed'));
    else resolve(message.result);
  }
}

// ── 换掉 stdin / stdout 后再加载插件 ────────────────────────
const originalStdin = process.stdin;
const originalWrite = process.stdout.write.bind(process.stdout);
// process.stdin 只有 getter，需要用 defineProperty 覆盖
Object.defineProperty(process, 'stdin', { value: toPlugin, configurable: true });

/**
 * 插件把 JSON-RPC 写到 stdout，所以加载与运行期间必须独占 stdout。
 * 但断言结果也要打出来：统一走 stderr，免得和协议混在一起。
 */
function report(text) {
  process.stderr.write(`${text}\n`);
}

process.stdout.write = (chunk, encoding, callback) => {
  outputBuffer += typeof chunk === 'string' ? chunk : String(chunk);
  let cut;
  while ((cut = outputBuffer.indexOf('\n')) >= 0) {
    const line = outputBuffer.slice(0, cut).trim();
    outputBuffer = outputBuffer.slice(cut + 1);
    if (line) handlePluginLine(line);
  }
  if (typeof callback === 'function') callback();
  return true;
};

createRequire(__filename)(entry);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const failures = [];
function check(name, condition, detail) {
  if (condition) report(`  ok   ${name}`);
  else {
    failures.push(name);
    report(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const groupEvent = (groupId, memberOpenId, content) => ({
  t: 'GROUP_AT_MESSAGE_CREATE',
  d: {
    id: `msg-${Math.random().toString(36).slice(2, 8)}`,
    group_openid: groupId,
    content,
    author: { member_openid: memberOpenId }
  }
});

const c2cEvent = (openid, content) => ({
  t: 'C2C_MESSAGE_CREATE',
  d: {
    id: `msg-${Math.random().toString(36).slice(2, 8)}`,
    content,
    author: { user_openid: openid }
  }
});

async function main() {
  await invoke('hooks.boot');
  await sleep(300);

  const ws = wsInstances[wsInstances.length - 1];
  check('通道已建立 WebSocket', Boolean(ws), `实例数 ${wsInstances.length}`);
  if (!ws) throw new Error('通道未建立，后续断言无意义');

  const status = async (id = qqAccount.id) => (await invoke('ui.status')).accounts.find(a => a.id === id);
  const account = (id, action) => invoke('ui.account', { accountId: id, action });
  const inspect = async () => (await invoke('ui.feedback.inspect')).results.find(r => r.check === 'startup')?.ok;
  check('QQ 握手前离线', !(await status()).connected && await inspect() === undefined);
  await invoke('hooks.boot');
  await sleep(20);
  check('重复启动不重建活跃连接', wsInstances.length === 1);
  ws.hello();
  await sleep(30);
  check('QQ READY 后在线', (await status()).connected);

  // 1. 默认关闭：未放行的群不回复
  sent.length = 0;
  ws.dispatch(groupEvent('GROUP-A', 'member-1', '<@!bot> 你好'));
  await sleep(500);
  check('群聊关闭时不回复', sent.length === 0, `实际发出 ${sent.length} 条`);

  // 2. 放行 GROUP-A 后应回复，且发往群接口
  await invoke('ui.saveConfig', { qqGroupsEnabled: true, qqGroupIds: 'GROUP-A' });
  sent.length = 0;
  chatMessages.length = 0;
  ws.dispatch(groupEvent('GROUP-A', 'member-1', '<@!bot> 你好'));
  await sleep(900);
  const groupReply = sent.find((item) => item.kind === 'groups');
  check('放行后群消息得到回复', Boolean(groupReply), `发出 ${sent.map((item) => item.kind).join(',')}`);
  check('回复发往群接口', groupReply?.target === 'GROUP-A', groupReply?.target);
  check(
    '@ 标记已从指令里剥掉',
    chatMessages.length > 0 && chatMessages.every((item) => !item.text.includes('<@')),
    chatMessages.map((item) => item.text).join(' | ').slice(0, 120)
  );

  // 3. 未放行的另一个群仍不回复
  sent.length = 0;
  ws.dispatch(groupEvent('GROUP-B', 'member-1', '<@!bot> 在吗'));
  await sleep(500);
  check('未放行的群不回复', sent.length === 0, `实际发出 ${sent.length} 条`);

  // 4. 私聊与两个群：会话必须各自独立（同一批次内比较，不依赖前面的记录）
  chatMessages.length = 0;
  await invoke('ui.saveConfig', { qqGroupIds: 'GROUP-A\nGROUP-C' });
  ws.dispatch(c2cEvent('owner-openid', '私聊的问题'));
  await sleep(800);
  ws.dispatch(groupEvent('GROUP-A', 'member-1', '<@!bot> A 群的问题'));
  await sleep(800);
  ws.dispatch(groupEvent('GROUP-C', 'member-1', '<@!bot> C 群的问题'));
  await sleep(900);

  const sessionOf = (keyword) =>
    chatMessages.find((item) => item.text.includes(keyword))?.sessionId ?? '';
  const privateSession = sessionOf('私聊的问题');
  const groupA = sessionOf('A 群的问题');
  const groupC = sessionOf('C 群的问题');

  check(
    '私聊与群会话不同',
    Boolean(privateSession) && privateSession !== groupA,
    `${privateSession} / ${groupA}`
  );
  check(
    '不同群之间会话不同',
    Boolean(groupA) && Boolean(groupC) && groupA !== groupC,
    `${groupA} / ${groupC}`
  );
  check(
    '群会话标题带「QQ 群」',
    createdSessions.filter((item) => item.title.includes('QQ 群')).length >= 2,
    createdSessions.map((item) => item.title).join(' | ')
  );

  // 5. 群回复不占私聊额度：额度按 msg_id 分别计，两边互不相干。
  //   用一个新白名单用户发私聊，它会拿到全新会话，不会被前面的会话队列拖住。
  await invoke('ui.saveConfig', { qqUsers: 'owner-openid, user2' });
  sent.length = 0;
  for (let i = 0; i < 4; i += 1) ws.dispatch(c2cEvent('user2', `私聊第 ${i + 1} 条`));
  await sleep(3000);
  const privateSent = sent.filter((item) => item.kind === 'users').length;
  ws.dispatch(groupEvent('GROUP-A', 'member-1', '<@!bot> 最后问一次'));
  await sleep(1500);
  check('私聊享有自己的额度', privateSent >= 1, `私聊发出 ${privateSent} 条`);
  check(
    '群回复与私聊额度隔离',
    sent.some((item) => item.kind === 'groups'),
    `全部：${JSON.stringify(sent.map((item) => item.kind))}`
  );

  // 6. 关闭群聊后名单保留
  await invoke('ui.saveConfig', { qqGroupsEnabled: false });
  const reloaded = await invoke('ui.getConfig');
  check('关闭后 enabled=false', reloaded.qqGroups.enabled === false);
  check('关闭后名单仍保留', reloaded.qqGroups.groupIds.length === 2, JSON.stringify(reloaded.qqGroups.groupIds));

  // 7. 关闭之后群里 @ 机器人不再有回复。
  //   先等一段时间：上一步私聊的回传可能还在路上，不能算到这一条上。
  await sleep(4000);
  sent.length = 0;
  ws.dispatch(groupEvent('GROUP-A', 'member-1', '<@!bot> 关了还回吗'));
  await sleep(1200);
  check(
    '关闭后不回复',
    sent.filter((item) => item.kind === 'groups').length === 0,
    `群回复 ${sent.filter((item) => item.kind === 'groups').length} 条`
  );

  ws.emit('close', { code: 1006 });
  check('自检识别 QQ 断线', await inspect() === false);
  check('QQ 断线后离线，等待自动重连', !(await status()).connected && (await status()).status === 'disconnected');
  await sleep(2200);
  const next = wsInstances.at(-1);
  check('QQ 新连接不能沿用旧会话', next !== ws && !(await status()).connected);
  next.hello();
  await sleep(30);
  ws.emit('close', { code: 1001 });
  ws.dispatch(c2cEvent('obsolete', '旧连接的消息'));
  await sleep(30);
  const restored = await status();
  check('自检反映 QQ 恢复', await inspect() === true);
  check('旧 QQ 回调不影响重连', restored.connected && restored.lastSenderId !== 'obsolete');
  next.emit('message', { data: JSON.stringify({ op: 9 }) });
  next.emit('close', { code: 1000 });
  check('拒绝鉴权后保留原因并离线', !(await status()).connected && (await status()).error.includes('鉴权失败'));
  await account(qqAccount.id, 'disconnect');
  let rejectOld;
  holdGateway = () => new Promise((_, reject) => { rejectOld = reject; });
  await account(qqAccount.id, 'connect');
  await sleep(20);
  holdGateway = null;
  await account(qqAccount.id, 'connect');
  await sleep(30);
  const current = wsInstances.at(-1);
  current.hello();
  await sleep(30);
  rejectOld(new Error('过期请求'));
  await sleep(30);
  check('旧网关请求失败不覆盖新连接', (await status()).connected && (await status()).status === 'connected');
  current.emit('error', {});
  check('QQ 仅收到 error 也能退出在线状态', !(await status()).connected);
  await account(qqAccount.id, 'disconnect');
  const total = wsInstances.length;

  const wx = 'wx-test';
  await account(wx, 'connect');
  check('微信首轮请求未返回不算在线', (await status(wx)).running && !(await status(wx)).connected);
  polls[0].reject(new DOMException('timeout', 'AbortError'));
  await sleep(20);
  check('微信长轮询超时不算登录成功', !(await status(wx)).connected);
  polls[1].reply({ ret: 0, msgs: [] });
  await sleep(20);
  check('微信首次有效响应后在线', (await status(wx)).connected);
  polls[2].reply({ errcode: -1, errmsg: 'private' });
  await sleep(20);
  const failed = await status(wx);
  check('自检识别微信轮询失败', await inspect() === false);
  check('微信临时失败保留凭证并离线', !failed.connected && failed.hasCredential && !failed.error.includes('private'));
  await sleep(2200);
  polls[3].reply({ ret: 0 });
  await sleep(20);
  check('微信重试成功后在线，QQ 手动断开不再重连', (await status(wx)).connected && wsInstances.length === total);
  await account(wx, 'connect');
  check('微信换连接时已取消旧轮询', polls[4].signal.aborted);
  polls[5].reply({ ret: 0 });
  polls[4].reply({ errcode: -14 });
  await sleep(30);
  check('旧轮询的失效事件不清除新凭证', (await status(wx)).connected && (await status(wx)).hasCredential);
  polls[6].reply({ errcode: -14 });
  await sleep(30);
  const expired = await status(wx);
  check('当前微信凭证失效后停止并提示重扫', !expired.connected && !expired.running && !expired.hasCredential && expired.error.includes('扫码'));

  report(failures.length === 0 ? '\n全部通过' : `\n失败 ${failures.length} 项：${failures.join('、')}`);
  process.exit(failures.length === 0 ? 0 : 1);
}

main().catch((error) => {
  report(String(error?.stack ?? error));
  Object.defineProperty(process, 'stdin', { value: originalStdin, configurable: true });
  process.exit(1);
});
