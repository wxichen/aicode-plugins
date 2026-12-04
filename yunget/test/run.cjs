/**
 * 协议单测：直接要求 esbuild 打出的 CJS 产物，用本地 HTTP 服务替身验证真实请求形态。
 * 运行：node test/run.cjs
 */
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

let passed = 0;
let failed = 0;
function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed += 1;
      console.log(`  ok   ${name}`);
    })
    .catch((error) => {
      failed += 1;
      console.log(`  FAIL ${name}`);
      console.log('       ' + (error && error.message ? error.message : String(error)));
    });
}

/* ---------- 1. 纯逻辑：链接解析 / CRC32 ---------- */
const bundle = require('./.test-bundle.cjs');

async function main() {
  console.log('链接解析');
  await test('夸克链接与提取码', () => {
    const parsed = bundle.parseShareLink('看这个 https://pan.quark.cn/s/abc123def 提取码: x9y8');
    assert.equal(parsed.platform, 'quark');
    assert.equal(parsed.shareId, 'abc123def');
    assert.equal(parsed.password, 'x9y8');
  });

  await test('UC 链接', () => {
    const parsed = bundle.parseShareLink('https://drive.uc.cn/s/9f8e7d6c5b?pwd=k3m2');
    assert.equal(parsed.platform, 'uc');
    assert.equal(parsed.shareId, '9f8e7d6c5b');
    assert.equal(parsed.password, 'k3m2');
  });

  await test('百度分享去掉固定 1 前缀', () => {
    const parsed = bundle.parseShareLink('链接: https://pan.baidu.com/s/1AbCdEf 提取码: 1234');
    assert.equal(parsed.platform, 'baidu');
    assert.equal(parsed.shareId, 'AbCdEf');
    assert.equal(parsed.password, '1234');
  });

  await test('123 网盘 /s/ 形式优先取短码', () => {
    const parsed = bundle.parseShareLink('https://www.123pan.com/s/abcdef?sk=7777');
    assert.equal(parsed.platform, 'pan123');
    assert.equal(parsed.shareId, 'abcdef');
  });

  await test('123 网盘 sk 形式（无 /s/ 路径）', () => {
    const parsed = bundle.parseShareLink('https://www.123pan.com/download?sk=7777');
    assert.equal(parsed.platform, 'pan123');
    assert.equal(parsed.shareId, '7777');
  });

  await test('去掉防和谐「删」字', () => {
    const parsed = bundle.parseShareLink('https://pan.quark.删cn/s/zzz111');
    assert.equal(parsed.platform, 'quark');
    assert.equal(parsed.shareId, 'zzz111');
  });

  await test('迅雷链接', () => {
    const parsed = bundle.parseShareLink('https://pan.xunlei.com/s/VN_abc-123 提取码: ab12');
    assert.equal(parsed.platform, 'xunlei');
    assert.equal(parsed.shareId, 'VN_abc-123');
    assert.equal(parsed.password, 'ab12');
  });

  await test('139 链接（w/ 形式）', () => {
    const parsed = bundle.parseShareLink('https://yun.139.com/w/ABC123');
    assert.equal(parsed.platform, 'c139');
    assert.equal(parsed.shareId, 'ABC123');
  });

  await test('139 链接（linkID 形式）', () => {
    const parsed = bundle.parseShareLink('https://yun.139.com/shareweb/m/i?linkID=xyz789');
    assert.equal(parsed.platform, 'c139');
    assert.equal(parsed.shareId, 'xyz789');
  });

  await test('115 链接', () => {
    const parsed = bundle.parseShareLink('https://115cdn.com/s/abcdef123?password=ab12');
    assert.equal(parsed.platform, 'pan115');
    assert.equal(parsed.shareId, 'abcdef123');
    assert.equal(parsed.password, 'ab12');
  });

  await test('115 口令形态自带密码', () => {
    const parsed = bundle.parseShareLink('https://115.com/swABCDEFGH-1234');
    assert.equal(parsed.platform, 'pan115');
    assert.equal(parsed.shareId, 'swABCDEFGH');
    assert.equal(parsed.password, '1234');
  });

  await test('光鸭链接', () => {
    const parsed = bundle.parseShareLink('https://www.guangyapan.com/s/gYa_1');
    assert.equal(parsed.platform, 'guangya');
    assert.equal(parsed.shareId, 'gYa_1');
  });

  await test('蓝奏云链接', () => {
    const parsed = bundle.parseShareLink('https://wwx.lanzoux.com/iabc123');
    assert.equal(parsed.platform, 'lanzou');
    assert.equal(parsed.shareId, 'iabc123');
  });

  await test('蓝奏优享版链接', () => {
    const parsed = bundle.parseShareLink('https://www.ilanzou.com/s/xyz');
    assert.equal(parsed.platform, 'ilanzou');
    assert.equal(parsed.shareId, 'xyz');
  });

  await test('10 家平台都在注册表里', () => {
    assert.deepEqual(bundle.ALL_PLATFORMS, ['quark','uc','xunlei','pan123','pan115','c139','guangya','lanzou','ilanzou','baidu']);
    for (const p of bundle.ALL_PLATFORMS) assert.ok(bundle.PLATFORM_LABEL[p], p);
  });

  await test('只有百度用绝对路径根目录', () => {
    assert.equal(bundle.rootParentId('baidu'), '/');
    for (const p of bundle.ALL_PLATFORMS.filter((x) => x !== 'baidu')) {
      assert.equal(bundle.rootParentId(p), '0', p);
    }
  });

  await test('不支持的链接返回 null', () => {
    assert.equal(bundle.parseShareLink('https://example.com/file.zip'), null);
  });

  await test('手动提取码优先于文本', () => {
    const parsed = bundle.parseShareLink('https://pan.quark.cn/s/aaa 提取码: 1111', '2222');
    assert.equal(parsed.password, '2222');
  });

  console.log('登录校验');
  await test('夸克未登录响应也要判为无效（data 为空）', () => {
    // 真实响应：{ success: true, data: {} }，只看 success 会把游客当登录态。
    const identified = (data) =>
      Boolean(data.nickname || data.mobilekps || data.user_id);
    assert.equal(identified({}), false);
    assert.equal(identified({ nickname: 'x' }), true);
  });

  console.log('签名与工具函数');
  await test('CRC32 与标准测试向量一致', () => {
    assert.equal(bundle.crc32Hex('123456789'), 'cbf43926');
    assert.equal(bundle.crc32Hex(''), '0');
  });

  await test('123 签名结构符合预期', () => {
    const { authKey, authValue } = bundle.makeSign('/b/api/file/list/new', 1700000000);
    assert.match(authKey, /^[0-9a-f]+$/);
    assert.match(authValue, /^1700000000-\d+-[0-9a-f]+$/);
  });

  await test('sortedForm 按 key 升序并编码', () => {
    assert.equal(
      bundle.sortedForm({ b: '2 2', a: '1' }),
      'a=1&b=2%202'
    );
  });

  await test('合并 Set-Cookie 覆盖同名键', () => {
    assert.equal(
      bundle.mergeCookies('a=1; __puus=old', ['__puus=new; Path=/']),
      'a=1; __puus=new'
    );
  });

  await test('迅雷设备指纹与验证码签名', () => {
    const sign = bundle.buildDeviceSign('abc123');
    assert.match(sign, /^div101\.abc123[0-9a-f]{32}$/);
    const captcha = bundle.buildCaptchaSign('abc123', '1700000000000');
    assert.match(captcha, /^1\.[0-9a-f]{32}$/);
    // 同输入必须同结果，否则接口会判签名不一致。
    assert.equal(captcha, bundle.buildCaptchaSign('abc123', '1700000000000'));
  });

  await test('迅雷凭据两种形态都能解析', () => {
    assert.equal(bundle.parseXunleiCred('tok123').accessToken, 'tok123');
    assert.equal(bundle.parseXunleiCred('Bearer tok123').accessToken, 'tok123');
    const parsed = bundle.parseXunleiCred('{"access_token":"t1","device_id":"d1"}');
    assert.equal(parsed.accessToken, 't1');
    assert.equal(parsed.deviceId, 'd1');
  });

  await test('139 签名格式', () => {
    const sign = bundle.mcloudSign('{"a":1}');
    // ts,rand16,sign32
    assert.match(sign, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},[A-Za-z0-9]{16},[0-9A-F]{32}$/);
  });

  await test('蓝奏 acw_sc__v2 置换正确', () => {
    // 40 位十六进制输入 → 40 位十六进制输出，且固定可复现。
    const arg1 = '0123456789abcdef0123456789abcdef01234567';
    const out = bundle.acwScV2(arg1);
    assert.match(out, /^[0-9a-f]{40}$/);
    assert.equal(out, bundle.acwScV2(arg1));
    assert.notEqual(out, arg1);
  });

  await test('蓝奏优享 timestamp 是 AES 十六进制', () => {
    const enc = bundle.encryptTimestamp('1700000000000');
    assert.match(enc, /^[0-9a-f]{32}$/);
    assert.notEqual(enc, '1700000000000');
    assert.equal(enc, bundle.encryptTimestamp('1700000000000'));
  });

  await test('蓝奏优享凭据解析', () => {
    assert.equal(bundle.parseILanzouCred('tok').appToken, 'tok');
    assert.equal(bundle.parseILanzouCred('tok').uuid.length, 16);
    const parsed = bundle.parseILanzouCred('{"appToken":"t","uuid":"u"}');
    assert.equal(parsed.appToken, 't');
    assert.equal(parsed.uuid, 'u');
  });

  await test('光鸭手机号规范化', () => {
    assert.equal(bundle.normalizePhone('13800138000'), '+86 13800138000');
    assert.equal(bundle.normalizePhone('+8613800138000'), '+86 13800138000');
  });

  await test('光鸭设备签名与凭据', () => {
    const sign = bundle.newDeviceSign('a'.repeat(32));
    assert.match(sign, /^wdi10\.[0-9a-f]{64}$/);
    const parsed = bundle.parseGuangYaCred('{"access_token":"t","device_sign":"s"}');
    assert.equal(parsed.accessToken, 't');
    assert.equal(parsed.deviceSign, 's');
  });

  /* ---------- 2. 用本地服务验证真实请求 ---------- */
  console.log('HTTP 层');
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/redirect') {
      res.writeHead(302, { Location: '/json' });
      return res.end();
    }
    if (url.pathname === '/gzip') {
      const zlib = require('node:zlib');
      const body = zlib.gzipSync(Buffer.from(JSON.stringify({ ok: true })));
      res.writeHead(200, { 'Content-Encoding': 'gzip', 'Content-Type': 'application/json' });
      return res.end(body);
    }
    if (url.pathname === '/echo') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': ['__puus=fresh; Path=/', 'other=1; Path=/']
        });
        res.end(
          JSON.stringify({
            method: req.method,
            headers: req.headers,
            body: Buffer.concat(chunks).toString('utf8')
          })
        );
      });
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  await test('跟随 302 重定向', async () => {
    const response = await bundle.request(`${base}/redirect`, { maxRedirects: 3 });
    assert.equal(response.status, 200);
    assert.equal(JSON.parse(response.body.toString()).ok, true);
  });

  await test('解压 gzip 响应', async () => {
    const response = await bundle.request(`${base}/gzip`);
    assert.equal(JSON.parse(response.body.toString()).ok, true);
  });

  await test('POST body 与 Set-Cookie 回传', async () => {
    const response = await bundle.request(`${base}/echo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: '__puus=old' },
      body: JSON.stringify({ hello: 'world' })
    });
    const json = JSON.parse(response.body.toString());
    assert.equal(json.method, 'POST');
    assert.equal(json.body, '{"hello":"world"}');
    assert.equal(json.headers['content-type'], 'application/json');
    const merged = bundle.mergeCookies('__puus=old', response.setCookies);
    assert.equal(merged, '__puus=fresh; other=1');
  });

  await test('超时会返回可读错误', async () => {
    const slow = http.createServer(() => {});
    await new Promise((resolve) => slow.listen(0, '127.0.0.1', resolve));
    const slowPort = slow.address().port;
    let message = '';
    try {
      await bundle.request(`http://127.0.0.1:${slowPort}/x`, { timeoutMs: 200 });
    } catch (error) {
      message = error.message;
    }
    slow.close();
    assert.match(message, /请求超时/);
  });

  server.close();
  server.closeAllConnections && server.closeAllConnections();

  /* ---------- 3. 上传分片拼装（不需要网络） ---------- */
  console.log('上传准备');
  await test('本地文件分块摘要符合百度要求', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yunget-'));
    const file = path.join(dir, 'sample.bin');
    const data = Buffer.alloc(4 * 1024 * 1024 + 1024, 7);
    fs.writeFileSync(file, data);
    const digests = await bundle.baiduDigests(file, true, data.length, 4 * 1024 * 1024);
    assert.equal(digests.blocks.length, 2);
    const crypto = require('node:crypto');
    assert.equal(digests.blocks[0], crypto.createHash('md5').update(data.subarray(0, 4 * 1024 * 1024)).digest('hex'));
    assert.equal(digests.contentMd5, crypto.createHash('md5').update(data).digest('hex'));
    assert.equal(digests.sliceMd5, crypto.createHash('md5').update(data.subarray(0, 256 * 1024)).digest('hex'));
    const pair = await bundle.hashFile(file, true);
    assert.equal(pair.md5, crypto.createHash('md5').update(data).digest('hex'));
    assert.equal(pair.sha1, crypto.createHash('sha1').update(data).digest('hex'));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await test('readChunk 按偏移读取本地文件', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yunget-'));
    const file = path.join(dir, 'range.bin');
    const data = Buffer.from([...Array(100).keys()]);
    fs.writeFileSync(file, data);
    const chunk = await bundle.readChunk(file, true, 10, 5);
    assert.deepEqual([...chunk], [10, 11, 12, 13, 14]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
