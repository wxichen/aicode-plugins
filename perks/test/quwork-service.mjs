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
          user: { id: 18560, phone: '13800000000' }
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
      reply(200, {
        success: true,
        data: { points_entitlement: { total_points: '1000.00', permanent_points: '1000.00', limited_points: '0.00' } }
      });
      return;
    }
    if (req.url.endsWith('/v1/models')) {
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
globalThis.__hostCall = async (method, params) => {
  if (method === 'host.secrets.get') return { value: secrets.get(params.key) || '' };
  if (method === 'host.secrets.set') {
    secrets.set(params.key, params.value);
    return { ok: true };
  }
  if (method === 'host.secrets.delete') { secrets.delete(params.key); return { ok: true }; }
  if (method === 'host.providers.register') return { providerId: params.providerId, created: true };
  if (method === 'host.providers.setApiKey') { providerCalls.push(['setApiKey', params.providerId]); return { hasKey: true }; }
  if (method === 'host.providers.listModels') return { providerId: params.providerId, models: [], selectedModel: '' };
  if (method === 'host.providers.addModel') { providerCalls.push(['addModel', params.providerId, params.model]); return { models: [params.model], selectedModel: params.model }; }
  if (method === 'host.providers.deleteModel') { providerCalls.push(['deleteModel', params.providerId, params.model]); return { removed: true }; }
  throw new Error('unknown host method: ' + method);
};

const store = {
  account: null,
  gatewayToken: 'gw-token',
  async init() {},
  getGatewayToken() { return this.gatewayToken; },
  getAccount() { return this.account; },
  async saveAccount(a) { this.account = a; },
  async updateAccount(patch) { this.account = { ...this.account, ...patch }; return this.account; },
  async clearAccount() { this.account = null; }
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
  eq('账号 apiKey 取到', store.account.apiKey, 'MODEL_API_KEY');
  eq('账号 phone', store.account.phone, '13800000000');
  eq('账号 uid', store.account.uid, '18560');
  eq('标记已绑定', store.account.inviteBound, true);
  eq('邀请码记录', store.account.inviteCode, '985960');
  check('注册了 quwork 提供商', providerCalls.some((c) => c[0] === 'setApiKey' && c[1] === 'quwork'));
  check('同步了模型', providerCalls.some((c) => c[0] === 'addModel' && c[2] === 'deepseek-flash'));

  const st = await service.state();
  const ids = st.models.map((m) => m.id);
  check('模型目录含 deepseek-flash', ids.includes('deepseek-flash'));
  check('实时目录里没登记的模型不进目录', !ids.includes('not-in-static-list'));
  check('状态不泄露 token/Key', !/PLATFORM_TOKEN|MODEL_API_KEY/.test(JSON.stringify(st)));

  // 3) 绑定失败：保留失败原因
  inviteResponse = { success: false, message: '邀请码不存在', data: null };
  calls.length = 0;
  store.account = null;
  const failed = await service.login('13800000000', '123456');
  check('绑定失败登录仍成功', failed.ok === true, failed.message);
  check('提示含失败原因', /邀请码不存在/.test(failed.message), failed.message);
  eq('未标记已绑定', store.account.inviteBound, false);

  // 4) 续期只更新 token 与 expire
  inviteResponse = { success: true, message: '绑定成功', data: { message: '绑定成功' } };
  store.account = {
    id: '18560', phone: '13800000000', uid: '18560', token: 'OLD_TOKEN', expire: 1,
    apiKey: 'MODEL_API_KEY', deviceIdentifier: 'd', inviteCode: '985960', inviteBound: true,
    inviteMessage: '', points: null, pointsAt: 0, createdAt: 0, lastError: ''
  };
  const ok = await service.refreshPlatformToken();
  check('续期成功', ok === true);
  eq('token 已更新', store.account.token, 'NEW_PLATFORM_TOKEN');
  eq('expire 已更新', store.account.expire, 1799999999);
  eq('apiKey 不动', store.account.apiKey, 'MODEL_API_KEY');

  // 5) 退出登录
  await service.logout();
  eq('退出后账号清空', store.account, null);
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
