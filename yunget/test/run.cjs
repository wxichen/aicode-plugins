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

  console.log('\n写操作能力矩阵');
  await test('10 家都支持 mkdir/rename/delete', async () => {
    for (const platform of bundle.ALL_PLATFORMS) {
      for (const op of ['mkdir', 'rename', 'delete']) {
        assert.ok(bundle.opSupport(platform, op).supported, `${platform} 应支持 ${op}`);
      }
    }
  });

  await test('蓝奏优享不支持创建分享，蓝奏云不支持转存', async () => {
    assert.equal(bundle.opSupport('ilanzou', 'share').supported, false);
    assert.equal(bundle.opSupport('lanzou', 'transfer').supported, false);
    // 反过来这两家各自有的能力要保留
    assert.ok(bundle.opSupport('ilanzou', 'transfer').supported);
    assert.ok(bundle.opSupport('lanzou', 'share').supported);
  });

  await test('没有任何平台支持网盘内复制', async () => {
    for (const platform of bundle.ALL_PLATFORMS) {
      const support = bundle.opSupport(platform, 'copy');
      assert.equal(support.supported, false, `${platform} 不应声称支持复制`);
      assert.ok(support.reason, '不支持时要给出原因');
    }
  });

  await test('蓝奏云的移动只支持文件', async () => {
    const support = bundle.opSupport('lanzou', 'move');
    assert.equal(support.supported, true);
    assert.equal(support.fileOnly, true);
    // 其它平台移动不限文件
    assert.equal(bundle.opSupport('quark', 'move').fileOnly, undefined);
  });

  await test('supportedOps 与 opSupport 一致', async () => {
    for (const platform of bundle.ALL_PLATFORMS) {
      const listed = bundle.supportedOps(platform);
      for (const op of ['mkdir', 'rename', 'move', 'delete', 'share', 'transfer', 'copy']) {
        assert.equal(
          listed.includes(op),
          bundle.opSupport(platform, op).supported,
          `${platform}/${op} 两处判定不一致`
        );
      }
    }
  });

  console.log('\n目录导航');
  await test('上一级是回到第二级，不是跳回根目录', async () => {
    // 从根进入 A 再进入 B，此时停在 B（第三级，面包屑长度 2）
    const atSecond = [
      { id: 'A', name: '第一层' },
      { id: 'B', name: '第二层' }
    ];
    assert.equal(bundle.parentIdOf(atSecond), 'A', '从第三级点上一级应回到第二级 A');

    // 再往下一层，停在 C
    const atThird = [...atSecond, { id: 'C', name: '第三层' }];
    assert.equal(bundle.parentIdOf(atThird), 'B', '从第四级点上一级应回到第三级 B');

    // 只有在最顶层（面包屑只剩一项）时才回根
    assert.equal(bundle.parentIdOf([{ id: 'A', name: '第一层' }]), '0');
    assert.equal(bundle.parentIdOf([]), '0');
  });

  await test('百度上一级按路径截断', async () => {
    assert.equal(bundle.parentPathOf('/a/b/c'), '/a/b');
    assert.equal(bundle.parentPathOf('/a/b'), '/a');
    assert.equal(bundle.parentPathOf('/a'), '/');
    // 尾斜杠不能影响结果
    assert.equal(bundle.parentPathOf('/a/b/'), '/a');
  });

  console.log('\n左滑手势');
  await test('上下滚动不会被当成左滑', async () => {
    // 关键回归：纵向位移大于横向时必须判为 none，否则滚列表会误触删除
    assert.equal(bundle.swipeDirection(-40, 80), 'none');
    assert.equal(bundle.swipeDirection(-20, -90), 'none');
    assert.equal(bundle.swipeDirection(500, 20), 'right');
    assert.equal(bundle.swipeDirection(-500, 20), 'left');
  });

  await test('位移不够阈值不算滑动', async () => {
    assert.equal(bundle.swipeDirection(-10, 0), 'none');
    assert.equal(bundle.swipeDirection(29, 0), 'none');
    // 刚好到阈值才算
    assert.equal(bundle.swipeDirection(-bundle.SWIPE_THRESHOLD, 0), 'left');
  });

  await test('左滑展开自己，右滑只在展开时收起', async () => {
    const key = 'a\u0000x';
    // 左滑：即使当前展开的是别的条目，也改为展开自己
    let state = bundle.applySwipe({ swiped: null }, key, 'left');
    assert.equal(state.swiped, key);
    state = bundle.applySwipe({ swiped: 'other' }, key, 'left');
    assert.equal(state.swiped, key);

    // 右滑：只在自己已展开时收起，不误伤别的条目
    state = bundle.applySwipe({ swiped: key }, key, 'right');
    assert.equal(state.swiped, null);
    state = bundle.applySwipe({ swiped: 'other' }, key, 'right');
    assert.equal(state.swiped, 'other');
  });

  console.log('\n下载并发策略');
  await test('平台安全上限：百度 4 / 迅雷 8 / UC·115 16 / 其余 32', async () => {
    assert.equal(bundle.safeCapOf('baidu'), 4);
    assert.equal(bundle.safeCapOf('xunlei'), 8);
    assert.equal(bundle.safeCapOf('uc'), 16);
    assert.equal(bundle.safeCapOf('pan115'), 16);
    // 这些是「平台能容忍多少并发」，不是引擎能力；
    // aria2 自己会在 16 截断，gopeed 能用更多。
    assert.equal(bundle.safeCapOf('quark'), 32);
    // 未列出的平台退回引擎上限
    assert.equal(bundle.safeCapOf('unknown'), bundle.ARIA2_MAX_PER_SERVER);
  });

  await test('用户调高时被平台安全上限压住', async () => {
    const result = bundle.resolveThreads({
      platform: 'baidu',
      settings: { globalThreads: 16 }
    });
    assert.equal(result.connections, 4, '百度最多 4 条');
    assert.equal(result.source, 'safe-cap');
    assert.equal(result.cappedFrom, 16);
  });

  await test('用户调低时不会被抬回去', async () => {
    const result = bundle.resolveThreads({
      platform: 'quark',
      settings: { globalThreads: 2 }
    });
    assert.equal(result.connections, 2, '安全上限只向下压');
    assert.equal(result.source, 'global');
  });

  await test('平台覆盖值优先于全局值', async () => {
    const result = bundle.resolveThreads({
      platform: 'quark',
      settings: { globalThreads: 4, threadsByPlatform: { quark: 12 } }
    });
    assert.equal(result.connections, 12);
    assert.equal(result.source, 'platform-override');
  });

  await test('115 的 URL c= 参数是硬上限，优先于设置', async () => {
    const result = bundle.resolveThreads({
      platform: 'pan115',
      settings: { globalThreads: 16 },
      url: 'https://cdn.115.com/x?c=4&t=1'
    });
    assert.equal(result.connections, 4, '超出 c= 会直接 403，必须服从');
    assert.equal(result.source, 'url-cap');
  });

  await test('严格限流平台失败越多降得越狠，保底 1 条', async () => {
    for (let failures = 1; failures <= 4; failures += 1) {
      const result = bundle.resolveThreads({
        platform: 'xunlei',
        settings: { globalThreads: 8 },
        failures
      });
      assert.ok(result.connections >= 1, '不能降到 0');
      assert.ok(result.connections <= 8);
    }
    // 失败 1 次降到一半；失败 3 次以上最多降三次
    const once = bundle.resolveThreads({ platform: 'xunlei', settings: { globalThreads: 8 }, failures: 1 });
    assert.equal(once.connections, 4);
    const thrice = bundle.resolveThreads({ platform: 'xunlei', settings: { globalThreads: 8 }, failures: 3 });
    assert.equal(thrice.connections, 1);
  });

  await test('非严格限流平台失败不降档', async () => {
    const result = bundle.resolveThreads({
      platform: 'quark',
      settings: { globalThreads: 16 },
      failures: 3
    });
    assert.equal(result.connections, 16, '偶发错误不该把速度永久压低');
  });

  console.log('\n自适应并发');
  await test('起始档位是目标值的四分之一', async () => {
    assert.equal(bundle.initialConnections(16), 4);
    assert.equal(bundle.initialConnections(4), 1);
    assert.equal(bundle.initialConnections(1), 1);
  });

  await test('爬升计划最多三档，不支持 Range 时不做自适应', async () => {
    const plan = bundle.planFor(16, true);
    assert.deepEqual(plan.steps, [4, 8, 16]);
    assert.equal(plan.enabled, true);

    const noRange = bundle.planFor(16, false);
    assert.equal(noRange.enabled, false);
    assert.deepEqual(noRange.steps, [16]);

    // 目标本来就只有 1 条，没得爬
    assert.equal(bundle.planFor(1, true).enabled, false);
  });

  await test('速度提升明显才继续爬，不提升就停在上一档', async () => {
    const prev = { connections: 4, bytesPerSecond: 1_000_000 };
    // 提升 50%：继续
    assert.equal(bundle.judge(prev, { connections: 8, bytesPerSecond: 1_500_000 }), 'ascend');
    // 只提升 5%：停
    assert.equal(bundle.judge(prev, { connections: 8, bytesPerSecond: 1_050_000 }), 'settle');
    // 反而下降 30%：回退
    assert.equal(bundle.judge(prev, { connections: 8, bytesPerSecond: 700_000 }), 'stop');
  });

  await test('完整爬升流程：4 → 8 提升则继续，8 → 16 不提升则回退到 8', async () => {
    const plan = bundle.planFor(16, true);
    let state = bundle.startAdaptive(plan);
    assert.equal(state.index, 0);

    // 第一档 4 条，速度 1MB/s
    let decision = bundle.advance(plan, state, { connections: 4, bytesPerSecond: 1_000_000 });
    assert.equal(decision.connections, 8);
    assert.equal(decision.restart, true);
    state = decision.state;

    // 第二档 8 条，1.6MB/s（提升 60%）：继续爬到 16
    decision = bundle.advance(plan, state, { connections: 8, bytesPerSecond: 1_600_000 });
    assert.equal(decision.connections, 16);
    state = decision.state;

    // 第三档 16 条，1.65MB/s（比 8 只提升 3%）：应回到 8
    decision = bundle.advance(plan, state, { connections: 16, bytesPerSecond: 1_650_000 });
    assert.equal(decision.connections, 8, '多的连接没带来收益就退回更少连接');
    assert.equal(decision.restart, true);
    assert.equal(decision.state.done, true);
    assert.equal(decision.state.settled, 8);
  });

  await test('不支持 Range 时直接用目标值，不重启', async () => {
    const plan = bundle.planFor(16, false);
    const state = bundle.startAdaptive(plan);
    const decision = bundle.advance(plan, state, { connections: 16, bytesPerSecond: 0 });
    assert.equal(decision.connections, 16);
    assert.equal(decision.restart, false);
  });

  await test('并发提示：超过 aria2 单服务器上限时明确告知', async () => {
    assert.match(bundle.threadWarning(bundle.ARIA2_MAX_PER_SERVER + 1), /不会生效/);
    assert.match(bundle.threadWarning(bundle.ARIA2_MAX_PER_SERVER), /上限/);
    assert.equal(bundle.threadWarning(4), '');
  });

  console.log('\n引擎选择');
  await test('auto 按 aria2 → gopeed → curl 优先级选', async () => {
    assert.equal(bundle.pickEngine('auto', ['aria2', 'gopeed', 'curl']), 'aria2');
    assert.equal(bundle.pickEngine('auto', ['gopeed', 'curl']), 'gopeed');
    assert.equal(bundle.pickEngine('auto', ['curl']), 'curl');
  });

  await test('指定未安装的引擎会报错，不静默降级', async () => {
    let error = null;
    try {
      bundle.pickEngine('aria2', ['curl']);
    } catch (e) {
      error = e;
    }
    assert.ok(error, '必须抛错');
    assert.match(error.message, /没有 aria2c/);
  });

  await test('一个引擎都没装时报 NO_ENGINE', async () => {
    let error = null;
    try {
      bundle.pickEngine('auto', []);
    } catch (e) {
      error = e;
    }
    assert.ok(error);
    assert.match(error.message, /没有 aria2c、gopeed 或 curl/);
  });

  await test('有请求头时 gopeed 不可用', async () => {
    // gopeed CLI 不支持自定义请求头，网盘直链因此会 403
    assert.equal(bundle.gopeedCanHandle({}), true);
    assert.equal(bundle.gopeedCanHandle({ Referer: 'https://pan.quark.cn/' }), false);
    assert.equal(bundle.gopeedCanHandle({ Cookie: 'x=1' }), false);
    // 空值不算有效请求头
    assert.equal(bundle.gopeedCanHandle({ Referer: '' }), true);
  });

  await test('引擎可执行名与展示名对应正确', async () => {
    assert.equal(bundle.engineBinary('aria2'), 'aria2c');
    assert.equal(bundle.engineBinary('gopeed'), 'gopeed');
    assert.equal(bundle.engineBinary('curl'), 'curl');
    assert.match(bundle.engineLabel('gopeed'), /gopeed/);
  });

  console.log('\naria2 进度解析');
  await test('从 aria2 进度行取出真实已下载字节', async () => {
    // 回归：file-allocation=none 下 .part 是稀疏文件，stat.size 不可靠，
    // 进度改为从 aria2 自己的输出里取。
    assert.equal(bundle.parseAria2Received('[#3dbd05 1.3MiB/118MiB(1%) CN:8 DL:167KiB]'), 1363149);
    assert.equal(bundle.parseAria2Received('[#32ce32 64KiB/118MiB(0%) CN:4 DL:89KiB]'), 65536);
    assert.equal(bundle.parseAria2Received('[#abc 512B/118MiB(0%) CN:1 DL:1KiB]'), 512);
  });

  await test('多行进度取最后一次出现的值', async () => {
    const text = '[#a1 1KiB/2MiB(0%)]\n[#a1 900KiB/2MiB(44%)]';
    assert.equal(bundle.parseAria2Received(text), 921600);
  });

  await test('没有进度行时返回 null，交给 stat 兜底', async () => {
    assert.equal(bundle.parseAria2Received(''), null);
    assert.equal(bundle.parseAria2Received('Download Results:'), null);
  });

  console.log('\n各引擎的并发上限');
  await test('aria2 16、gopeed 35、curl 1', async () => {
    assert.equal(bundle.connectionCapFor('aria2'), 16);
    // 实测：-C 64 与 -C 128 峰值都是 35
    assert.equal(bundle.connectionCapFor('gopeed'), 35);
    assert.equal(bundle.connectionCapFor('curl'), 1);
    assert.equal(bundle.maxConfigurableFor('gopeed'), 35);
    assert.equal(bundle.maxConfigurableFor('aria2'), 16);
  });

  await test('选 gopeed 时允许设到 35，选 aria2 时封顶 16', async () => {
    // 同一份设置（例如 30），在不同引擎下结果不同
    const withGopeed = bundle.resolveThreads({
      platform: 'quark',
      settings: { globalThreads: 30 },
      engine: 'gopeed'
    });
    assert.equal(withGopeed.connections, 30, 'gopeed 能用 30 条');

    const withAria2 = bundle.resolveThreads({
      platform: 'quark',
      settings: { globalThreads: 30 },
      engine: 'aria2'
    });
    assert.equal(withAria2.connections, 16, 'aria2 封顶 16');
  });

  await test('gopeed 也受平台安全上限约束', async () => {
    const baidu = bundle.resolveThreads({
      platform: 'baidu',
      settings: { globalThreads: 30 },
      engine: 'gopeed'
    });
    assert.equal(baidu.connections, 4, '百度风控最严，换引擎也不能超过 4');
    assert.equal(baidu.source, 'safe-cap');
  });

  await test('并发提示按引擎区分', async () => {
    assert.match(bundle.threadWarning(20, 'aria2'), /aria2/);
    assert.match(bundle.threadWarning(40, 'gopeed'), /gopeed/);
    assert.match(bundle.threadWarning(8, 'curl'), /只用 1 条连接/);
  });

  console.log('\n按账号的并发背压');
  await test('同账号的两个任务共享一份预算', async () => {
    // 百度预算 4。第一个任务拿走了全部。
    const running = [{ jobId: 'a', group: 'baidu', connections: 4 }];
    assert.equal(bundle.usedConnections(running, 'baidu'), 4);

    const second = bundle.admit({
      desired: 4,
      budget: 4,
      running,
      group: 'baidu'
    });
    assert.equal(second.granted, 0, '预算已满，第二个任务应排队');
    assert.match(second.reason, /已用满/);
  });

  await test('预算够就放行，不够就排队而不是降速硬跑', async () => {
    const running = [{ jobId: 'a', group: 'quark', connections: 8 }];
    // 夸克预算 16，已用 8，还剩 8
    const fits = bundle.admit({ desired: 8, budget: 16, running, group: 'quark' });
    assert.equal(fits.granted, 8);

    // 需要 16 但只剩 8：不给部分，直接排队
    const notFits = bundle.admit({ desired: 16, budget: 16, running, group: 'quark' });
    assert.equal(notFits.granted, 0, '不拆分预算，避免速度不可预测');
    assert.match(notFits.reason, /只剩 8 条/);
  });

  await test('不同账号的预算互相独立', async () => {
    const running = [
      { jobId: 'a', group: 'baidu', connections: 4 },
      { jobId: 'b', group: 'xunlei', connections: 8 }
    ];
    // 夸克没有任何任务，应完全放行
    const quark = bundle.admit({ desired: 16, budget: 32, running, group: 'quark' });
    assert.equal(quark.granted, 16);
    assert.equal(bundle.usedConnections(running, 'quark'), 0);
  });

  await test('同组任务数也有上限', async () => {
    const three = [
      { jobId: '1', group: 'quark', connections: 1 },
      { jobId: '2', group: 'quark', connections: 1 },
      { jobId: '3', group: 'quark', connections: 1 }
    ];
    assert.equal(bundle.canAddTask(three, 'quark'), false, '已达 3 个任务上限');
    assert.equal(bundle.canAddTask(three, 'baidu'), true, '别的组不受影响');
    assert.equal(bundle.MAX_TASKS_PER_GROUP, 3);
  });

  await test('预算取平台上限与引擎能力的较小值', async () => {
    // 夸克平台容忍 32，但 aria2 只能 16
    assert.equal(bundle.groupBudget(32, 16), 16);
    // 百度只能 4，即使引擎能更多
    assert.equal(bundle.groupBudget(4, 35), 4);
  });

  await test('均分建议不会是 0', async () => {
    assert.equal(bundle.suggestShare(4, 2), 2);
    assert.equal(bundle.suggestShare(4, 8), 1, '任务比预算多时保底 1');
    assert.equal(bundle.suggestShare(4, 0), 4);
  });

  await test('完整调度：B 排队，A 结束后自动放行', async () => {
    // 模拟百度账号（预算 4）连续下两个文件的真实顺序
    const budget = bundle.groupBudget(bundle.safeCapOf('baidu'), 16);
    const desired = bundle.resolveThreads({
      platform: 'baidu',
      settings: { globalThreads: 16 },
      engine: 'aria2'
    }).connections;
    assert.equal(budget, 4);
    assert.equal(desired, 4);

    let running = [];

    // A 到达，预算够
    const a = bundle.admit({ desired, budget, running, group: 'baidu' });
    assert.equal(a.granted, 4, 'A 应启动');
    running.push({ jobId: 'A', group: 'baidu', connections: a.granted });

    // B 到达，预算被 A 占满
    const b2 = bundle.admit({ desired, budget, running, group: 'baidu' });
    assert.equal(b2.granted, 0, 'B 应排队，不能与 A 叠加成 8 条');

    // A 结束，预算释放
    running = [];
    const b3 = bundle.admit({ desired, budget, running, group: 'baidu' });
    assert.equal(b3.granted, 4, 'A 结束后 B 应被放行');
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
