import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  accountIdFor,
  daysLeft,
  isAccountExpired,
  isAccountUsable,
  parseImportAccounts,
  publicAccount
} from '../src/core/accounts';
import { GatewayServer, type GatewayCallEntry } from '../src/core/gateway';
import { httpRequest } from '../src/core/http';
import { apiErrorText, encryptLoginPassword, normalizePhone } from '../src/core/loginPortal';
import {
  identityOrgId,
  identityUid,
  isExpiredToken,
  isValidBohriumToken,
  jwtIdentity,
  jwtPayload,
  tokenExpiresAt
} from '../src/core/jwt';
import { defaultModel, normalizeEffort, parseModelList, resolveModelName } from '../src/core/models';
import { Store, type SecretBackend } from '../src/core/store';
import type { Account, ModelInfo } from '../src/core/types';

function b64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value))
    .toString('base64')
    .replace(/=+$/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function makeToken(payload: Record<string, unknown>, sig = 'synthetic-signature'): string {
  return `${b64url({ alg: 'RS256', typ: 'JWT' })}.${b64url(payload)}.${sig}`;
}

const futureExp = Math.floor(Date.now() / 1000) + 90 * 86400;
const accountToken = makeToken({
  exp: futureExp,
  orig_iat: Math.floor(Date.now() / 1000),
  identity: {
    userId: 123456,
    orgId: 654321,
    env: 'prod',
    bizUserId: 123456,
    bizCode: 'bohr',
    userType: 'bohrVersion',
    loginType: 2,
    oauthType: 0
  }
});

function testJwt(): void {
  assert.ok(isValidBohriumToken(accountToken));
  assert.ok(!isValidBohriumToken('not-a-token'));
  assert.ok(!isValidBohriumToken('a.b.c'));
  const payload = jwtPayload(accountToken);
  assert.equal(payload?.exp, futureExp);
  const identity = jwtIdentity(accountToken);
  assert.equal(identityUid(accountToken), '123456');
  assert.equal(identityOrgId(accountToken), '654321');
  assert.equal(identity?.bizCode, 'bohr');
  assert.equal(tokenExpiresAt(accountToken), futureExp * 1000);
  assert.equal(isExpiredToken(accountToken), false);
  const expired = makeToken({ exp: Math.floor(Date.now() / 1000) - 60 });
  assert.equal(isExpiredToken(expired), true);
  assert.equal(tokenExpiresAt(expired) > 0, true);
  // payload 长度 %4==3 的无填充 base64url 必须能解出来
  let mod = '';
  for (let i = 0; i < 20; i += 1) {
    const candidate = makeToken({ exp: futureExp, identity: { userId: 1 }, pad: 'x'.repeat(i) });
    if (candidate.split('.')[1].length % 4 === 3) {
      mod = candidate;
      break;
    }
  }
  assert.ok(mod !== '');
  assert.equal(mod.split('.')[1].length % 4, 3);
  assert.equal((jwtPayload(mod)?.identity as Record<string, unknown> | undefined)?.userId, 1);
}

function testImportParsing(): void {
  const oldExport = {
    region: 'domestic',
    priority: 100,
    disabled: false,
    apiKey: 'cpa_test_key_should_not_leak',
    apiKeyId: 'key-id-123',
    auth: {
      accessToken: accountToken,
      refreshToken: '',
      domain: 'www.bohrium.com',
      enterpriseId: '654321',
      expiresAt: futureExp * 1000
    },
    account: {
      uid: '123456',
      nickname: 'bohr-test',
      enterpriseId: '654321'
    }
  };
  const one = parseImportAccounts(JSON.stringify(oldExport));
  assert.equal(one.length, 1);
  assert.equal(one[0].token, accountToken);
  assert.equal(one[0].apiKey, 'cpa_test_key_should_not_leak');
  assert.equal(one[0].apiKeyId, 'key-id-123');
  assert.equal(one[0].uid, '123456');
  assert.equal(one[0].nickname, 'bohr-test');
  assert.equal(one[0].orgId, '654321');
  assert.equal(one[0].expiresAt, futureExp * 1000);

  const arrayImport = parseImportAccounts(JSON.stringify([oldExport, { accessToken: accountToken }]));
  assert.equal(arrayImport.length, 1);

  const raw = parseImportAccounts(`  ${accountToken}  `);
  assert.equal(raw.length, 1);
  assert.equal(raw[0].token, accountToken);
  assert.deepEqual(parseImportAccounts('not a token'), []);
  assert.deepEqual(parseImportAccounts(''), []);
  assert.equal(accountIdFor('123456', accountToken), 'u123456');
  assert.ok(accountIdFor('', accountToken).startsWith('t'));
}

function testAccountsModel(): void {
  const account: Account = {
    id: 'u1',
    uid: '1',
    orgId: '2',
    nickname: 'tester',
    token: accountToken,
    expiresAt: Date.now() + 10 * 86400000,
    apiKey: 'cpa_x',
    apiKeyId: 'id',
    addedAt: 1,
    disabled: false
  };
  assert.equal(daysLeft(account), 10);
  assert.equal(isAccountExpired(account), false);
  assert.equal(isAccountUsable(account), true);
  assert.equal(isAccountUsable({ ...account, disabled: true }), false);
  assert.equal(isAccountUsable({ ...account, expiresAt: Date.now() - 1000 }), false);
  const pub = publicAccount(account);
  assert.equal((pub as unknown as Record<string, unknown>).token, undefined);
  assert.equal((pub as unknown as Record<string, unknown>).apiKey, undefined);
}

function testModels(): void {
  const payload = {
    data: [
      {
        id: 'deepseek-v4.1-flash-1214',
        display_name: 'DeepSeek V4.1 Flash 1214',
        protocols: ['chat', 'responses', 'messages'],
        lifecycle: 'active',
        context_length: 1000000,
        max_tokens: 384000,
        supports_image_in: true,
        supports_reasoning: true,
        owned_by: 'model-gateway',
        gateway: {
          limits: { context_window_tokens: 1000000, max_output_tokens: 384000 },
          modalities: { input: ['text', 'image'] },
          reasoning: { supported: true, effort: { levels: ['low', 'high', 'max'] } }
        }
      },
      {
        id: 'image-only',
        display_name: 'Image',
        protocols: ['images'],
        lifecycle: 'active'
      },
      {
        id: 'retired-model',
        display_name: 'Retired',
        protocols: ['chat'],
        lifecycle: 'deprecated'
      },
      {
        id: 'kimi-k2.6',
        display_name: 'Kimi K2.6',
        protocols: ['chat'],
        lifecycle: 'active',
        context_length: 262144,
        max_tokens: 16384,
        supports_image_in: false,
        supports_reasoning: true,
        gateway: { reasoning: { effort: { levels: ['low', 'medium', 'high'] } } }
      }
    ]
  };
  const models = parseModelList(payload);
  assert.equal(models.length, 2);
  assert.equal(models[0].id, 'deepseek-v4.1-flash-1214');
  assert.equal(models[0].name, 'DeepSeek V4.1 Flash 1214');
  assert.equal(models[0].ctx, 1000000);
  assert.equal(models[0].maxOut, 384000);
  assert.equal(models[0].vision, true);
  assert.deepEqual(models[0].efforts, ['low', 'high', 'max']);
  assert.equal(models[1].ctx, 262144);
  assert.equal(models[1].maxOut, 16384);
  assert.equal(models[1].vision, false);

  assert.equal(defaultModel(models), 'deepseek-v4.1-flash-1214');
  assert.equal(resolveModelName('', models), 'deepseek-v4.1-flash-1214');
  assert.equal(resolveModelName('auto', models), 'deepseek-v4.1-flash-1214');
  assert.equal(resolveModelName('cn:kimi-k2.6', models), 'kimi-k2.6');
  assert.equal(resolveModelName('global:custom', models), 'custom');

  const ds = models[0];
  const kimi = models[1];
  assert.equal(normalizeEffort(ds, undefined), null);
  assert.equal(normalizeEffort(ds, ''), null);
  assert.equal(normalizeEffort(ds, 'medium'), 'low');
  assert.equal(normalizeEffort(ds, 'max'), 'max');
  assert.equal(normalizeEffort(ds, 'none'), null);
  assert.equal(normalizeEffort(kimi, 'high'), 'high');
  assert.equal(normalizeEffort(kimi, 'max'), 'high');
  assert.equal(normalizeEffort(undefined, 'high'), 'high');
  assert.equal(normalizeEffort(undefined, 'off'), null);

  // Sigma 登录态目录：presentation.sortOrder/default + reasoning_efforts
  const sigma = parseModelList({
    data: [
      {
        id: 'glm-5.4',
        api: 'chat_completions',
        name: 'GLM-5.4',
        context_window: 1000000,
        max_output_tokens: 131072,
        input: ['text', 'image'],
        reasoning_effort: 'high',
        reasoning_efforts: ['low', 'high', 'max'],
        presentation: { visible: true, sortOrder: 50 }
      },
      {
        id: 'dspro-high',
        api: 'chat_completions',
        name: 'DeepSeek V4 Pro',
        context_window: 1000000,
        max_output_tokens: 384000,
        input: ['text'],
        reasoning_effort: 'high',
        reasoning_efforts: ['low', 'high', 'max'],
        presentation: { visible: true, name: 'DeepSeek V4 Pro', sortOrder: 20, default: true }
      },
      {
        id: 'dsflash-high',
        api: 'chat_completions',
        name: 'DeepSeek V4.1 Flash 1214',
        context_window: 1000000,
        max_output_tokens: 384000,
        input: ['text'],
        reasoning_effort: 'high',
        reasoning_efforts: ['low', 'high', 'max'],
        presentation: { visible: true, sortOrder: 10 }
      },
      { id: 'hidden-one', api: 'chat_completions', hidden: true, presentation: { visible: false } }
    ]
  });
  assert.deepEqual(sigma.map((m) => m.id), ['dsflash-high', 'dspro-high', 'glm-5.4']);
  assert.equal(sigma[1].isDefault, true);
  assert.equal(sigma[1].sortOrder, 20);
  assert.equal(sigma[1].defaultEffort, 'high');
  assert.deepEqual(sigma[1].efforts, ['low', 'high', 'max']);
  assert.equal(sigma[1].ctx, 1000000);
  assert.equal(sigma[1].maxOut, 384000);
  assert.equal(sigma[1].name, 'DeepSeek V4 Pro');
  assert.equal(sigma[2].vision, true);
  assert.equal(defaultModel(sigma), 'dspro-high');
  assert.equal(resolveModelName('auto', sigma), 'dspro-high');
  assert.equal(normalizeEffort(sigma[0], 'max'), 'max');
}

function testLoginHelpers(): void {
  assert.equal(normalizePhone('13800138000'), '+8613800138000');
  assert.equal(normalizePhone('138 0013-8000'), '+8613800138000');
  assert.equal(normalizePhone('+8613800138000'), '+8613800138000');
  assert.equal(normalizePhone('8613800138000'), '+8613800138000');
  assert.equal(normalizePhone('+14155550123'), '+14155550123');
  assert.throws(() => normalizePhone(''), /请输入手机号/);
  assert.throws(() => normalizePhone('abc'), /手机号格式不正确/);

  const encrypted = encryptLoginPassword('helloWorld123');
  const first = Buffer.from(encrypted, 'base64').toString('ascii');
  const ciphertext = Buffer.from(first, 'base64');
  const key = Buffer.from('pxQ$|2ydTBu<5@+P', 'utf8');
  const decipher = crypto.createDecipheriv('aes-128-cbc', key, key);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  assert.equal(plain, 'helloWorld123');
  assert.notEqual(first, encrypted);

  assert.equal(
    apiErrorText({ code: 180014, error: { msg: 'The verification code is error.' } }, 'fallback'),
    'The verification code is error.'
  );
  assert.equal(apiErrorText({ code: 180015 }, 'fallback'), 'code=180015');
  assert.equal(apiErrorText(null, 'fallback'), 'fallback');
}

function testStore(): Promise<void> {
  class MemoryBackend implements SecretBackend {
    map = new Map<string, string>();
    async get(key: string): Promise<string> {
      return this.map.get(key) ?? '';
    }
    async set(key: string, value: string): Promise<void> {
      this.map.set(key, value);
    }
    async delete(key: string): Promise<void> {
      this.map.delete(key);
    }
  }
  return (async () => {
    const backend = new MemoryBackend();
    const store = new Store(backend);
    await store.init();
    assert.equal(store.getSettings().gatewayToken.length, 48);
    assert.equal(store.getSettings().autoDailyEnabled, true);
    assert.equal(store.getSettings().autoDailyTime, '09:05');

    const account: Account = {
      id: 'u9',
      uid: '9',
      orgId: '99',
      nickname: 'nine',
      token: accountToken,
      expiresAt: Date.now() + 100000,
      apiKey: 'cpa_secret',
      apiKeyId: 'kid',
      addedAt: Date.now(),
      disabled: false
    };
    await store.upsertAccount(account);
    await store.saveSettings({ autoDailyTime: '08:30', autoDailyEnabled: false });
    assert.ok([...backend.map.keys()].some((k) => k.startsWith('bohrium-a-')));

    const store2 = new Store(backend);
    await store2.init();
    assert.equal(store2.getAccounts().length, 1);
    assert.equal(store2.getAccount('u9')?.apiKey, 'cpa_secret');
    assert.equal(store2.getSettings().autoDailyTime, '08:30');
    assert.equal(store2.getSettings().autoDailyEnabled, false);
    assert.equal(store2.getSettings().gatewayToken, store.getSettings().gatewayToken);

    await store2.mutateAccount('u9', (a) => ({ ...a, photon: 1234 }));
    assert.equal(store2.getAccount('u9')?.photon, 1234);
    await store2.removeAccount('u9');
    assert.equal(store2.getAccounts().length, 0);
    const store3 = new Store(backend);
    await store3.init();
    assert.equal(store3.getAccounts().length, 0);

    // 旧版目录（API Key 网关）无 modelsSource 字段：升级后应作废旧缓存，启动时重新拉取
    const legacy = new MemoryBackend();
    legacy.map.set(
      'bohrium-settings',
      JSON.stringify({
        gatewayToken: 'a'.repeat(48),
        autoDailyEnabled: true,
        autoDailyTime: '09:05',
        models: [{ id: 'deepseek-v4.1-flash-1214', name: '旧目录模型', ctx: 1, maxOut: 1, vision: false, reasoning: false, efforts: [], protocols: ['chat'], vendor: 'x' }],
        modelsAt: Date.now()
      })
    );
    const legacyStore = new Store(legacy);
    await legacyStore.init();
    const afterMigration = legacyStore.getSettings();
    assert.equal(afterMigration.modelsSource, 'sigma-llm-v2');
    assert.equal(afterMigration.models.length, 0);
    assert.equal(afterMigration.modelsAt, 0);

    // 已是当前来源的缓存保留，不算过期
    const current = new Store(legacy);
    await current.saveSettings({
      models: [{ id: 'dsflash-high', name: 'DeepSeek V4.1 Flash 1214', ctx: 1000000, maxOut: 384000, vision: false, reasoning: true, efforts: ['low', 'high', 'max'], protocols: ['chat'], vendor: 'sigma' }],
      modelsAt: 1234,
      modelsSource: 'sigma-llm-v2'
    });
    const currentStore = new Store(legacy);
    await currentStore.init();
    assert.equal(currentStore.getSettings().models.length, 1);
    assert.equal(currentStore.getSettings().models[0].id, 'dsflash-high');
    assert.equal(currentStore.getSettings().modelsAt, 1234);
  })();
}

async function testGateway(): Promise<void> {
  const seen: Array<{
    auth: string;
    model: string;
    stream: boolean;
    effort?: string;
    execution: string;
    system?: string;
    url: string;
  }> = [];
  const upstream = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      } catch {
        body = {};
      }
      const auth = String(req.headers.authorization ?? '');
      const messages = Array.isArray(body.messages)
        ? (body.messages as Record<string, unknown>[])
        : [];
      seen.push({
        auth,
        model: String(body.model ?? ''),
        stream: body.stream === true,
        effort: typeof body.reasoning_effort === 'string' ? body.reasoning_effort : undefined,
        execution: String(req.headers['x-scix-execution'] ?? ''),
        system: typeof messages[0]?.role === 'string' ? String(messages[0].role) : undefined,
        url: String(req.url ?? '')
      });
      if (auth === 'Bearer token-a') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 401, error: { message: 'unauthenticated' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      res.write(
        `data: ${JSON.stringify({
          id: 'chatcmpl-test',
          model: body.model,
          choices: [{ index: 0, delta: { role: 'assistant', content: null }, finish_reason: null }]
        })}\n\n`
      );
      res.write(
        `data: ${JSON.stringify({
          id: 'chatcmpl-test',
          model: body.model,
          choices: [{ index: 0, delta: { content: '你好' }, finish_reason: null }]
        })}\n\n`
      );
      res.write(
        `data: ${JSON.stringify({
          id: 'chatcmpl-test',
          model: body.model,
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 3, completion_tokens: 2 }
        })}\n\n`
      );
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const upstreamPort = (upstream.address() as AddressInfo).port;

  const now = Date.now();
  const accounts: Account[] = [
    {
      id: 'u1',
      uid: '1',
      orgId: '1',
      nickname: 'A',
      token: 'token-a',
      expiresAt: now + 86400000,
      apiKey: '',
      apiKeyId: '',
      addedAt: 1,
      disabled: false
    },
    {
      id: 'u2',
      uid: '2',
      orgId: '2',
      nickname: 'B',
      token: 'token-b',
      expiresAt: now + 86400000,
      apiKey: '',
      apiKeyId: '',
      addedAt: 2,
      disabled: false
    }
  ];
  const models: ModelInfo[] = [
    {
      id: 'dsflash-high',
      name: 'DeepSeek V4.1 Flash 1214',
      ctx: 1000000,
      maxOut: 384000,
      vision: false,
      reasoning: true,
      efforts: ['low', 'high', 'max'],
      protocols: ['chat'],
      vendor: 'sigma'
    }
  ];
  const calls: GatewayCallEntry[] = [];
  const logs: string[] = [];
  const gateway = new GatewayServer(
    {
      accounts: () => accounts,
      models: () => models,
      authToken: () => 'local-token',
      log: (message) => logs.push(message),
      onCall: (entry) => calls.push(entry),
      upstreamBase: `http://127.0.0.1:${upstreamPort}`
    },
    0,
    '127.0.0.1'
  );
  const port = await gateway.start();
  const base = `http://127.0.0.1:${port}/v1`;

  try {
    const health = await httpRequest(`http://127.0.0.1:${port}/health`);
    assert.equal(health.status, 200);
    assert.equal(JSON.parse(health.text).accounts, 2);

    const unauth = await httpRequest(`${base}/models`, { method: 'GET' });
    assert.equal(unauth.status, 401);
    const modelsResp = await httpRequest(`${base}/models`, {
      method: 'GET',
      headers: { Authorization: 'Bearer local-token' }
    });
    assert.equal(modelsResp.status, 200);
    assert.equal(JSON.parse(modelsResp.text).data[0].id, 'dsflash-high');

    const streamResp = await httpRequest(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer local-token',
        'Content-Type': 'application/json',
        'X-AiCode-Session-Id': 'session-1'
      },
      body: JSON.stringify({
        model: 'auto',
        messages: [{ role: 'user', content: 'hi' }],
        stream: true,
        reasoning_effort: 'medium'
      })
    });
    assert.equal(streamResp.status, 200);
    assert.ok(streamResp.text.includes('你好'));
    assert.ok(streamResp.text.includes('[DONE]'));
    assert.equal(seen.length, 2);
    assert.equal(seen[0].auth, 'Bearer token-a');
    assert.equal(seen[1].auth, 'Bearer token-b');
    assert.equal(seen[1].model, 'dsflash-high');
    assert.equal(seen[1].stream, true);
    assert.equal(seen[1].effort, 'low');
    assert.equal(seen[1].system, 'system');
    assert.equal(seen[1].url, '/chat/completions?tag=shrimp-brain-v2');
    assert.ok(seen[1].execution.length > 20);
    const execPayload = JSON.parse(
      Buffer.from(seen[1].execution, 'base64url').toString('utf8')
    ) as Record<string, unknown>;
    assert.equal(execPayload.purpose, 'agent');
    assert.equal(execPayload.scenario, 'local_agent');
    assert.ok(typeof execPayload.rootRunId === 'string' && execPayload.rootRunId);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].status, 401);
    assert.equal(calls[1].status, 200);

    const beforeSticky = seen.length;
    const jsonResp = await httpRequest(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer local-token',
        'Content-Type': 'application/json',
        'X-AiCode-Session-Id': 'session-1'
      },
      body: JSON.stringify({
        model: 'cn:dsflash-high',
        messages: [{ role: 'user', content: 'hi again' }],
        stream: false
      })
    });
    assert.equal(jsonResp.status, 200);
    assert.equal(JSON.parse(jsonResp.text).choices[0].message.content, '你好');
    assert.equal(seen.length, beforeSticky + 1);
    assert.equal(seen[seen.length - 1].auth, 'Bearer token-b');
    assert.equal(seen[seen.length - 1].model, 'dsflash-high');

    const responsesResp = await httpRequest(`${base}/responses`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer local-token',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ model: 'dsflash-high', input: 'hi', stream: false })
    });
    assert.equal(responsesResp.status, 200);
    const respJson = JSON.parse(responsesResp.text) as {
      object: string;
      output: Array<{ type: string; content?: Array<{ text?: string }> }>;
      usage: { input_tokens: number; output_tokens: number };
    };
    assert.equal(respJson.object, 'response');
    assert.equal(respJson.output[0].type, 'message');
    assert.equal(respJson.output[0].content?.[0]?.text, '你好');
    assert.equal(respJson.usage.input_tokens, 3);
    assert.equal(respJson.usage.output_tokens, 2);

    const badJson = await httpRequest(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer local-token',
        'Content-Type': 'application/json'
      },
      body: '{bad json'
    });
    assert.equal(badJson.status, 400);

    const noMessages = await httpRequest(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer local-token',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ model: 'auto' })
    });
    assert.equal(noMessages.status, 400);
  } finally {
    await gateway.stop();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
}


async function main(): Promise<void> {
  testJwt();
  testImportParsing();
  testAccountsModel();
  testModels();
  testLoginHelpers();
  await testStore();
  await testGateway();
  console.log('核心与网关测试全部通过');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
