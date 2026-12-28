'use strict';

/**
 * 端到端测试：以 JSON-RPC 驱动真实的 dist/main.js，模拟宿主接口。
 *
 * 覆盖重构后的关键行为：
 * - 启动与浮层创建、设置推送、素材清单下发
 * - 点击 / 互动 / 睡眠 / 隐藏的状态流转
 * - AI 运行 hooks 驱动的工作动画与心情、通知
 * - 素材分片推送（扩充动画的页面侧加载路径）
 * - 旧配置迁移（顶层 bubbleDurationMs / idleWhisper 等）
 * - 已移除的音乐 handler 必须不存在
 */

const { spawn } = require('node:child_process');
const path = require('node:path');

const entry = path.join(__dirname, '..', 'dist/main.js');
const child = spawn(process.execPath, [entry], { stdio: ['pipe', 'pipe', 'pipe'] });

let invokeSeq = 0;
let buffer = '';
const pending = new Map();
const hostHandlers = new Map();
const calls = [];
const files = new Map();
const ttsCalls = [];

/** 一份旧格式配置，用来验证迁移逻辑。 */
files.set(
  'data://config.json',
  JSON.stringify({
    petName: '测试桌宠',
    persona: '测试人设',
    pet: { enabled: true, autoStart: true, size: 200 },
    bubbleDurationMs: 8000,
    idleWhisper: true,
    whisperIntervalMinutes: 40,
    workStatusEnabled: true
  })
);

function send(message) {
  child.stdin.write(JSON.stringify(message) + '\n');
}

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
hostHandlers.set('host.fs.writeBinary', async (params) => {
  files.set(String(params.path), String(params.base64));
  return { ok: true };
});
hostHandlers.set('host.fs.readBinary', async (params) => ({
  base64: files.get(String(params.path)) || '',
  size: 0
}));
hostHandlers.set('host.fs.mkdir', async () => ({ ok: true }));
hostHandlers.set('host.fs.delete', async (params) => {
  files.delete(String(params.path));
  return { ok: true };
});
hostHandlers.set('host.fs.list', async (params) => {
  const prefix = String(params.path) + '/';
  const entries = [...files.keys()]
    .filter((key) => key.startsWith(prefix))
    .map((key) => ({ name: key.slice(prefix.length), isDir: false, size: 100 }));
  return { entries };
});
hostHandlers.set('host.fs.stat', async (params) => ({ exists: files.has(String(params.path)), isDir: false, size: 0 }));
let overlayAlive = true;
let playbackFailure = '';
/** 模拟宿主已存在的 surface 窗口；初始主窗口就绪，确保旧测试行为。 */
const windowsAlive = new Set(['pet']);
hostHandlers.set('host.overlay.create', async (params) => {
  calls.push({ created: params });
  const surface = String(params.surface || 'pet');
  const overlayId = `wxichen.dsh-pet:${surface}`;
  // 模拟宿主行为：同名 surface 已有窗口时直接复用，忽略传入宽高。
  if (overlayAlive && windowsAlive.has(surface)) return { overlayId, width: 240, height: 300 };
  overlayAlive = true;
  windowsAlive.add(surface);
  return { overlayId, width: params.width, height: params.height };
});
hostHandlers.set('host.overlay.postMessage', async (params) => {
  // 模拟宿主销毁窗口后继续投递：返回 OVERLAY_NOT_FOUND
  if (!overlayAlive) {
    const error = new Error('overlay not found');
    error.code = 'OVERLAY_NOT_FOUND';
    throw error;
  }
  const target = String(params.overlayId || '');
  calls.push({ overlay: params.payload, overlayId: target });
  if (['pet.play', 'pet.speech'].includes(params.payload?.type) && params.payload.requestId) {
    setImmediate(() => void invokeHandler('overlay.message', {
      overlayId: target,
      payload: { type: 'pet.playback', requestId: params.payload.requestId, ok: !playbackFailure, reason: playbackFailure }
    }));
  }
  if (params.payload?.type==='pet.speech') setImmediate(()=>void invokeHandler('overlay.message',{
    overlayId:target,payload:{type:'pet.speechEnd',id:params.payload.id}
  }));
  // 模拟真实页面：收到 pet.ping 立刻回 pet.pong。
  // 进程靠这个回应判断窗口是否真的存活——只测「投递不报错」无法区分
  // 「窗口还在」与「宿主接受了投递但窗口已销毁」。
  if (params.payload && params.payload.type === 'pet.ping') {
    setImmediate(() => {
      void invokeHandler('overlay.message', {
        overlayId: target || 'wxichen.dsh-pet:pet',
        payload: { type: 'pet.pong' }
      });
    });
  }
  return { ok: true };
});
hostHandlers.set('host.overlay.update', async (params) => {
  calls.push({ updated: params });
  return { ok: true };
});
hostHandlers.set('host.overlay.close', async (params) => {
  calls.push({ closed: params });
  const id = String(params.overlayId || '');
  const surface = id.split(':').pop() || 'pet';
  windowsAlive.delete(surface);
  if (surface === 'pet') overlayAlive = true;
  return { ok: true };
});

// MCP 语音：返回一段可解码的 base64（RIFF 头 + 少量负载）。
const FAKE_WAV_BASE64 = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.alloc(4), Buffer.from('WAVE'), Buffer.alloc(56, 7)
]).toString('base64');
hostHandlers.set('host.tools.execute', async (params) => {
  calls.push({ toolExec: params });
  return {
    status: 'success',
    data: { content: [{ type: 'text', text: '已合成 wav 音频：\n' + FAKE_WAV_BASE64 }] }
  };
});
hostHandlers.set('host.notify', async (params) => {
  calls.push({ notify: params });
  return { ok: true };
});
hostHandlers.set('host.tip', async () => ({ ok: true }));
hostHandlers.set('host.app.isForeground', async () => ({ foreground: true }));
hostHandlers.set('host.model.listProviders', async () => ({
  providers: [
    {
      id: 'fake',
      name: 'Fake',
      type: 'openai',
      enabled: true,
      hasKey: true,
      isPlugin: false,
      isDefault: true,
      defaultModel: 'fake-chat'
    }
  ]
}));
hostHandlers.set('host.model.listModels', async () => ({
  models: [{ id: 'fake-chat', displayName: 'Fake Chat', modelType: 'chat' }]
}));
hostHandlers.set('host.model.create', async () => ({ handle: { id: 'h1' } }));
hostHandlers.set('host.model.start', async (params) => {
  calls.push({ prompt: JSON.stringify(params.messages ?? '') });
  return { streamId: 's1' };
});
hostHandlers.set('host.model.read', async () => ({
  cursor: 1,
  done: true,
  status: 'success',
  final: { content: '模型生成的一句台词。' }
}));
hostHandlers.set('host.model.close', async () => ({ ok: true }));
const secrets = new Map();
hostHandlers.set('host.secrets.get', async ({ key }) => ({ value: secrets.get(key) }));
hostHandlers.set('host.secrets.set', async ({ key, value }) => { secrets.set(key, value); return { ok: true }; });
hostHandlers.set('host.secrets.delete', async ({ key }) => { secrets.delete(key); return { ok: true }; });
hostHandlers.set('host.http.request', async (params) => {
  // TTS：返回一小段音频字节
  if (String(params.url).includes('/audio/speech')) {
    ttsCalls.push({ url: params.url, body: params.body });
    return {
      status: 200,
      headers: { 'content-type': 'audio/mpeg' },
      body: Buffer.from([0xff, 0xfb, 0x90, 0x64]).toString('base64')
    };
  }
  return { status: 200, headers: {}, body: '{}' };
});
hostHandlers.set('host.log', async () => ({ ok: true }));
hostHandlers.set('host.bash', async () => ({ output: '', exitCode: 0, truncated: false }));

child.stdout.setEncoding('utf8');
child.stdout.on('data', (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      continue;
    }

    // 插件请求宿主
    if (message.method && message.id !== undefined) {
      const handler = hostHandlers.get(message.method);
      if (!handler) {
        send({
          jsonrpc: '2.0',
          id: message.id,
          error: { code: 'METHOD_UNKNOWN', message: message.method }
        });
        continue;
      }
      Promise.resolve(handler(message.params || {}))
        .then((result) => send({ jsonrpc: '2.0', id: message.id, result }))
        .catch((error) =>
          send({
            jsonrpc: '2.0',
            id: message.id,
            error: { code: error.code || 'HOST_ERROR', message: error.message }
          })
        );
      continue;
    }

    if (message.method === 'plugin.event') {
      calls.push({ event: message.params && message.params.name });
      continue;
    }

    if (message.id !== undefined) {
      const waiter = pending.get(String(message.id));
      if (!waiter) continue;
      pending.delete(String(message.id));
      if (message.error) {
        const error = new Error(message.error.message);
        error.code = message.error.code;
        waiter.reject(error);
      } else {
        waiter.resolve(message.result === undefined ? null : message.result);
      }
    }
  }
});

child.stderr.setEncoding('utf8');
child.stderr.on('data', (chunk) => process.stderr.write(chunk));

function invokeHandler(name, args) {
  const id = 'invoke-' + ++invokeSeq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    const method = name.startsWith('ui.') ? 'ui.invoke' : 'tool.invoke';
    send({ jsonrpc: '2.0', id, method, params: { handler: name, args: args || {} } });
  });
}

async function expectReject(name, args) {
  try {
    await invokeHandler(name, args);
    return false;
  } catch {
    return true;
  }
}

function waitFor(predicate, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer);
        resolve(true);
        return;
      }
      if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        resolve(false);
      }
    }, 40);
  });
}

function lastState() {
  for (let i = calls.length - 1; i >= 0; i -= 1) {
    const item = calls[i];
    if (item.overlay && item.overlay.type === 'pet.state') return item.overlay;
  }
  return null;
}

function workStatuses() {
  return calls.filter((item) => item.overlay && item.overlay.type === 'pet.workstatus');
}

async function run() {
  const failures = [];
  const check = (condition, message) => {
    if (!condition) failures.push(message);
  };

  const savedConfig = files.get('data://config.json');
  files.set('data://config.json', '{');
  const cold = await invokeHandler('hooks.boot');
  check(!cold.ok, '配置不可读时不应按默认值启动');
  const unread = await invokeHandler('ui.pet.state');
  check(unread.ready === false && !unread.settings, '读取失败时不应返回可编辑的默认配置');
  check(!calls.some((item) => item.created), '尚未读到配置时不应按默认值创建浮层');
  const invalid = await invokeHandler('ui.settings.get');
  check(!invalid.ready && !invalid.settings, '损坏的配置不应让设置页拿到默认值');
  const originalConfig = JSON.parse(savedConfig);
  originalConfig.voice = { tts: { provider: 'openai', hasKey: true } };
  files.set('data://config.json', JSON.stringify(originalConfig));
  let releaseSecret;
  const readSecret = hostHandlers.get('host.secrets.get');
  hostHandlers.set('host.secrets.get', async (params) => {
    await new Promise((resolve) => { releaseSecret = resolve; });
    return readSecret(params);
  });

  files.set('data://state.json', JSON.stringify({mood:63, sleeping:false, runActive:true}));
  const gemini = require('../assets/roles.json').roles.find(r=>r.id==='gemini');
  const previewData = 'YWJj'.repeat(70000);
  for (const name of gemini.assets) files.set(`data://assets/gemini--${name}.webm`, previewData);
  const extra = require('../assets/catalog.json').items.find((item) => !item.core).name;
  files.set(`data://assets/${extra}.webm`, 'Zml4dHVyZQ==');
  const listAssets = hostHandlers.get('host.fs.list');
  let releaseAssets;
  hostHandlers.set('host.fs.list', async (params) => {
    await new Promise((resolve) => { releaseAssets = resolve; });
    return listAssets(params);
  });
  const starting = invokeHandler('hooks.boot');
  check(await waitFor(() => Boolean(releaseAssets && releaseSecret)), '素材和语音检查没有并行启动');
  let initialSettings;
  const opening = invokeHandler('ui.settings.get').then((result) => { initialSettings = result; });
  const openedEarly = await waitFor(() => Boolean(initialSettings), 800);
  check(await waitFor(() => calls.some((item) => item.created), 800), '建窗被素材扫描或语音检查阻塞');
  check(!calls.some((item) => item.overlay), '页面报到前不应广播初始化数据');
  const sendPet = (surface, type, batch) => invokeHandler('overlay.message', {
    overlayId: `wxichen.dsh-pet:${surface}`, payload: { type, batch }
  });
  const firstReady = sendPet('pet', 'pet.ready');
  releaseAssets?.();
  check(await waitFor(() => calls.some((item) => item.overlay?.type === 'pet.init'), 800), '首帧数据被语音检查阻塞');
  releaseSecret?.();
  hostHandlers.set('host.secrets.get', readSecret);
  hostHandlers.set('host.fs.list', listAssets);
  await opening;
  check(openedEarly && initialSettings.ready && initialSettings.settings.petName === '测试桌宠', '素材目录或语音服务响应慢，阻塞了配置读取');
  check(!initialSettings.settings.voice.tts.hasKey, '密钥未确认时不能使用旧标志');
  const boot = await starting;
  check(boot && boot.ok === true, 'hooks.boot 未成功');

  check((await firstReady).ok, 'overlay pet.ready 失败');
  const initial = calls.filter((item) => item.overlay?.type === 'pet.init');
  const snapshot = initial[0]?.overlay;
  check(initial.length === 1 && snapshot.surface === 'pet' && snapshot.revealBatch === 0, '单窗应只接收一次初始化且不等待其它窗口');
  check(snapshot?.settings?.petName === '测试桌宠' && snapshot.state?.mood >= 0, '首帧快照缺少设置或状态');
  check(snapshot?.role?.downloaded?.includes(extra), '首帧快照未包含已安装素材');
  check(snapshot.state.mood === 63 && !snapshot.state.runActive, '旧心情或工作状态迁移错误');
  const previewName = `gemini--${gemini.animations.idle[0]}`;
  const part1 = await invokeHandler('ui.pet.preview',{name:previewName,index:0});
  const part2 = await invokeHandler('ui.pet.preview',{name:previewName,index:1});
  check(part1.more && !part2.more && part1.data+part2.data === previewData, '角色预览分片内容错误');

  // 旧配置迁移：顶层 bubbleDurationMs / idleWhisper 应搬进新分组
  const stateResult = await invokeHandler('ui.pet.state');
  check(stateResult.ready === true && Boolean(stateResult.settings), '配置重试后 ui.pet.state 应就绪');
  const settings = stateResult.settings;
  check(settings.petName === '测试桌宠', '配置未读取');
  check(settings.behavior.idleWhisper === true, '旧 idleWhisper 未迁移');
  check(settings.behavior.whisperIntervalMinutes === 40, '旧碎碎念间隔未迁移');
  check(typeof settings.pet.size === 'number' && settings.pet.size > 0, 'size 无效');
  check(settings.pet.snap === true, '新字段 snap 默认值缺失');

  await sendPet('pet', 'pet.hello');
  check(calls.filter((item) => item.overlay?.type === 'pet.init').length === 2, '重试未补发快照');

  // 点击：不该抛错，且心情 +1
  const moodBefore = (await invokeHandler('ui.pet.state')).state.mood;
  const tap = await invokeHandler('overlay.message', {
    overlayId: 'wxichen.dsh-pet:pet',
    payload: { type: 'pet.tap' }
  });
  check(tap && tap.ok === true, 'overlay pet.tap 失败');
  const moodAfter = (await invokeHandler('ui.pet.state')).state.mood;
  check(moodAfter >= moodBefore, '点击后心情下降');

  // 互动：摸头提升心情并给出台词
  const patted = await invokeHandler('tools.interact', { kind: 'headpat' });
  check(patted && patted.ok === true, 'tools.interact 失败');
  check(typeof patted.text === 'string' && patted.text.length > 0, '互动没有返回台词');
  check(patted.mood >= moodAfter, '摸头未提升心情');

  const unknown = await invokeHandler('overlay.message', {
    overlayId: 'wxichen.dsh-pet:pet',
    payload: { type: 'pet.interact', kind: 'nope' }
  });
  check(unknown && unknown.ok === false, '未知互动未返回失败');

  // 睡眠：睡着后普通互动被拒
  const slept = await invokeHandler('tools.sleep', { action: 'sleep' });
  check(slept && slept.sleeping === true, 'tools.sleep sleep 失败');
  const interactWhileSleeping = await expectReject('tools.interact', { kind: 'headpat' });
  check(interactWhileSleeping, '睡眠中互动没有被拒绝');
  const beforeSleepWork = calls.length;
  await invokeHandler('hooks.runStarted', { runId: 'sleeping' });
  await invokeHandler('hooks.runFinished', { runId: 'sleeping', status: 'success' });
  check(!calls.slice(beforeSleepWork).some((item) => item.overlay?.type === 'pet.workstatus' || item.notify || item.prompt), '睡眠期间仍有工作提示');
  const woke = await invokeHandler('tools.sleep', { action: 'wake' });
  check(woke && woke.sleeping === false, 'tools.sleep wake 失败');

  // 运行 hooks
  const runStart = await invokeHandler('hooks.runStarted', { sessionId: 's1' });
  check(runStart && runStart.ok === true, 'hooks.runStarted 失败');
  const thinking = await waitFor(() => {
    const last = lastState();
    return last && last.state && last.state.lastAnimation === '工作状态-思考冒泡';
  });
  check(thinking, '运行开始未切到思考动画');

  await invokeHandler('hooks.toolStarted', { sessionId: 's1', callId: 'c1', toolName: 'readFile' });
  // 工具名要进状态文字，使用者才知道当前在跑什么。
  const toolText = await waitFor(() =>
    workStatuses().some((item) => String(item.overlay.text).includes('readFile'))
  );
  check(toolText, '工具开始时未推送带工具名的状态文字');
  await invokeHandler('hooks.toolStarted', { sessionId: 's1', callId: 'c2', toolName: 'writeFile' });
  const busy = await waitFor(() => {
    const last = lastState();
    return last && last.state && last.state.lastAnimation === '工作状态-忙碌点按';
  });
  check(busy, '并发工具时未切到忙碌动画');

  await invokeHandler('hooks.toolFinished', { sessionId: 's1', callId: 'c2', toolName: 'writeFile', status: 'success' });
  await invokeHandler('hooks.toolFinished', { sessionId: 's1', callId: 'c1', toolName: 'readFile', status: 'error' });
  const errored = await waitFor(() => {
    const last = lastState();
    return last && last.state && last.state.lastAnimation === '工作状态-垂头叹气冒汗';
  });
  check(errored, '工具失败时未切到出错动画');

  const runFinish = await invokeHandler('hooks.runFinished', { sessionId: 's1', status: 'success' });
  check(runFinish && runFinish.ok === true, 'hooks.runFinished 失败');
  // 结束文案必须带 finished 标记，页面据此敲一下提示音。
  const finishedText = workStatuses().find((item) => item.overlay.finished === true);
  check(Boolean(finishedText), '工作结束未推送带 finished 标记的状态文字');
  check(/用时 \d+ 秒/.test(finishedText?.overlay.text), '默认完成文案缺少耗时');
  const notified = await waitFor(() => calls.some((item) => item.notify));
  check(notified, 'run.finished 未发通知');
  const celebrated = await waitFor(() => {
    const last = lastState();
    return last && last.state && last.state.lastAnimation === '工作状态-雀跃庆祝';
  });
  check(celebrated, '成功结束未切到庆祝动画');

  const beforeBatch = calls.length;
  await invokeHandler('hooks.runStarted', { runId: 'first' });
  await invokeHandler('hooks.runStarted', { runId: 'second' });
  await invokeHandler('hooks.runFinished', { runId: 'first', status: 'error' });
  await invokeHandler('hooks.runFinished', { runId: 'second', status: 'success' });
  const batchNotices = calls.slice(beforeBatch).filter(c => c.notify);
  check(lastState().outcome === 'error' && batchNotices.length === 1 && batchNotices[0].notify.body.includes('1 成功 · 1 失败'), '未汇总先失败的任务');

  // 失败的一轮不应庆祝
  await invokeHandler('hooks.runStarted', { sessionId: 's2' });
  const cancelled = await invokeHandler('hooks.runFinished', { sessionId: 's2', status: 'cancelled' });
  check(cancelled && cancelled.ok === true, '取消的一轮处理失败');

  check(lastState().outcome === 'cancelled', '取消未下发真实结果');
  const firstBond = (await invokeHandler('ui.pet.progress')).state.bonds.default;
  check(firstBond.tasks === 2 && firstBond.interactions === 2 && firstBond.days === 1, '并发、取消或睡眠记账异常');
  await invokeHandler('hooks.runStarted', { runId: 'a' });
  await invokeHandler('hooks.toolStarted', { runId: 'a', callId: '1', toolName: 'readFile' });
  await invokeHandler('hooks.toolStarted', { runId: 'a', callId: '1', toolName: 'readFile' });
  await invokeHandler('hooks.runStarted', { runId: 'b' });
  await invokeHandler('hooks.toolStarted', { runId: 'b', callId: '1', toolName: 'editFile' });
  check(lastState().state.toolsActive === 2, '同名调用跨运行相互覆盖');
  await invokeHandler('hooks.runFinished', { runId: 'a', status: 'success' });
  check(lastState().state.runActive && lastState().state.toolsActive === 1, '并行运行提前结束');
  await invokeHandler('hooks.toolFinished', { runId: 'b', callId: '1', status: 'success' });
  check(lastState().state.runActive && lastState().state.toolsActive === 0, '工具完成未通知浮层');
  await invokeHandler('hooks.runFinished', { runId: 'b', status: 'error' });
  check(lastState().outcome === 'error', '失败结果丢失');
  await invokeHandler('hooks.toolStarted', { runId: 'a', callId: 'late' });
  check(!lastState().state.runActive, '迟到的工具事件重启了已完成任务');
  check(!calls.some((item) => item.prompt), '未配置语音仍消耗模型额度');
  check(await expectReject('tools.say', { text: '你好' }), '未配置语音不能报告朗读成功');
  const animation = '点击回应-开心跃动';
  const played = await invokeHandler('tools.play', { animation });
  check(played.ok && calls.some((item) => item.overlay?.type === 'pet.play' && item.overlay.name === animation && item.overlay.requestId), '点播未发带回执的播放命令');
  playbackFailure = '解码失败';
  check(await expectReject('tools.play', { animation }), '播放器拒绝却报告成功');
  playbackFailure = '';

  // 动画清单
  const list = await invokeHandler('tools.listAnimations', { category: 'click' });
  check(Array.isArray(list.animations), 'tools.listAnimations 未返回数组');
  check(list.animations.length >= 1, '点击动画列表为空');

  // 素材分片：写入一个假素材后，页面按名请求应拿到 base64
  files.set('data://assets/写代码.webm', Buffer.from('fake-webm-bytes').toString('base64'));
  const asset = await invokeHandler('overlay.message', {
    overlayId: 'wxichen.dsh-pet:pet',
    payload: { type: 'asset.request', name: '写代码' }
  });
  check(asset && asset.ok === true, 'asset.request 失败');
  const chunk = await waitFor(() =>
    calls.some((item) => item.overlay && item.overlay.type === 'pet.assetChunk' && item.overlay.name === '写代码')
  );
  check(chunk, '未推送素材分片');

  // 素材名非法时拒绝
  const badAsset = await invokeHandler('overlay.message', {
    overlayId: 'wxichen.dsh-pet:pet',
    payload: { type: 'asset.request', name: '../../etc/passwd' }
  });
  check(badAsset && badAsset.ok === false, '非法素材名未被拒绝');

  const deleteFile = hostHandlers.get('host.fs.delete');
  hostHandlers.set('host.fs.delete', async () => ({ ok: false }));
  check(!(await invokeHandler('ui.pet.deleteAsset', { name: extra })).ok, '素材删除失败未报告');
  check((await invokeHandler('ui.assets.downloaded')).names.includes(extra), '素材删除失败却被移出安装列表');
  hostHandlers.set('host.fs.delete', deleteFile);
  check((await invokeHandler('ui.pet.deleteAsset', { name: extra })).ok, '素材删除未成功');
  check(await expectReject('tools.play', { animation: extra }), '素材删除后仍能点播');
  await invokeHandler('ui.settings.save', { settings: { ...settings, behavior: { ...settings.behavior, disabledAnimations: [animation] } } });
  check(await expectReject('tools.play', { animation }), '禁用动作仍可点播');

  // 设置保存：改名后应落盘并回推
  const saved = await invokeHandler('ui.settings.save', {
    settings: { ...settings, petName: '保存后的桌宠', pet: { ...settings.pet, size: 96 } }
  });
  check(saved && saved.settings && saved.settings.petName === '保存后的桌宠', '配置保存失败');
  check(saved.settings.pet.size === 96, '尺寸未保存');
  check(
    files.has('data://config.json') && String(files.get('data://config.json')).includes('保存后的桌宠'),
    '保存内容未写入 data://config.json'
  );

  // 模拟保存新配置尚未写完时用户关闭窗口。
  const writeConfig = hostHandlers.get('host.fs.write');
  let finishWrite;
  hostHandlers.set('host.fs.write', async (params) => {
    if (params.path === 'data://config.json' && !finishWrite) await new Promise((resolve) => { finishWrite = resolve; });
    return writeConfig(params);
  });
  const savingName = invokeHandler('ui.settings.save', { settings: { ...settings, petName: '并发保存' } });
  check(await waitFor(() => Boolean(finishWrite)), '没有收到延迟写入');
  const hiding = invokeHandler('ui.pet.hide');
  await invokeHandler('ui.settings.get');
  finishWrite?.();
  const [, hidden] = await Promise.all([savingName, hiding]);
  hostHandlers.set('host.fs.write', writeConfig);
  check(hidden.settings.petName === '并发保存' && JSON.parse(files.get('data://config.json')).petName === '并发保存', '隐藏窗口覆盖了先前的并发保存');
  check(hidden && hidden.overlayOpen === false, 'ui.pet.hide 未关闭浮层');
  check(hidden.settings.pet.enabled === false, '隐藏未关闭启用开关');
  const closed = await waitFor(() => calls.some((item) => item.created));
  check(closed, '浮层创建流程异常');

  // 模拟系统回收了窗口：进程里的 id 还在，但窗口已不存在
  overlayAlive = false;
  const beforePassive = calls.length;
  await invokeHandler('ui.workstatus.previewEnd');
  check(!calls.slice(beforePassive).some((item) => item.created), '结束预览重新唤起已关闭的桌宠');
  const recreated = await invokeHandler('ui.settings.save', {
    settings: { ...settings, petName: '重建测试' }
  });
  check(recreated && recreated.overlayOpen === true, '窗口失效后保存设置没有重建浮层');
  const createdAgain = await waitFor(
    () => calls.filter((item) => item.created).length >= 2,
    3000
  );
  check(createdAgain, '未重新调用 overlay.create');

  // 再次显示应重新创建
  const shown = await invokeHandler('ui.pet.show');
  check(shown && shown.settings.pet.enabled === true, 'ui.pet.show 未恢复启用');
  check(shown.overlayOpen === true, 'ui.pet.show 未重新创建浮层');

  // 播放未知动画应报错
  const missingPlay = await expectReject('tools.play', { animation: '不存在的动画' });
  check(missingPlay, '播放未知动画未报错');

  // 已移除的音乐能力必须不存在
  const musicHandlers = [
    'ui.music.search',
    'ui.music.account',
    'ui.music.qr',
    'ui.music.favorites',
    'tools.sing',
    'tools.searchMusic',
    'tools.musicAccount',
    'ui.pet.sing'
  ];
  for (const handler of musicHandlers) {
    const missing = await expectReject(handler, {});
    check(missing, `已移除的音乐 handler 仍存在：${handler}`);
  }

  const tts = { ...settings.voice.tts, provider: 'custom', baseUrl: 'https://a.example/v1' };
  secrets.set('tts.apiKey', 'unscoped-fixture');
  check(!(await invokeHandler('ui.tts.state', { tts })).hasKey, '旧版全局密钥被错误继承');
  await invokeHandler('ui.tts.saveKey', { tts, apiKey: 'fixture' });
  check((await invokeHandler('ui.tts.state', { tts: { ...tts, baseUrl: 'https://A.example:443/v1/' } })).hasKey, '地址规范化不一致');
  check(await expectReject('ui.tts.saveKey', { tts: { ...tts, baseUrl: 'http://a.example/v1' }, apiKey: 'fixture' }), '允许远程明文服务');
  check((await invokeHandler('ui.tts.state', { tts })).hasKey, 'TTS 密钥未生效');
  check(!(await invokeHandler('ui.tts.state', { tts: { ...tts, baseUrl: 'https://b.example/v1' } })).hasKey, '不同站点共用密钥');
  check(!(await invokeHandler('ui.tts.state', { tts: { ...tts, provider: 'openai' } })).hasKey, '不同类型共用密钥');
  const preview = await invokeHandler('ui.tts.preview', { text: '测试朗读' });
  check(preview && !preview.ok, '未启用时应拒绝试听');

  // MCP 语音：把来源改成 mcp 后，合成应走 host.tools.execute。
  const beforeMcp = calls.filter((item) => item.toolExec).length;
  const mcpSettings = JSON.parse(JSON.stringify(settings));
  mcpSettings.voice.tts = {
    ...mcpSettings.voice.tts,
    provider: 'mcp',
    mcpTool: 'speak',
    mcpVoice: 'alloy'
  };
  await invokeHandler('ui.settings.save', { settings: mcpSettings });
  const mcpPreview = await invokeHandler('ui.tts.preview', { text: 'MCP 测试' });
  check(mcpPreview && mcpPreview.ok === true, 'MCP 语音试听失败：' + (mcpPreview && mcpPreview.reason));
  const mcpCall = calls.filter((item) => item.toolExec)[beforeMcp];
  check(Boolean(mcpCall), 'MCP 语音未调用 host.tools.execute');
  check(mcpCall && mcpCall.toolExec.name === 'speak', 'MCP 语音未使用配置的工具名');
  check(
    mcpCall && mcpCall.toolExec.arguments && mcpCall.toolExec.arguments.input === 'MCP 测试',
    'MCP 语音未按 input 传文本'
  );

  const said = await invokeHandler('tools.say', { text: '你好，AiCode' });
  check(said.ok && said.text === '你好，AiCode', '未返回指定台词');
  check(calls.some((item) => item.toolExec?.arguments.input === said.text), '未将指定文本交给 MCP');
  check(calls.some((item) => item.overlay?.type === 'pet.speech' && item.overlay.requestId && item.overlay.audio.url.endsWith(FAKE_WAV_BASE64)), '音频缺失回执或末尾字节丢失');
  playbackFailure = '播放受限';
  check(!(await invokeHandler('ui.tts.preview')).ok, '播放失败时试听不能报告成功');
  playbackFailure = '';
  const execute = hostHandlers.get('host.tools.execute');
  const structured = (mimeType) => ({ status: 'success', data: { content: [{ type: 'audio', mimeType, data: FAKE_WAV_BASE64 }] } });
  hostHandlers.set('host.tools.execute', async () => structured('audio/wav'));
  check((await invokeHandler('ui.tts.preview')).ok, '结构化音频无法解析');
  hostHandlers.set('host.tools.execute', async () => structured('audio/ogg'));
  check(!(await invokeHandler('ui.tts.preview')).ok, '音频格式冲突未拒绝');
  hostHandlers.set('host.tools.execute', async () => ({ ...structured('audio/wav'), truncated: true }));
  check(!(await invokeHandler('ui.tts.preview')).ok, '截断的音频未拒绝');
  hostHandlers.set('host.tools.execute', execute);
  check((await invokeHandler('ui.tts.preview', { tts: { ...mcpSettings.voice.tts, mcpTool: 'draft' } })).ok, '草稿试听失败');
  check(calls.filter(item => item.toolExec).at(-1).toolExec.name === 'draft', '试听未使用当前草稿');
  check((await invokeHandler('ui.settings.get')).settings.voice.tts.mcpTool === 'speak', '试听覆盖了原有设置');
  const oldWrite = hostHandlers.get('host.fs.write');
  hostHandlers.set('host.fs.write', async () => { throw new Error('只读'); });
  check(await expectReject('ui.settings.save', { settings: { ...settings, petName: '写入失败' } }), '写入失败未报错');
  hostHandlers.set('host.fs.write', oldWrite);
  check((await invokeHandler('ui.settings.get')).settings.petName !== '写入失败', '写入失败污染内存设置');

  // 工作状态文字可自定义：{tool} 要替换成工具名。
  const customSettings = JSON.parse(JSON.stringify(settings));
  customSettings.voice.tts.provider = 'openai';
  customSettings.workStatus = {
    ...customSettings.workStatus,
    textEnabled: true,
    texts: { thinking: '想想想', tool: '调用 {tool}', toolError: '', done: '好啦', failed: '' }
  };
  await invokeHandler('ui.settings.save', { settings: customSettings });
  await invokeHandler('hooks.runStarted', { sessionId: 's3' });
  await invokeHandler('hooks.toolStarted', { sessionId: 's3', callId: 'c9', toolName: 'grep' });
  const customToolText = workStatuses().some((item) => item.overlay.text === '调用 grep');
  check(customToolText, '自定义文案未生效或 {tool} 未替换');
  const customThink = workStatuses().some((item) => item.overlay.text === '想想想');
  check(customThink, '自定义思考文案未生效');
  await invokeHandler('hooks.runFinished', { sessionId: 's3', status: 'success' });
  const customDone = workStatuses().some((item) => item.overlay.text === '好啦');
  check(customDone, '自定义完成文案未生效');
  await invokeHandler('hooks.runStarted',{runId:'custom-read'});
  await invokeHandler('hooks.toolStarted',{runId:'custom-read',callId:'r',toolName:'readFile'});
  const literal = workStatuses().at(-1).overlay;
  check(literal.text === '调用 readFile' && !literal.clock, '自定义工具文字被详情或时钟覆盖');
  await invokeHandler('hooks.runFinished',{runId:'custom-read',status:'cancelled'});

  // 恢复默认
  const reset = await invokeHandler('ui.settings.reset');
  check(reset && reset.settings && reset.settings.petName !== '保存后的桌宠', '恢复默认失败');

  // 预览接口只推临时值，不能落盘、也不能改进程内存里的设置。
  const beforePreview = String(files.get('data://config.json') || '');
  const previewRes = await invokeHandler('ui.workstatus.preview', {
    textPosition: 25,
    textSize: 16,
    outline: 0,
    shadow: 90
  });
  check(previewRes && previewRes.ok === true, '预览接口失败');
  const previewMsg = calls.filter((item) => item.overlay && item.overlay.type === 'pet.workstatus.preview').pop();
  check(Boolean(previewMsg), '预览未推送到浮层');
  check(
    previewMsg && previewMsg.overlay.textPosition === 25 && previewMsg.overlay.outline === 0,
    '预览参数未原样送达'
  );
  check(
    String(files.get('data://config.json') || '') === beforePreview,
    '预览不应写入配置文件'
  );
  const afterPreviewState = await invokeHandler('ui.settings.get');
  check(
    afterPreviewState && afterPreviewState.settings.workStatus.textPosition !== 25,
    '预览不应改进程内存里的设置'
  );

  // 插件被替换安装：宿主已按上一版尺寸重建了窗口，只派发 plugin.installed。
  // 这里要求用 update 把尺寸改回来，而不是关掉重建（那要重载整个 WebView）。
  overlayAlive = true;
  const createdBefore = calls.filter((item) => item.created).length;
  const installed = await invokeHandler('hooks.installed');
  check(installed && installed.ok === true, 'hooks.installed 失败');
  const resized = await waitFor(() => calls.some((item) => item.updated), 3000);
  check(resized, 'hooks.installed 没用 overlay.update 校正尺寸');
  const detail = calls.find((item) => item.updated)?.updated;
  check(detail && detail.overlayId === 'wxichen.dsh-pet:pet', 'update 未指定已有窗口');
  const rebuiltCount = calls.filter((item) => item.created).length - createdBefore;
  check(rebuiltCount === 0, 'hooks.installed 重建了窗口，应复用旧窗口只改尺寸');

  // 多角色多窗口：槽位 1 设为 gemini 后，应创建第二个窗口（surface=pet2），
  // 并向该窗口推送它自己的角色数据（roleId=gemini）。
  const beforePet2 = calls.filter((item) => item.created && item.created.surface === 'pet2').length;
  const multiSettings = JSON.parse(JSON.stringify(await invokeHandler('ui.pet.state').then((r) => r.settings)));
  const third = require('../assets/roles.json').roles.find((role) => role.id !== 'gemini');
  multiSettings.roles = { slots: ['default', 'gemini', third.id] };
  const create = hostHandlers.get('host.overlay.create');
  let attempts = 0;
  hostHandlers.set('host.overlay.create', async (params) => {
    if (params.surface === 'pet2' && ++attempts === 1) throw new Error('窗口服务暂时不可用');
    return create(params);
  });
  await invokeHandler('ui.settings.save', { settings: multiSettings });
  hostHandlers.set('host.overlay.create', create);
  check(attempts === 2 && windowsAlive.has('pet2'), '同伴窗口创建失败应重试一次');
  const pet2Created = await waitFor(
    () => calls.filter((item) => item.created && item.created.surface === 'pet2').length > beforePet2,
    3000
  );
  check(pet2Created, '槽位 1 设了角色却没创建 pet2 窗口');
  const roleMsg = await waitFor(
    () =>
      calls.some(
        (item) =>
          item.overlay &&
          item.overlay.type === 'pet.role' &&
          item.overlay.role &&
          item.overlay.role.roleId === 'gemini'
      ),
    3000
  );
  check(roleMsg, '未向 pet2 推送 gemini 的角色数据');
  check(windowsAlive.size === 3 && calls.some((item) => item.overlayId === 'wxichen.dsh-pet:pet3' && item.overlay?.role?.roleId === third.id), '第三窗口角色推送错误');
  const beforeSpeech = calls.length;
  await invokeHandler('ui.tts.preview', { tts: mcpSettings.voice.tts });
  const deliveries = calls.slice(beforeSpeech).filter((item) => item.overlay?.type === 'pet.speech');
  check(deliveries.length === 1 && deliveries[0].overlayId === 'wxichen.dsh-pet:pet', '三窗语音必须仅由主窗播放');

  check(!(await invokeHandler('ui.roles.remove', { roleId: 'gemini' })).ok, '使用中角色可被删除');
  await invokeHandler('tools.sleep',{slot:1,action:'sleep'});
  const naps=(await invokeHandler('ui.plus.status')).naps;
  check(!naps[0]&&naps[1]&&!naps[2],'单独休眠影响其他角色');
  await invokeHandler('tools.sleep',{slot:1,action:'wake'});
  const askCompanion = roleId => invokeHandler('overlay.message',{overlayId:'wxichen.dsh-pet:pet2', payload:{type:'pet.ask',text:'测试问候',request:'chat1',roleId}});
  const linesBefore = (await invokeHandler('ui.plus.status')).today.lines;
  check(!(await askCompanion('default')).ok,'允许向已切换的角色提问');
  await askCompanion('gemini');
  const answer = calls.filter(c=>c.overlay?.type==='pet.answer').at(-1);
  check(answer?.overlayId==='wxichen.dsh-pet:pet2' && answer.overlay.request==='chat1' && answer.overlay.text==='模型生成的一句台词。','浮窗聊天回复未投递给原角色');
  check((await invokeHandler('ui.plus.status')).today.lines===linesBefore+1,'聊天未按角色核对并计入额度');
  check(!files.has('data://dialog-gemini.json'),'默认记录了聊天');
  const memorySettings=JSON.parse(JSON.stringify((await invokeHandler('ui.settings.get')).settings));
  memorySettings.studio.memory=true;
  await invokeHandler('ui.settings.save',{settings:memorySettings});
  await askCompanion('gemini');
  const remembered=await invokeHandler('ui.studio.memory',{id:'gemini'});
  check(remembered.turns.length===1 && remembered.turns[0].question==='测试问候','聊天未保存到同伴记忆');
  check(!(await invokeHandler('ui.studio.memory',{id:'default'})).turns.length,'不同角色记忆串线');
  check(!(await invokeHandler('ui.studio.memory',{id:'gemini',action:'clear'})).turns.length,'对话清除失败');
  check(!(await invokeHandler('ui.studio.previous')).settings.studio.memory,'上一版配置未备份');
  const startUsage=(await invokeHandler('ui.plus.status')).today;
  await invokeHandler('hooks.runStarted',{runId:'tokens'});
  await invokeHandler('hooks.requestStarted',{runId:'tokens',requestId:'req'});
  check((await invokeHandler('ui.plus.status')).live.length===1,'运行中的任务未出现在报告');
  await invokeHandler('overlay.message',{overlayId:'wxichen.dsh-pet:pet',payload:{type:'pet.roundQuiet'}});
  check((await invokeHandler('ui.plus.status')).quiet,'本轮安静未启用');
  for(let n=0;n<2;n++)await invokeHandler('hooks.requestFinished',{runId:'tokens',requestId:'req',inputTokens:31,outputTokens:7});
  const usage=(await invokeHandler('ui.plus.status')).today;
  check(usage.input===startUsage.input+31 && usage.output===startUsage.output+7,'重复上报用量');
  await invokeHandler('hooks.runFinished',{runId:'tokens',status:'cancelled'});
  const report=await invokeHandler('ui.plus.status');
  check(!report.quiet && !report.live.length && report.history[0].status==='取消','报告或本轮安静状态错误');
  await invokeHandler('hooks.runStarted',{runId:'new-round'});
  await invokeHandler('hooks.requestStarted',{runId:'tokens',requestId:'late'});
  await invokeHandler('hooks.requestFinished',{runId:'tokens',requestId:'late',inputTokens:10});
  const late = await invokeHandler('ui.plus.status');
  check(late.work.input===0 && !late.work.waiting && late.today.input===usage.input+10,'上一轮迟到回执应只计入今日统计');
  await invokeHandler('hooks.runFinished',{runId:'new-round',status:'cancelled'});
  check((await invokeHandler('ui.plus.focus')).end>Date.now(),'专注开始失败');
  check(!(await invokeHandler('ui.plus.focus')).end,'专注取消失败');
  const getProgress = async () => (await invokeHandler('ui.pet.progress')).state;
  const mainBefore = (await getProgress()).mood;
  const beforeSave = calls.length;
  await invokeHandler('ui.settings.save', {settings: {...multiSettings, petName: '更名'}});
  const pushes = calls.slice(beforeSave).filter(c => c.overlay);
  check(pushes.length === 3 && pushes.every(c => c.overlay.type === 'pet.settings' && c.overlay.state && !c.overlay.role), '普通保存应每窗只推送一次，不重传角色');
  const companionTap = await invokeHandler('overlay.message',{overlayId:'wxichen.dsh-pet:pet2',payload:{type:'pet.interact',kind:'feed'}});
  const afterTap = await getProgress();
  check(companionTap.ok && afterTap.mood === mainBefore && afterTap.bonds.gemini.interactions === 1 && afterTap.bonds.gemini.points === 3, '同伴互动未独立记账');
  await invokeHandler('ui.pet.play',{slot:1,animation:previewName});
  check(calls.filter(c=>c.overlay?.type==='pet.play').at(-1).overlayId === 'wxichen.dsh-pet:pet2' && (await getProgress()).recent[0] === previewName,'点播目标或历史记录错误');
  check(await expectReject('ui.pet.play',{slot:0,animation:previewName}), '允许跨角色点播');
  await invokeHandler('ui.settings.save',{settings:{...multiSettings,scene:'minimal'}});
  check(windowsAlive.size === 1 && windowsAlive.has('pet'), '极简模式未关闭同伴');
  await invokeHandler('ui.settings.save',{settings:{...multiSettings,scene:'night'}});
  check(windowsAlive.size === 3,'退出极简模式未恢复同伴');
  const quietStart = calls.length;
  await invokeHandler('hooks.runStarted',{runId:'night'});
  await invokeHandler('hooks.compaction',{compacted:true});
  check(workStatuses().at(-1).overlay.text === '整理上下文','缺少压缩状态');
  check(!calls.slice(quietStart).some(c => c.overlay?.type === 'pet.workstatus' && c.overlayId !== 'wxichen.dsh-pet:pet'), '工作文字只应投递主窗口');
  await invokeHandler('hooks.runFinished',{runId:'night',status:'success'});
  check(!calls.slice(quietStart).some(c=>c.notify || c.overlay?.type==='pet.speech'), '夜间仍发通知或语音');
  await sendPet('pet','pet.snooze');
  check((await invokeHandler('ui.pet.state')).state.hiddenUntil > Date.now() && !windowsAlive.size,'临时隐藏被窗口自愈覆盖');
  await invokeHandler('ui.pet.show');
  check(windowsAlive.size === 3 && !(await getProgress()).hiddenUntil,'提前恢复未生效');
  const switched = await invokeHandler('ui.settings.save',{settings:{...multiSettings,roles:{slots:['gemini','default','']}}});
  check(switched.state.mood === switched.state.bonds.gemini.mood && switched.state.bonds.gemini.tasks === 1, '切换主宠丢失独立记录');
  check(JSON.parse(files.get('data://state.json')).bonds.gemini.interactions === 1, '未持久化同伴记录');
  // 槽位清空后 pet2 窗口应被关闭。
  const singleSettings = JSON.parse(JSON.stringify(multiSettings));
  singleSettings.roles = { slots: ['default', '', ''] };
  await invokeHandler('ui.settings.save', { settings: singleSettings });
  const pet2Closed = await waitFor(
    () => calls.some((item) => item.closed && item.closed.overlayId === 'wxichen.dsh-pet:pet2'),
    3000
  );
  check(pet2Closed && !windowsAlive.has('pet3'), '槽位清空后同伴窗口未被关闭');

  await invokeHandler('ui.pet.hide');
  const surfaces = ['pet', 'pet2', 'pet3'];
  const waiting = new Map();
  hostHandlers.set('host.overlay.create', async (params) => {
    await new Promise((resolve) => waiting.set(params.surface, resolve));
    return create(params);
  });
  const restart = invokeHandler('ui.settings.save', { settings: multiSettings });
  check(await waitFor(() => waiting.size === 3, 1000), '三个窗口必须并行创建，不能等前一个返回');
  hostHandlers.set('host.overlay.create', create);
  for (const resume of waiting.values()) resume();
  await restart;
  const startAt = calls.length;
  await Promise.all(surfaces.map((s) => sendPet(s, 'pet.ready')));
  const inits = calls.slice(startAt).filter((item) => item.overlay?.type === 'pet.init');
  const batch = inits[0]?.overlay.revealBatch;
  check(batch > 0 && inits.length === 3 && surfaces.every((s) => inits.some((item) =>
    item.overlayId === `wxichen.dsh-pet:${s}` && item.overlay.surface === s && item.overlay.revealBatch === batch
  )), '各窗口应仅收到自己的同批快照');
  const reveals = () => calls.slice(startAt).filter((item) => item.overlay?.type === 'pet.reveal');
  await sendPet('pet', 'pet.frameReady', batch);
  await sendPet('pet2', 'pet.frameReady', batch);
  await sendPet('pet3', 'pet.frameReady', batch - 1);
  check(!reveals().length, '过期回执让桌宠提前显示');
  await sendPet('pet3', 'pet.frameReady', batch);
  await sendPet('pet3', 'pet.frameReady', batch);
  check(reveals().length === 3 && new Set(reveals().map((m) => m.overlayId)).size === 3, '首帧齐备后每个窗口应仅显示一次');

  await invokeHandler('ui.pet.hide');
  let failLast;
  let lastAttempts = 0;
  hostHandlers.set('host.overlay.create', async (params) => {
    if (params.surface !== 'pet3') return create(params);
    if (++lastAttempts === 2) await new Promise((resolve) => { failLast = resolve; });
    throw new Error('模拟第三窗不可用');
  });
  const partial = invokeHandler('ui.settings.save', { settings: multiSettings });
  check(await waitFor(() => Boolean(failLast)), '未重试失败的第三窗');
  await Promise.all(surfaces.slice(0, 2).map((s) => sendPet(s, 'pet.ready')));
  const partialId = calls.filter((item) => item.overlay?.type === 'pet.init').at(-1)?.overlay.revealBatch;
  await Promise.all(surfaces.slice(0, 2).map((s) => sendPet(s, 'pet.frameReady', partialId)));
  failLast?.();
  await partial;
  check(partialId > batch && reveals().filter((m) => m.overlay.batch === partialId).length === 2, '剔除失败槽位时应立即显示已就绪的两只');
  hostHandlers.set('host.overlay.create', create);

  let resumeRead;
  let closedHandles = 0;
  hostHandlers.set('host.model.read', () => new Promise((resolve) => { resumeRead = resolve; }));
  hostHandlers.set('host.model.close', async () => { closedHandles++; return { ok: true }; });
  mcpSettings.voice.mode = 'auto';
  await invokeHandler('ui.settings.save', { settings: mcpSettings });
  const beforeCancel = calls.length;
  const generating = invokeHandler('tools.interact', { kind: 'feed' });
  check(await waitFor(() => Boolean(resumeRead)), '未进入模型流读取');
  await invokeHandler('ui.pet.hide');
  await generating;
  check(closedHandles === 1, '隐藏未释放模型句柄');
  resumeRead?.({ cursor: 1, done: true, status: 'cancelled' });
  check(!calls.slice(beforeCancel).some((item) => item.toolExec), '取消后仍合成语音');

  let releaseCreate;
  let lateCreates = 0;
  hostHandlers.set('host.overlay.create', async (params) => {
    lateCreates++;
    if (lateCreates === 1) await new Promise((resolve) => { releaseCreate = resolve; });
    return create(params);
  });
  const reopening = invokeHandler('ui.pet.show');
  check(await waitFor(() => Boolean(releaseCreate)), '没有进入延迟创建');
  await invokeHandler('ui.pet.hide');
  releaseCreate?.();
  await reopening;
  check(lateCreates === 1 && !windowsAlive.size, '关闭后旧请求重新创建或重试窗口');

  hostHandlers.set('host.overlay.create', create);
  await invokeHandler('ui.settings.save', {settings: singleSettings});
  const beforeSwitch = calls.length;
  let releaseSwitch;
  hostHandlers.set('host.fs.write', async (params) => {
    if (params.path === 'data://config.json' && !releaseSwitch) await new Promise(resolve => { releaseSwitch = resolve; });
    return writeConfig(params);
  });
  const choose = invokeHandler('ui.settings.save', {settings: {...singleSettings, roles:{slots:['gemini','','']}}});
  check(await waitFor(() => Boolean(releaseSwitch)), '切角未进入写入队列');
  const revert = invokeHandler('ui.settings.save', {settings: singleSettings});
  await invokeHandler('ui.settings.get');
  releaseSwitch?.();
  await Promise.all([choose, revert]);
  hostHandlers.set('host.fs.write', writeConfig);
  const lastRole = calls.slice(beforeSwitch).filter(c => c.overlay?.role).at(-1)?.overlay.role;
  check(lastRole?.roleId === '' && JSON.parse(files.get('data://config.json')).roles.slots[0] === 'default', '连续切回原角色时浮窗与配置不一致');

  await invokeHandler('hooks.runStarted', {runId:'stop-while-hidden'});
  await sendPet('pet','pet.snooze');
  const snoozed = JSON.parse(files.get('data://state.json'));
  check(snoozed.runActive && snoozed.hiddenUntil > Date.now(), '任务中临时隐藏未正确保存');
  let finalWrites = 0;
  hostHandlers.set('host.fs.write', async (params) => {
    if (params.path === 'data://state.json' && ++finalWrites === 1) return {ok:false};
    return writeConfig(params);
  });
  const disabled = await invokeHandler('hooks.disabled');
  check(disabled && disabled.ok === true, 'hooks.disabled 失败');
  const finalState = JSON.parse(files.get('data://state.json'));
  check(finalWrites === 2 && !finalState.runActive && finalState.hiddenUntil === snoozed.hiddenUntil && finalState.bonds.default.codingMs === snoozed.bonds.default.codingMs, '隐藏停用后未重试保存最终状态或重复累计时长');
  check(!(await sendPet('pet','pet.ready')).ok && !windowsAlive.size, '迟到的浮窗报到重新认领了停用窗口');

  child.kill();

  if (failures.length > 0) {
    console.error('FAIL');
    for (const item of failures) console.error('- ' + item);
    process.exitCode = 1;
    return;
  }
  console.log('PASS');
  console.log(
    JSON.stringify(
      {
        hostCalls: calls.length,
        notified: calls.filter((item) => item.notify).length,
        overlayMessages: calls.filter((item) => item.overlay).length,
        files: [...files.keys()]
      },
      null,
      2
    )
  );
}

run().catch((error) => {
  console.error('ERROR', error);
  child.kill();
  process.exitCode = 1;
});

// 由 test/asset-cancel.test.cjs 单独覆盖下载取消
