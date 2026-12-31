/**
 * QuWork 服务层测试（纯本地，无网络外发）：
 * 验证登录 → 取模型 Key → 自动绑定邀请码 → 发布到提供商 → 模型目录的编排逻辑。
 * esbuild 把 upstream 常量改到本机假上游，并把 @jieapi/plugin-sdk 换成本地桩（hostCall → globalThis.__hostCall）。
 */
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { build } from 'esbuild';
import { rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

// 假上游：同时充当平台 API 与模型平面
const calls = [];
let inviteResponse = { success: true, message: '绑定成功', data: { message: '绑定成功' } };
let wechatBound = false;
let checkedIn = false;
let loginUid = 18560;
let loginPhone = '13800000000';
const upstream = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    calls.push({ url: req.url, headers: req.headers, body });
    const reply = (status, payload) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    };
    if (req.url.startsWith('/api/user/client/login')) {
      reply(200, {
        success: true,
        data: {
          token: 'PLATFORM_TOKEN',
          llm_token: 'sk-llm-token',
          expire: 1799000000,
          is_new: true,
          user: { id: loginUid, phone: loginPhone }
        }
      });
      return;
    }
    if (req.url.startsWith('/api/sendVerifyCode')) {
      reply(200, { success: true, message: '验证码发送成功', data: null });
      return;
    }
    if (req.url.startsWith('/api/token/')) {
      reply(200, { success: true, data: [{ key: 'MODEL_API_KEY', status: 1, expired_time: -1 }] });
      return;
    }
    if (req.url.startsWith('/api/user/activate')) {
      reply(200, inviteResponse);
      return;
    }
    if (req.url.startsWith('/api/user/refresh')) {
      reply(200, { success: true, data: { token: 'NEW_PLATFORM_TOKEN', expire: 1799999999 } });
      return;
    }
    if (req.url.startsWith('/api/user/self')) {
      if (pointsDown) return reply(503, { success: false });
      reply(200, {
        success: true,
        data: {
          wechat_bound: wechatBound,
          points_entitlement: { total_points: '1000.00', permanent_points: '1000.00', limited_points: '0.00' }
        }
      });
      return;
    }
    if (req.url.startsWith('/api/user/daily-reward/status')) {
      reply(200, { success: true, data: { can_claim: !checkedIn, claimed: checkedIn, points: 100, consecutive_days: 3, next_refresh_at: 0, wechat_required: !wechatBound } });
      return;
    }
    if (req.url.startsWith('/api/user/daily-reward/claim')) {
      if (!wechatBound) {
        reply(200, { success: false, message: '请先绑定微信后再签到', data: { error_code: 'wechat_bind_required', wechat_bind_required: true } });
        return;
      }
      checkedIn = true;
      reply(200, { success: true, data: { granted: 100, points: 100, consecutive_days: 3 } });
      return;
    }
    if (req.url.startsWith('/api/oauth/wechat')) {
      reply(200, { success: true, data: { wechat_token: 'WX_TOKEN' } });
      return;
    }
    if (req.url.startsWith('/api/user/wechat/bind')) {
      wechatBound = true;
      reply(200, { success: true, message: '绑定成功', data: {} });
      return;
    }
    if (req.url.endsWith('/v1/chat/completions')) {
      if (req.headers.authorization !== 'Bearer MODEL_API_KEY') {
        reply(401, { error: { message: 'Invalid token' } });
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
      return;
    }
    if (req.url.endsWith('/v1/models')) {
      if (liveModels) return liveModels(reply);
      reply(200, { data: [{ id: 'deepseek-flash' }, { id: 'qwen3.8-max' }, { id: 'not-in-static-list' }] });
      return;
    }
    reply(404, { success: false, message: 'not found' });
  });
});
await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
const upstreamBase = `http://127.0.0.1:${upstream.address().port}`;
const constantsFile = path.resolve('src/core/quwork/constants.ts');

const outfile = path.join(os.tmpdir(), `perks-quwork-service-${process.pid}.cjs`);

const testOverrides = {
  name: 'quwork-test-overrides',
  setup(b) {
    b.onResolve({ filter: /^\.\/constants$/ }, (args) => {
      if (!args.importer.includes(path.join('core', 'quwork'))) return null;
      return { path: 'quwork-constants', namespace: 'qtest' };
    });
    b.onResolve({ filter: /^@jieapi\/plugin-sdk$/ }, () => ({ path: 'sdk-stub', namespace: 'qtest' }));
    b.onLoad({ filter: /.*/, namespace: 'qtest' }, (args) => {
      if (args.path === 'quwork-constants') {
        return {
          contents: `
            export * from './constants';
            export const QUWORK_PLATFORM_BASE = ${JSON.stringify(upstreamBase)};
            export const QUWORK_MODEL_BASE = ${JSON.stringify(upstreamBase + '/v1')};
            export const QUWORK_GATEWAY_PORT = 0;
          `,
          loader: 'js',
          resolveDir: path.dirname(constantsFile)
        };
      }
      if (args.path === 'sdk-stub') {
        return {
          contents: 'export const hostCall = (method, params) => globalThis.__hostCall(method, params);',
          loader: 'js'
        };
      }
      return null;
    });
  }
};

await build({
  entryPoints: ['src/core/quwork/service.ts'],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  logLevel: 'warning',
  plugins: [testOverrides]
});
const { QuworkService } = await import(pathToFileURL(outfile).href);

let failed = 0;
function check(name, cond, detail = '') {
  if (!cond) {
    failed += 1;
    console.error(`FAIL: ${name}${detail ? ' - ' + detail : ''}`);
  }
}
function eq(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) {
    failed += 1;
    console.error(`FAIL: ${name} actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);
  }
}

const secrets = new Map();
const providerCalls = [];
let providerKey = '';
let failGatewayRead = false;
let failAccountRead = false;
let pointsDown = false;
let failAdd = false;
let liveModels;
let configured = [];
let manifestProvider = false;
globalThis.__hostCall = async (method, params) => {
  if (method === 'host.secrets.get') {
    if (failAccountRead && params.key === 'quwork.account.A') throw new Error('offline');
    if (failGatewayRead && params.key === 'quwork.gateway') throw new Error('storage unavailable');
    return { value: secrets.get(params.key) || '' };
  }
  if (method === 'host.secrets.set') {
    secrets.set(params.key, params.value);
    return { ok: true };
  }
  if (method === 'host.secrets.delete') { secrets.delete(params.key); return { ok: true }; }
  if (method === 'host.providers.register') {
    if (manifestProvider) throw Object.assign(new Error('unknown host method: host.providers.register'), { code: 'HOST_ERROR' });
    return { providerId: params.providerId, created: true };
  }
  if (method === 'host.providers.setApiKey') {
    providerCalls.push(['setApiKey', params.providerId]);
    providerKey = params.apiKey;
    return { hasKey: Boolean(providerKey) };
  }
  if (method === 'host.providers.listModels') return { providerId: params.providerId, models: [...configured], selectedModel: '' };
  if (method === 'host.providers.addModel' && failAdd) throw new Error('offline');
  if (method === 'host.providers.addModel') {
    if (!configured.includes(params.model)) configured.push(params.model);
    providerCalls.push(['addModel', params.providerId, params.model]);
    return { ...params, models: [...configured], selectedModel: params.model };
  }
  if (method === 'host.providers.deleteModel') {
    const removed = configured.includes(params.model);
    configured = configured.filter(id => id !== params.model);
    providerCalls.push(['deleteModel', params.providerId, params.model]);
    return { ...params, models: [...configured], selectedModel: configured[0] ?? '', removed };
  }
  throw new Error('unknown host method: ' + method);
};

const store = {
  autoCheckin: true,
  async setAutoCheckin(value) { this.autoCheckin = value; },
  async managedModels() { return []; },
  async saveManagedModels() {},
  accounts: [],
  activeId: '',
  gatewayToken: 'gw-token',
  async init() {},
  getGatewayToken() { return this.gatewayToken; },
  getAccounts() { return this.accounts; },
  getAccount(id) {
    if (id) return this.accounts.find((a) => a.id === id) || null;
    if (this.activeId) return this.accounts.find((a) => a.id === this.activeId) || null;
    return this.accounts[0] || null;
  },
  getActiveId() { return this.activeId; },
  async saveAccount(a) {
    const i = this.accounts.findIndex((x) => x.id === a.id);
    if (i >= 0) this.accounts[i] = a; else this.accounts.push(a);
    if (!this.activeId) this.activeId = a.id;
  },
  async updateAccount(patch, id) {
    const current = this.getAccount(id);
    if (!current) return null;
    const next = { ...current, ...patch, id: current.id };
    await this.saveAccount(next);
    return next;
  },
  async removeAccount(id) {
    this.accounts = this.accounts.filter((a) => a.id !== id);
    if (this.activeId === id) this.activeId = this.accounts[0]?.id || '';
  },
  async setActive(id) {
    if (!this.accounts.some((a) => a.id === id)) return false;
    this.activeId = id;
    return true;
  }
};

const service = new QuworkService({ store, log: () => {}, inviteCode: '985960' });

try {
  // 1) 发码：手机号校验
  const badPhone = await service.sendCode('123');
  check('非法手机号被拒', badPhone.ok === false);
  const goodPhone = await service.sendCode('13800000000');
  check('合法手机号发码成功', goodPhone.ok === true, goodPhone.message);
  const sendCall = calls.find((c) => c.url.startsWith('/api/sendVerifyCode'));
  check('发码不带 X-QurWork 版本头', sendCall && !sendCall.headers['x-qurwork-version']);
  check('发码是 form 表单', sendCall && /phone=13800000000/.test(sendCall.body));

  // 2) 登录 → 取 Key → 绑定邀请码 → 注册提供商
  const logged = await service.login('13800000000', '123456');
  check('登录成功', logged.ok === true, logged.message);
  check('登录提示已绑邀请码', /绑定/.test(logged.message), logged.message);
  const loginCall = calls.find((c) => c.url.includes('/api/user/client/login'));
  const loginBody = JSON.parse(loginCall.body);
  eq('平台标识 qurvis', loginBody.platform, 'qurvis');
  eq('device_identifier 64 位 hex', loginBody.device_identifier.length, 64);
  eq('device_uuid 为空串', loginBody.device_uuid, '');
  const activateCall = calls.find((c) => c.url.includes('/api/user/activate'));
  check('调用了绑定邀请码', !!activateCall);
  eq('绑定的邀请码', JSON.parse(activateCall.body).invite_code, '985960');
  eq('绑定带版本头', activateCall.headers['x-qurwork-version'], '1.7.5');
  eq('绑定带平台 token', activateCall.headers.authorization, 'Bearer PLATFORM_TOKEN');
  eq('账号 apiKey 取到', store.getAccount().apiKey, 'MODEL_API_KEY');
  eq('账号 phone', store.getAccount().phone, '13800000000');
  eq('账号 uid', store.getAccount().uid, '18560');
  eq('标记已绑定', store.getAccount().inviteBound, true);
  eq('邀请码记录', store.getAccount().inviteCode, '985960');
  check('注册了 quwork 提供商', providerCalls.some((c) => c[0] === 'setApiKey' && c[1] === 'quwork'));
  check('同步了模型', providerCalls.some((c) => c[0] === 'addModel' && c[2] === 'deepseek-flash'));

  const st = await service.state();
  const ids = st.models.map((m) => m.id);
  check('模型目录含 deepseek-flash', ids.includes('deepseek-flash'));
  check('实时目录里没登记的模型不进目录', !ids.includes('not-in-static-list'));
  check('状态不泄露 token/Key', !/PLATFORM_TOKEN|MODEL_API_KEY/.test(JSON.stringify(st)));

  const chat = () => fetch(`${service.gateway.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${providerKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'deepseek-flash', messages: [{ role: 'user', content: 'test' }] })
  });
  providerKey = 'stale-test-key';
  const rejected = await chat();
  eq('错误提供商口令导致 401', rejected.status, 401);
  eq('本地鉴权错误码', (await rejected.json()).error.code, 'invalid_api_key');
  check('鉴权失败不向上游发送对话', !calls.some((c) => c.url.endsWith('/chat/completions')));
  manifestProvider = true;
  const synced = await service.state(true);
  manifestProvider = false;
  check('清单注册的 QuWork 提供商已同步', synced.providerReady && !synced.providerError);
  const restored = await chat();
  eq('重新同步后对话成功', restored.status, 200);
  eq('使用账号的模型密钥转发', (await restored.json()).choices?.[0].message.content, 'ok');

  // 3) 绑定失败（上游要求先绑微信）：保留失败原因
  inviteResponse = { success: false, message: '请先绑定微信', data: { error_code: 'wechat_bind_required' } };
  calls.length = 0;
  loginUid = 20001;
  loginPhone = '13900000001';
  const failed = await service.login('13900000001', '123456');
  check('绑定失败登录仍成功', failed.ok === true, failed.message);
  check('提示含失败原因', /请先绑定微信/.test(failed.message), failed.message);
  eq('未标记已绑定', store.getAccount(String(loginUid)).inviteBound, false);
  eq('微信状态未绑定', store.getAccount(String(loginUid)).wechatBound, false);

  // 3.1) 绑定微信后重试绑定邀请码
  const started = service.wechatStart(String(loginUid));
  check('微信授权页生成', started.ok === true && !!started.url && !!started.state);
  check('授权页指向微信开放平台', String(started.url).startsWith('https://open.weixin.qq.com/connect/qrconnect?'));
  check('授权页带 state', String(started.url).includes('state=' + started.state));
  inviteResponse = { success: true, message: '绑定成功', data: { message: '绑定成功' } };
  const finish = await service.wechatFinish(`https://llm.rrzu.com/oauth/wechat?code=THE_CODE&state=${started.state}`);
  check('微信绑定成功', finish.ok === true, finish.message);
  eq('标记得绑微信', store.getAccount(String(loginUid)).wechatBound, true);
  eq('自动重试后已绑邀请码', store.getAccount(String(loginUid)).inviteBound, true);
  eq('微信绑定带 wechat_token', JSON.parse(calls.filter((c) => c.url.includes('/api/user/wechat/bind')).pop().body).wechat_token, 'WX_TOKEN');
  check('微信绑定接口带版本头', calls.filter((c) => c.url.includes('/api/user/wechat/bind')).pop().headers['x-qurwork-version'] === '1.7.5');

  // 3.2) 回调地址缺 code / state 不对：拒绝
  const noCode = await service.wechatFinish('https://llm.rrzu.com/oauth/wechat?state=x');
  check('缺 code 被拒', noCode.ok === false && /code/.test(noCode.message), noCode.message);
  const badState = await service.wechatFinish('https://llm.rrzu.com/oauth/wechat?code=c&state=not-ours');
  check('state 不匹配被拒', badState.ok === false && /state/.test(badState.message), badState.message);

  // 3.3) 多账号：再链一个，原有账号都在，可切换当前、可单独退出
  loginUid = 20002;
  loginPhone = '13900000002';
  const beforeCount = store.getAccounts().length;
  const second = await service.login('13900000002', '123456');
  check('第二个账号登录成功', second.ok === true, second.message);
  eq('账号列表新增一个', store.getAccounts().length, beforeCount + 1);
  eq('当前账号是刚登录的', store.getActiveId(), '20002');
  await service.setActive('18560');
  eq('切换当前账号', store.getActiveId(), '18560');
  const listState = await service.state();
  eq('状态里列出全部账号', listState.accounts.length, beforeCount + 1);
  eq('状态里当前账号标记', listState.accounts.filter((a) => a.active).map((a) => a.id), ['18560']);
  await service.logout('20002');
  eq('单账号退出只删自己', store.getAccounts().some((a) => a.id === '20002'), false);
  check('其它账号还在', store.getAccounts().some((a) => a.id === '18560'));

  // 3.4) 签到：未绑微信被拒；绑了微信才能签；每日自动签到不重复签
  // 其它账号先置成未绑微信，避免影响自动签到的计数
  for (const other of store.getAccounts()) {
    if (other.id !== '18560') await store.updateAccount({ wechatBound: false }, other.id);
  }
  wechatBound = false;
  await store.updateAccount({ wechatBound: false, lastCheckinDate: '' }, '18560');
  const denied = await service.checkin('18560');
  check('未绑微信签到被拒', denied.ok === false && /微信/.test(denied.message), denied.message);
  wechatBound = true;
  await store.updateAccount({ wechatBound: true }, '18560');
  const first = await service.checkin('18560');
  check('签到成功', first.ok === true, first.message);
  check('签到提示包含积分', /积分/.test(first.message), first.message);
  eq('签到积分 100', first.granted, 100);
  eq('签到记下日期', store.getAccount('18560').lastCheckinDate.length, 10);
  checkedIn = true;
  const auto1 = await service.autoCheckinAll();
  eq('当天已签不再重复签', auto1.attempted, 0);
  // 把日期清掉可再触发自动签到
  await store.updateAccount({ lastCheckinDate: '', dailyAt: Date.now() - 86400000, daily: { claimed: true } }, '18560');
  check('昨日快照不阻止今日签到', !(await service.state()).account.checkedInToday);
  const auto2 = await service.autoCheckinAll();
  eq('自动签到会检查需要签的账号', auto2.attempted >= 1, true);
  await service.setAutoCheckin(false);
  const auto3 = await service.autoCheckinAll();
  eq('关掉自动签到后不执行', auto3.attempted, 0);
  await service.setAutoCheckin(true);

  // 4) 续期只更新 token 与 expire
  inviteResponse = { success: true, message: '绑定成功', data: { message: '绑定成功' } };
  await store.saveAccount({
    id: '18560', phone: '13800000000', uid: '18560', token: 'OLD_TOKEN', expire: 1,
    apiKey: 'MODEL_API_KEY', deviceIdentifier: 'd', inviteCode: '985960', inviteBound: true,
    inviteMessage: '', wechatBound: true, points: null, pointsAt: 0, createdAt: 0, lastError: ''
  });
  const ok = await service.refreshPlatformToken('18560');
  check('续期成功', ok === true);
  eq('token 已更新', store.getAccount('18560').token, 'NEW_PLATFORM_TOKEN');
  eq('expire 已更新', store.getAccount('18560').expire, 1799999999);
  eq('apiKey 不动', store.getAccount('18560').apiKey, 'MODEL_API_KEY');

  const a = { ...store.getAccount(), id: 'A', wechatBound: false };
  secrets.set('quwork.account', JSON.stringify(a));
  const migrate = new QuworkService();
  await migrate.store.init();
  check('先保存迁移明细', !!secrets.get('quwork.account.A') && !secrets.has('quwork.account'));
  await migrate.store.saveAccount({ ...a, id: 'B' });
  await migrate.setAutoCheckin(false);
  const cold = new QuworkService();
  failAccountRead = true;
  check('读取失败须重试', await cold.store.init().then(() => false, () => true));
  eq('读取失败保留完整索引', JSON.parse(secrets.get('quwork.accounts')), { ids: ['A','B'], activeId: 'A' });
  failAccountRead = false;
  await cold.store.init();
  check('重启保留签到选择和账号', !cold.getAutoCheckin() && cold.store.getActiveId() === 'A');
  pointsDown = true;
  eq('积分接口失败不报告成功', await cold.refreshPoints(), null);
  pointsDown = false;
  configured = ['custom','old'];
  await cold.store.saveManagedModels(['old']);
  liveModels = reply => reply(503, {});
  await cold.refreshModels();
  eq('离线保留原模型', configured, ['custom','old']);
  failAdd = true;
  liveModels = reply => reply(200, { data: [{ id: 'qwen4-max' }] });
  await cold.refreshModels();
  eq('添加失败保留原模型', configured, ['custom','old']);
  failAdd = false;
  let release;
  let markPending;
  const ready = new Promise(resolve => { markPending = resolve; });
  liveModels = reply => { release = () => reply(200, { data: [{ id: 'deepseek-flash' }] }); markPending(); };
  const older = cold.refreshModels();
  await ready;
  liveModels = reply => reply(200, { data: [{ id: 'qwen4-max' }] });
  await cold.setActive('B');
  release();
  await older;
  eq('旧响应不覆盖新账号，只移除托管模型', configured, ['custom','qwen4-max']);
  liveModels = reply => reply(200, { data: [{ id: 'unknown' }] });
  const reopened = new QuworkService();
  await reopened.store.init();
  eq('重启后保留新账号的模型目录', reopened.store.getAccount('B').cachedModels, ['qwen4-max']);
  eq('无交集时复用上次目录', await reopened.refreshModels(), { count: 1, live: false });
  await new QuworkService().logout();
  eq('冷启动直接退出全部账号', JSON.parse(secrets.get('quwork.accounts')).ids, []);
  liveModels = undefined;
  const blocked = new QuworkService();
  secrets.set('quwork.gateway', 'existing-test-key');
  failGatewayRead = true;
  const readFailed = await blocked.store.init().then(() => false, () => true);
  check('口令读取失败时保留原值', readFailed && secrets.get('quwork.gateway') === 'existing-test-key');
  failGatewayRead = false;
  const start = blocked.gateway.start.bind(blocked.gateway);
  let starts = 0;
  blocked.gateway.start = async () => {
    if (++starts <= 4) throw new Error('EADDRINUSE');
    return start();
  };
  const writes = () => providerCalls.filter(([method]) => method === 'setApiKey').length;
  const writesBefore = writes();
  const blockedState = await blocked.state();
  check('读取恢复后复用原口令', blocked.store.getGatewayToken() === 'existing-test-key');
  check('网关未监听时提供商不就绪', !blockedState.running && !blockedState.providerReady);
  eq('端口被占用时不覆盖提供商口令', writes(), writesBefore);
  try {
    for (let i = 0; i < 1200 && writes() === writesBefore; i++) await new Promise((resolve) => setTimeout(resolve, 30));
    check('超过原重试次数后无需打开详情自动恢复', blocked.gateway.running && starts === 5 && writes() === writesBefore + 1);
    const states = await Promise.all([blocked.state(true), blocked.state(true), blocked.state()]);
    check('并发恢复状态一致', states.every((s) => s.running && !s.error && s.providerReady));
    eq('并发强制同步合并为一次', writes(), writesBefore + 2);

    await new Promise((resolve) => blocked.gateway.server.close(resolve));
    check('底层监听意外关闭后状态失效', !blocked.gateway.running);
    for (let i = 0; i < 100 && writes() < writesBefore + 3; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    check('监听意外关闭后无需请求触发自动恢复', blocked.gateway.running && starts === 6 && writes() === writesBefore + 3);
    const restored = await Promise.all([blocked.ensureReady(2000), blocked.ensureReady(2000, true)]);
    check('恢复后并发确保就绪不重复启动', restored.every(Boolean) && starts === 6 && writes() === writesBefore + 4);
    const health = await fetch(blocked.gateway.baseUrl + '/health');
    check('恢复的网关可用', health.ok && (await health.json()).service === 'quwork-gateway');

    const host = globalThis.__hostCall;
    let finish;
    const pause = new Promise((resolve) => { finish = resolve; });
    globalThis.__hostCall = async (method, params) => {
      if (method === 'host.providers.setApiKey') await pause;
      return host(method, params);
    };
    try {
      const slow = blocked.ensureReady(2000, true);
      check('口令写入未确认时短等待应超时', !await blocked.ensureReady(30));
      finish();
      check('等待超时不打断并发同步', await slow && writes() === writesBefore + 5);
    } finally {
      finish();
      globalThis.__hostCall = host;
    }
  } finally {
    await blocked.gateway.stop();
  }

  // 5) 退出登录
  await service.logout();
  eq('退出后账号清空', store.getAccounts().length, 0);
} finally {
  await service.gateway.stop();
  await upstream.close();
  await rm(outfile, { force: true });
}

if (failed > 0) {
  console.error(`QuWork service test failed: ${failed} 项`);
  process.exit(1);
}
console.log('QuWork service test ok');
