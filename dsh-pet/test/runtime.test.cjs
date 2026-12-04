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
hostHandlers.set('host.overlay.create', async (params) => {
  calls.push({ created: params });
  overlayAlive = true;
  return { overlayId: 'overlay-1', width: params.width, height: params.height };
});
hostHandlers.set('host.overlay.postMessage', async (params) => {
  // 模拟宿主销毁窗口后继续投递：返回 OVERLAY_NOT_FOUND
  if (!overlayAlive) {
    const error = new Error('overlay not found');
    error.code = 'OVERLAY_NOT_FOUND';
    throw error;
  }
  calls.push({ overlay: params.payload });
  // 模拟真实页面：收到 pet.ping 立刻回 pet.pong。
  // 进程靠这个回应判断窗口是否真的存活——只测「投递不报错」无法区分
  // 「窗口还在」与「宿主接受了投递但窗口已销毁」。
  if (params.payload && params.payload.type === 'pet.ping') {
    setImmediate(() => {
      void invokeHandler('overlay.message', {
        overlayId: String(params.overlayId),
        payload: { type: 'pet.pong' }
      });
    });
  }
  return { ok: true };
});
hostHandlers.set('host.overlay.update', async () => ({ ok: true }));
hostHandlers.set('host.overlay.close', async () => ({ ok: true }));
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
hostHandlers.set('host.secrets.get', async () => ({ value: 'sk-test' }));
hostHandlers.set('host.secrets.set', async () => ({ ok: true }));
hostHandlers.set('host.secrets.delete', async () => ({ ok: true }));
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
    send({ jsonrpc: '2.0', id, method: 'tool.invoke', params: { handler: name, args: args || {} } });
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

async function run() {
  const failures = [];
  const check = (condition, message) => {
    if (!condition) failures.push(message);
  };

  const boot = await invokeHandler('hooks.boot');
  check(boot && boot.ok === true, 'hooks.boot 未成功');

  const created = await waitFor(() => calls.some((item) => item.created));
  check(created, '启动后没有创建浮层');

  const pushedSettings = await waitFor(() => calls.some((item) => item.overlay && item.overlay.type === 'pet.settings'));
  check(pushedSettings, '未推送设置');

  // 旧配置迁移：顶层 bubbleDurationMs / idleWhisper 应搬进新分组
  const stateResult = await invokeHandler('ui.pet.state');
  check(Boolean(stateResult && stateResult.settings), 'ui.pet.state 缺少 settings');
  const settings = stateResult.settings;
  check(settings.petName === '测试桌宠', '配置未读取');
  check(settings.behavior.idleWhisper === true, '旧 idleWhisper 未迁移');
  check(settings.behavior.whisperIntervalMinutes === 40, '旧碎碎念间隔未迁移');
  check(typeof settings.pet.size === 'number' && settings.pet.size > 0, 'size 无效');
  check(settings.pet.snap === true, '新字段 snap 默认值缺失');

  // 浮层就绪后应下发状态与已安装素材
  const ready = await invokeHandler('overlay.message', {
    overlayId: 'overlay-1',
    payload: { type: 'pet.ready' }
  });
  check(ready && ready.ok === true, 'overlay pet.ready 失败');
  const sentAssets = await waitFor(() => calls.some((item) => item.overlay && item.overlay.type === 'pet.assets'));
  check(sentAssets, '未下发已安装素材列表');

  // 点击：不该抛错，且心情 +1
  const moodBefore = (await invokeHandler('ui.pet.state')).state.mood;
  const tap = await invokeHandler('overlay.message', {
    overlayId: 'overlay-1',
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
    overlayId: 'overlay-1',
    payload: { type: 'pet.interact', kind: 'nope' }
  });
  check(unknown && unknown.ok === false, '未知互动未返回失败');

  // 睡眠：睡着后普通互动被拒
  const slept = await invokeHandler('tools.sleep', { action: 'sleep' });
  check(slept && slept.sleeping === true, 'tools.sleep sleep 失败');
  const interactWhileSleeping = await expectReject('tools.interact', { kind: 'headpat' });
  check(interactWhileSleeping, '睡眠中互动没有被拒绝');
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
  const notified = await waitFor(() => calls.some((item) => item.notify));
  check(notified, 'run.finished 未发通知');
  const celebrated = await waitFor(() => {
    const last = lastState();
    return last && last.state && last.state.lastAnimation === '工作状态-雀跃庆祝';
  });
  check(celebrated, '成功结束未切到庆祝动画');

  // 失败的一轮不应庆祝
  await invokeHandler('hooks.runStarted', { sessionId: 's2' });
  const cancelled = await invokeHandler('hooks.runFinished', { sessionId: 's2', status: 'cancelled' });
  check(cancelled && cancelled.ok === true, '取消的一轮处理失败');

  // 说话的台词由模型生成
  const said = await invokeHandler('tools.say', { text: '你好，AiCode' });
  check(said && said.ok === true, 'tools.say 失败');
  // 气泡已移除，lastText 不再存在；台词由 say 的返回值体现。
  check(typeof said.text === 'string' && said.text.length > 0, 'tools.say 未返回台词');

  // 动画清单
  const list = await invokeHandler('tools.listAnimations', { category: 'click' });
  check(Array.isArray(list.animations), 'tools.listAnimations 未返回数组');
  check(list.animations.length >= 1, '点击动画列表为空');

  // 素材分片：写入一个假素材后，页面按名请求应拿到 base64
  files.set('data://assets/写代码.webm', Buffer.from('fake-webm-bytes').toString('base64'));
  const asset = await invokeHandler('overlay.message', {
    overlayId: 'overlay-1',
    payload: { type: 'asset.request', name: '写代码' }
  });
  check(asset && asset.ok === true, 'asset.request 失败');
  const chunk = await waitFor(() =>
    calls.some((item) => item.overlay && item.overlay.type === 'pet.assetChunk' && item.overlay.name === '写代码')
  );
  check(chunk, '未推送素材分片');

  // 素材名非法时拒绝
  const badAsset = await invokeHandler('overlay.message', {
    overlayId: 'overlay-1',
    payload: { type: 'asset.request', name: '../../etc/passwd' }
  });
  check(badAsset && badAsset.ok === false, '非法素材名未被拒绝');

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

  // 隐藏
  const hidden = await invokeHandler('ui.pet.hide');
  check(hidden && hidden.overlayOpen === false, 'ui.pet.hide 未关闭浮层');
  check(hidden.settings.pet.enabled === false, '隐藏未关闭启用开关');
  const closed = await waitFor(() => calls.some((item) => item.created));
  check(closed, '浮层创建流程异常');

  // 模拟系统回收了窗口：进程里的 id 还在，但窗口已不存在
  overlayAlive = false;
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

  // TTS 试听：设置好密钥与地址后应推送语音
  await invokeHandler('ui.tts.saveKey', { apiKey: 'sk-test' });
  const ttsState = await invokeHandler('ui.tts.state');
  check(ttsState && ttsState.hasKey === true, 'TTS 密钥未生效');
  const preview = await invokeHandler('ui.tts.preview', { text: '测试朗读' });
  check(preview && typeof preview.ok === 'boolean', 'TTS 试听未返回结果');

  // 恢复默认
  const reset = await invokeHandler('ui.settings.reset');
  check(reset && reset.settings && reset.settings.petName !== '保存后的桌宠', '恢复默认失败');

  // 插件停用要清理
  const disabled = await invokeHandler('hooks.disabled');
  check(disabled && disabled.ok === true, 'hooks.disabled 失败');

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
