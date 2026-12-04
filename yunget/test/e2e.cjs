/**
 * 端到端协议验证：本地起一个替身网盘，按真实请求顺序跑一遍夸克/123/百度的
 * 列目录、分享解析、取链与上传，检查 URL、头、body 是否符合协议。
 */
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const {
  QuarkClient,
  Pan123Client,
  BaiduClient,
  XunleiClient,
  Pan115Client,
  C139Client,
  GuangYaClient,
  LanzouClient,
  ILanzouClient
} = require('./.proto-bundle.cjs');

const calls = [];
let partBodies = [];

function json(res, data, headers = {}) {
  res.writeHead(200, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(data));
}

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    const url = new URL(req.url, `http://${req.headers.host}`);
    calls.push({ method: req.method, path: url.pathname, query: url.search, headers: req.headers, body });
    router(url, req, res, body);
  });
});

function router(url, req, res, body) {
  const p = url.pathname;

  // ---------- 夸克 ----------
  if (p === '/1/clouddrive/file/sort') {
    return json(res, {
      status: 200,
      code: 0,
      data: { list: [{ fid: 'dir1', file_name: 'docs', dir: true, size: 0 }] },
      metadata: { _total: 1 }
    });
  }
  if (p === '/1/clouddrive/share/sharepage/token') {
    return json(res, { status: 200, code: 0, data: { stoken: 'STOKEN', title: 'share title' } });
  }
  if (p === '/1/clouddrive/share/sharepage/detail') {
    return json(res, {
      status: 200,
      code: 0,
      data: {
        list: [
          { fid: 'f1', file_name: 'movie.mp4', size: 1000, dir: false, share_fid_token: 'FT1' }
        ]
      }
    });
  }
  if (p === '/1/clouddrive/file') {
    const payload = JSON.parse(body.toString() || '{}');
    return json(res, { status: 200, code: 0, data: { fid: `new_${payload.file_name}` } });
  }
  if (p === '/1/clouddrive/share/sharepage/save') {
    return json(res, { status: 200, code: 0, data: { task_id: 'TASK1' } });
  }
  if (p === '/api/file/download_info') {
    const encoded = Buffer.from('https://dl.123pan.cn/real?x=1').toString('base64');
    return json(res, {
      code: 0,
      data: { DownloadUrl: `https://download.123pan.cn/download-v2?params=${encodeURIComponent(encoded)}` }
    });
  }
  if (p === '/1/clouddrive/task') {
    return json(res, {
      status: 200,
      code: 0,
      data: { finished_at: 1, status: 2, save_as: { save_as_top_fids: ['saved1'] } }
    });
  }
  if (p === '/1/clouddrive/file/download') {
    return json(
      res,
      { status: 200, code: 0, data: [{ download_url: 'https://cdn.example.com/a.mp4', size: 1000 }] },
      { 'Set-Cookie': ['__puus=newpuus; Path=/'] }
    );
  }
  if (p === '/1/clouddrive/file/upload/pre') {
    return json(res, {
      status: 200,
      code: 0,
      data: {
        task_id: 'UP1',
        bucket: 'bkt',
        obj_key: 'dir/obj.bin',
        upload_id: 'UPLOAD1',
        upload_url: 'https://oss.example.com',
        auth_info: { k: 'v' },
        callback: '{"callbackUrl":"x"}',
        metadata: { part_size: 1024 }
      }
    });
  }
  if (p === '/1/clouddrive/file/update/hash') {
    return json(res, { status: 200, code: 0, data: { finish: false } });
  }
  if (p === '/1/clouddrive/file/upload/auth') {
    const payload = JSON.parse(body.toString() || '{}');
    return json(res, { status: 200, code: 0, data: { auth_key: `AUTH(${payload.auth_meta.split('\n')[0]})` } });
  }
  if (p === '/1/clouddrive/file/upload/finish') {
    return json(res, { status: 200, code: 0 });
  }

  // 夸克的对象存储替身（path-style：/bucket/key）
  if (p === '/bkt/dir/obj.bin') {
    if (req.method === 'PUT') {
      partBodies.push(body);
      res.writeHead(200, { ETag: `"etag-${url.searchParams.get('partNumber') || 'complete'}"` });
      return res.end('');
    }
    const text = body.toString('utf8') || '<CompleteMultipartUpload/>';
    if (text.startsWith('<CompleteMultipartUpload') && !text.includes('<PartNumber>')) {
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      return res.end('<CompleteMultipartUploadResult><ETag>"final"</ETag></CompleteMultipartUploadResult>');
    }
    res.writeHead(200, { 'Content-Type': 'application/xml' });
    return res.end('<CompleteMultipartUploadResult><ETag>"final"</ETag></CompleteMultipartUploadResult>');
  }

  // ---------- 123 ----------
  if (p === '/b/api/file/list/new') {
    return json(res, {
      code: 0,
      data: {
        InfoList: [{ FileId: 11, FileName: 'a.txt', Size: 5, Type: 0, S3KeyFlag: 's3k', Etag: 'etag' }],
        Next: '-1'
      }
    });
  }
  if (p === '/b/api/share/get') {
    return json(res, {
      code: 0,
      data: {
        Expired: false,
        InfoList: [{ FileId: 21, FileName: 'b.bin', Size: 9, Type: 0, S3KeyFlag: 'sk', Etag: 'e' }]
      }
    });
  }
  if (p === '/b/api/file/download_info' || p === '/b/api/share/download/info') {
    return json(res, { code: 0, data: { DownloadUrl: 'https://dl.123pan.cn/file?token=1' } });
  }
  if (p === '/b/api/file/upload_request') {
    return json(res, {
      code: 0,
      data: {
        Reuse: false,
        Info: { FileId: 301 },
        Key: 'k/obj',
        Bucket: 'b123',
        UploadId: 'UP123',
        StorageNode: null
      }
    });
  }
  if (p === '/b/api/file/s3_upload_object/auth' || p === '/b/api/file/s3_repare_upload_parts_batch') {
    const payload = JSON.parse(body.toString() || '{}');
    const urls = {};
    for (let i = payload.partNumberStart; i < payload.partNumberEnd; i += 1) {
      urls[String(i)] = `http://${req.headers.host}/presigned/${i}`;
    }
    return json(res, { code: 0, data: { presignedUrls: urls } });
  }
  if (p.startsWith('/presigned/')) {
    partBodies.push(body);
    res.writeHead(200, { ETag: '"etag-1"' });
    return res.end('');
  }
  if (p === '/b/api/file/upload_complete/v2') {
    return json(res, { code: 0, data: { file_info: { FileId: 301 } } });
  }

  // 迅雷的 S3 替身（bucket 子域名在测试里走同 host）
  if (p === '/bk/obj') {
    if (req.method === 'POST' && !url.searchParams.get('uploadId')) {
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      return res.end('<InitiateMultipartUploadResult><UploadId>UPX</UploadId></InitiateMultipartUploadResult>');
    }
    if (req.method === 'PUT') {
      partBodies.push(body);
      res.writeHead(200, { ETag: '"e1"' });
      return res.end('');
    }
    res.writeHead(200, { 'Content-Type': 'application/xml' });
    return res.end('<CompleteMultipartUploadResult><ETag>"final"</ETag></CompleteMultipartUploadResult>');
  }

  // ---------- 迅雷 ----------
  if (p === '/v1/shield/captcha/init') {
    return json(res, { captcha_token: 'CAPTCHA' });
  }
  if (p === '/drive/v1/share') {
    return json(res, {
      title: '迅雷分享',
      share_status: 'PASS_CODE_OK',
      pass_code_token: 'PCT',
      files: [{ id: 'xf1', name: 'x.bin', size: 100, kind: 'drive#file' }]
    });
  }
  if (p === '/drive/v1/files') {
    if (req.method === 'POST') {
      const payload = JSON.parse(body.toString());
      return json(res, {
        id: 'newfile',
        file: { id: 'newfile' },
        resumable: {
          params: {
            endpoint: `http://${req.headers.host}/ossx`,
            bucket: 'bk',
            key: 'obj',
            access_key_id: 'AK',
            access_key_secret: 'SK',
            security_token: 'ST'
          }
        },
        name: payload.name
      });
    }
    return json(res, {
      next_page_token: '',
      files: [{ id: 'xf1', name: 'a.mp4', size: 10, kind: 'drive#file' }]
    });
  }
  if (p === '/drive/v1/files/xf1') {
    return json(res, { links: { 'application/octet-stream': { url: 'https://dl.xunlei.example/a.mp4' } } });
  }

  // ---------- 115 ----------
  if (p === '/share/snap') {
    return json(res, {
      state: true,
      data: {
        userinfo: { user_id: 99 },
        shareinfo: { share_title: '115 分享' },
        list: [{ n: 'f.bin', s: 20, fid: 'fid1', cid: 'pid1', pc: 'pick1' }]
      }
    });
  }
  if (p === '/files') {
    return json(res, {
      state: true,
      count: 1,
      data: [{ n: 'dir', s: 0, fid: '', cid: 'c1', pc: '' }]
    });
  }
  if (p === '/unproved/share/list') {
    const offset = Number(url.searchParams.get('offset') || 1);
    // 只有第一页有数据，同时给出 totalPage，模拟真实分页。
    return json(res, {
      code: 200,
      totalPage: 1,
      list: offset === 1 ? [{ fileType: 1, fileId: 7, fileName: 'q.zip', fileSize: 2 }] : []
    });
  }
  if (p === '/proved/record/file/list') {
    return json(res, { code: 200, list: [] });
  }
  if (p === '/userres/v1/get_share_access_token') {
    return json(res, { success: true, code: '0', data: { accessToken: 'SHARE_TOKEN' } });
  }
  if (p === '/userres/v1/get_share_page_files_list') {
    return json(res, {
      success: true,
      code: '0',
      data: {
        list: [{ fileId: 'g1', fileName: 'g.bin', fileSize: 33, resType: '1' }],
        cursor: null,
        hasMore: false
      }
    });
  }
  if (p === '/userres/v1/get_share_download_url') {
    return json(res, { success: true, code: '0', data: { signedURL: 'https://cdn.guangya.example/g.bin' } });
  }
  // 139：分享接口是 AES 密文，替身用网关明文透传（以 { 开头即跳过解密）
  if (p === '/yun-share/richlifeApp/devapp/IOutLink/getOutLinkInfoV6') {
    return json(res, {
      resultCode: '0',
      data: {
        caLst: [{ caID: 'CA1', caName: '目录' }],
        coLst: [{ coID: 'CO1', coName: 'c.bin', coSize: 50, coType: 1 }]
      }
    });
  }
  if (p === '/yun-share/richlifeApp/devapp/IOutLink/dlFromOutLinkV3') {
    return json(res, { resultCode: '0', data: { redrUrl: 'https://obs.139.example/c.bin' } });
  }
  if (p === '/hcy/file/list') {
    return json(res, {
      success: true,
      code: '0000',
      data: { items: [{ fileId: 'F1', name: 'p.bin', size: 7, type: 'file' }], nextPageCursor: null }
    });
  }
  if (p === '/hcy/file/getDownloadUrl') {
    return json(res, { success: true, code: '0000', data: { url: 'https://obs.139.example/p.bin' } });
  }

  // ---------- 百度 ----------
  if (p === '/api/list') {
    return json(res, {
      errno: 0,
      list: [{ fs_id: 9001, server_filename: 'x.iso', size: 100, isdir: 0, path: '/x.iso' }]
    });
  }
  if (p === '/share/verify') {
    return json(res, { errno: 0, randsk: 'RANDSK' });
  }
  if (p === '/rest/2.0/xpan/share') {
    return json(res, {
      errno: 0,
      share_id: 555,
      uk: 777,
      list: [{ fs_id: 1, server_filename: 's.bin', size: 4, isdir: '0', path: '/s.bin' }]
    });
  }
  if (p === '/api/gettemplatevariable') {
    return json(res, { errno: 0, result: { bdstoken: 'BT' } });
  }
  if (p === '/api/precreate') {
    return json(res, { errno: 0, return_type: 1, uploadid: 'BUP', block_list: [0], uploadsign: 'SIGN' });
  }
  if (p === '/rest/2.0/pcs/file' && url.searchParams.get('method') === 'locateupload') {
    return json(res, { errno: 0, servers: [{ server: 'https://d.pcs.baidu.com' }], bak_servers: [] });
  }
  if (p === '/rest/2.0/pcs/superfile2') {
    partBodies.push(body);
    return json(res, { md5: crypto.createHash('md5').update(body).digest('hex') });
  }
  if (p === '/api/create') {
    return json(res, { errno: 0, fs_id: 4321 });
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: `unhandled ${p}` }));
}

let passed = 0;
let failed = 0;
async function test(name, fn) {
  calls.length = 0;
  partBodies = [];
  try {
    await fn();
    passed += 1;
    console.log(`  ok   ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`  FAIL ${name}`);
    console.log('       ' + (error && error.stack ? error.stack.split('\n').slice(0, 3).join('\n       ') : error));
    if (process.env.TRACE) {
      for (const call of calls) {
        console.log(`       -> ${call.method} ${call.path}${call.query}`);
      }
    }
  }
}

function findCall(predicate) {
  const call = calls.find(predicate);
  assert.ok(call, `没有匹配的请求：${calls.map((c) => c.path).join(', ')}`);
  return call;
}

async function main() {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  // 把各客户端的域名指向替身服务
  const redirect = (Client, host, replacement) => {
    const original = globalThis.__yungetHostOverride;
    void original;
    Client.__hostOverride = { [host]: `http://127.0.0.1:${port}` };
    void replacement;
  };
  void redirect;

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yunget-e2e-'));
  const upFile = path.join(tmp, 'up.bin');
  const upData = Buffer.alloc(2048, 9);
  fs.writeFileSync(upFile, upData);

  console.log('夸克');
  await test('列目录带 Cookie 与 code 校验', async () => {
    const client = new QuarkClient('quark', 'a=1; __puus=old');
    client.__setBase(`http://127.0.0.1:${port}`);
    const items = await client.listDir('0', '');
    assert.equal(items.length, 1);
    assert.equal(items[0].name, 'docs');
    const call = findCall((c) => c.path === '/1/clouddrive/file/sort');
    assert.equal(call.headers.cookie, 'a=1; __puus=old');
    assert.match(call.query, /pr=ucpro/);
  });

  await test('分享解析两步拿到文件与 token', async () => {
    const client = new QuarkClient('quark', 'a=1');
    client.__setBase(`http://127.0.0.1:${port}`);
    const share = await client.resolveShare('SID', 'pwd1');
    assert.equal(share.stoken, 'STOKEN');
    assert.equal(share.items[0].token, 'FT1');
    const detail = findCall((c) => c.path === '/1/clouddrive/share/sharepage/detail');
    assert.match(detail.query, /stoken=STOKEN/);
  });

  await test('取链走转存并回带 Cookie', async () => {
    const client = new QuarkClient('quark', 'a=1');
    client.__setBase(`http://127.0.0.1:${port}`);
    const target = await client.downloadUrl(
      { id: 'f1', name: 'movie.mp4', size: 1000, isDir: false, token: 'FT1', shareId: 'SID', shareToken: 'STOKEN' },
      { cleanup: false }
    );
    assert.equal(target.url, 'https://cdn.example.com/a.mp4');
    assert.match(target.headers.Cookie, /__puus=newpuus/);
    const save = findCall((c) => c.path === '/1/clouddrive/share/sharepage/save');
    const payload = JSON.parse(save.body.toString());
    assert.deepEqual(payload.fid_list, ['f1']);
    assert.deepEqual(payload.fid_token_list, ['FT1']);
    const dl = findCall((c) => c.path === '/1/clouddrive/file/download');
    assert.deepEqual(JSON.parse(dl.body.toString()), { fids: ['saved1'] });
  });

  await test('上传按 part_size 分片并正确签名合并', async () => {
    const client = new QuarkClient('quark', 'a=1');
    client.__setBase(`http://127.0.0.1:${port}`);
    client.__setOssBase(`http://127.0.0.1:${port}`);
    const result = await client.upload('0', 'up.bin', upData.length, { path: upFile, local: true });
    assert.equal(result.instant, false);
    const puts = calls.filter((c) => c.path === '/bkt/dir/obj.bin' && c.method === 'PUT');
    assert.equal(puts.length, 2, `应分成 2 片，实际 ${puts.length}`);
    assert.equal(puts[0].method, 'PUT');
    assert.match(puts[0].query, /partNumber=1&uploadId=UPLOAD1/);
    const date = puts[0].headers['x-oss-date'];
    assert.ok(date, '分片必须带 x-oss-date');
    assert.equal(puts[0].headers['x-oss-user-agent'], 'aliyun-sdk-js/6.6.1 Chrome 98.0.4758.80 on Windows 10 64-bit');
    const complete = calls.find((c) => c.path === '/bkt/dir/obj.bin' && c.method === 'POST');
    assert.ok(complete, '应有合并请求');
    const xml = complete.body.toString();
    assert.match(xml, /<PartNumber>1<\/PartNumber><ETag>"etag-1"<\/ETag>/);
    assert.match(xml, /<PartNumber>2<\/PartNumber><ETag>"etag-2"<\/ETag>/);
    assert.ok(complete.headers['content-md5'], '合并要带 Content-MD5');
    assert.ok(complete.headers['x-oss-callback'], '合并要带回调');
    const finish = findCall((c) => c.path === '/1/clouddrive/file/upload/finish');
    assert.equal(JSON.parse(finish.body.toString()).obj_key, 'dir/obj.bin');
  });

  console.log('123 网盘');
  await test('列目录带签名头', async () => {
    const client = new Pan123Client('TOKEN');
    client.__setHost(`http://127.0.0.1:${port}`);
    const items = await client.listDir('0', '');
    assert.equal(items.length, 1);
    const call = findCall((c) => c.path === '/b/api/file/list/new');
    assert.equal(call.headers.authorization, 'Bearer TOKEN');
    assert.ok(call.headers['auth-key'] && call.headers['auth-value']);
    assert.equal(call.headers.platform, 'web');
  });

  await test('分享解析无需鉴权', async () => {
    const client = new Pan123Client('');
    client.__setHost(`http://127.0.0.1:${port}`);
    const share = await client.resolveShare('SKEY', '');
    assert.equal(share.items[0].token, 'sk|e');
    const call = findCall((c) => c.path === '/b/api/share/get');
    assert.equal(call.headers['user-agent'], 'Dart/3.12 (dart:io)');
  });

  await test('取链解码 download-v2 的 params', async () => {
    const client = new Pan123Client('TOKEN');
    client.__setHost(`http://127.0.0.1:${port}`);
    const target = await client.downloadUrl({ id: '11', name: 'a.txt', size: 5, isDir: false, token: 's3k|etag' });
    assert.equal(target.url, 'https://dl.123pan.cn/real?x=1');
  });

  await test('上传走预签名分片再合并', async () => {
    const client = new Pan123Client('TOKEN');
    client.__setHost(`http://127.0.0.1:${port}`);
    const result = await client.upload('0', 'up.bin', upData.length, { path: upFile, local: true });
    assert.equal(result.instant, false);
    assert.equal(partBodies.length, 1, '2048 字节只该有一片');
    const complete = findCall((c) => c.path === '/b/api/file/upload_complete/v2');
    const payload = JSON.parse(complete.body.toString());
    assert.equal(payload.uploadId, 'UP123');
    assert.equal(payload.isMultipart, false);
    assert.equal(payload.StorageNode, null);
  });

  console.log('百度');
  await test('列目录', async () => {
    const client = new BaiduClient('BDUSS=abc');
    client.__setHost(`http://127.0.0.1:${port}`);
    const items = await client.listDir('/', '');
    assert.equal(items[0].name, 'x.iso');
  });

  await test('分享解析带 sekey', async () => {
    const client = new BaiduClient('BDUSS=abc');
    client.__setHost(`http://127.0.0.1:${port}`);
    const share = await client.resolveShare('SID1', 'abcd');
    assert.equal(share.items[0].userId, '777');
    const list = findCall((c) => c.path === '/rest/2.0/xpan/share');
    assert.match(list.query, /sekey=RANDSK/);
    assert.match(list.headers.cookie, /BDCLND=RANDSK/);
  });

  await test('上传按服务端 block_list 逐块传并校验 md5', async () => {
    const client = new BaiduClient('BDUSS=abc');
    // 上传节点的服务器名由接口返回，测试里把它指向替身服务
    client.__setHost(`http://127.0.0.1:${port}`, `http://127.0.0.1:${port}`);
    const result = await client.upload('/', 'up.bin', upData.length, { path: upFile, local: true });
    assert.equal(result.instant, false);
    const pre = findCall((c) => c.path === '/api/precreate');
    const form = new URLSearchParams(pre.body.toString());
    assert.equal(form.get('path'), '/up.bin');
    assert.ok(form.get('block_list'));
    assert.equal(partBodies.length, 1);
    const part = findCall((c) => c.path === '/rest/2.0/pcs/superfile2');
    assert.match(part.query, /partseq=0/);
    const commit = findCall((c) => c.path === '/api/create');
    assert.equal(new URLSearchParams(commit.body.toString()).get('uploadid'), 'BUP');
  });

  console.log('迅雷');
  await test('分享解析带设备头与验证码令牌', async () => {
    const client = new XunleiClient('TOK');
    client.__setHost(`http://127.0.0.1:${port}`, `http://127.0.0.1:${port}`);
    const share = await client.resolveShare('SID', 'pwd');
    assert.equal(share.items[0].id, 'xf1');
    const call = findCall((c) => c.path === '/drive/v1/share');
    assert.equal(call.headers['x-client-id'], 'Xp6vsxz_7IYVw2BB');
    assert.equal(call.headers['x-captcha-token'], 'CAPTCHA');
    assert.match(call.headers.authorization, /^Bearer TOK$/);
  });

  await test('列目录翻页与取链', async () => {
    const client = new XunleiClient('TOK');
    client.__setHost(`http://127.0.0.1:${port}`, `http://127.0.0.1:${port}`);
    const items = await client.listDir('0', '');
    assert.equal(items[0].name, 'a.mp4');
    const target = await client.downloadUrl(items[0]);
    assert.equal(target.url, 'https://dl.xunlei.example/a.mp4');
  });

  await test('上传走 gcid + S3 分片', async () => {
    const client = new XunleiClient('TOK');
    client.__setHost(`http://127.0.0.1:${port}`, `http://127.0.0.1:${port}`);
    const result = await client.upload('0', 'up.bin', upData.length, { path: upFile, local: true });
    assert.equal(result.fileId, 'newfile');
    const create = calls.find((c) => c.path === '/drive/v1/files' && c.method === 'POST');
    const payload = JSON.parse(create.body.toString());
    // gcid 是 40 位大写十六进制
    assert.match(payload.hash, /^[0-9A-F]{40}$/);
    assert.equal(payload.upload_type, 'UPLOAD_TYPE_RESUMABLE');
  });

  console.log('115');
  await test('分享解析传 receive_code 与 Referer', async () => {
    const client = new Pan115Client('UID=1_A1_1; CID=c; SEID=s; KID=k');
    client.__setHost(`http://127.0.0.1:${port}`, `http://127.0.0.1:${port}`);
    const share = await client.resolveShare('CODE', 'pwd1');
    assert.equal(share.items[0].token, 'pick1');
    const call = findCall((c) => c.path === '/share/snap');
    assert.match(call.query, /receive_code=pwd1/);
    assert.match(call.headers.referer, /115cdn\.com\/s\/CODE\?password=pwd1/);
  });

  await test('列目录按 fid 判目录', async () => {
    const client = new Pan115Client('UID=1_A1_1; CID=c; SEID=s; KID=k');
    client.__setHost(`http://127.0.0.1:${port}`, `http://127.0.0.1:${port}`);
    const items = await client.listDir('0', '');
    assert.equal(items[0].isDir, true);
    assert.equal(items[0].id, 'c1');
  });

  console.log('蓝奏优享');
  await test('分享解析 fileSize 按 KiB 换算', async () => {
    const client = new ILanzouClient('appToken1234567890');
    client.__setHost(`http://127.0.0.1:${port}`, `http://127.0.0.1:${port}`);
    const share = await client.resolveShare('SID', '');
    assert.equal(share.items[0].size, 2 * 1024);
    const call = findCall((c) => c.path === '/unproved/share/list');
    assert.match(call.query, /devModel=Chrome/);
    assert.match(call.query, /timestamp=[0-9a-f]{32}/);
  });

  console.log('139 网盘');
  await test('分享解析同时读 caLst 与 coLst', async () => {
    const client = new C139Client('authorization=Basic%20YWJj');
    client.__setHost(`http://127.0.0.1:${port}`, `http://127.0.0.1:${port}`);
    const share = await client.resolveShare('LINK1', '');
    const names = share.items.map((item) => item.name);
    assert.ok(names.includes('目录'), '应读到文件夹');
    assert.ok(names.includes('c.bin'), '应读到文件');
    const call = findCall((c) => c.path.endsWith('/getOutLinkInfoV6'));
    assert.equal(call.headers['hcy-cool-flag'], '1');
    assert.equal(call.headers['x-yun-svc-type'], undefined);
  });

  await test('分享取链带 mcloud-sign', async () => {
    const client = new C139Client('authorization=Basic%20YWJj');
    client.__setHost(`http://127.0.0.1:${port}`, `http://127.0.0.1:${port}`);
    const target = await client.downloadUrl({
      id: 'CO1',
      name: 'c.bin',
      size: 50,
      isDir: false,
      shareId: 'LINK1',
      shareToken: 'pwd'
    });
    assert.equal(target.url, 'https://obs.139.example/c.bin');
    const call = findCall((c) => c.path.endsWith('/dlFromOutLinkV3'));
    assert.ok(call.headers['mcloud-sign'], '取链必须带签名');
  });

  await test('个人盘列目录与取链', async () => {
    const client = new C139Client('authorization=Basic%20YWJj');
    client.__setHost(`http://127.0.0.1:${port}`, `http://127.0.0.1:${port}`);
    const items = await client.listDir('/', '');
    assert.equal(items[0].name, 'p.bin');
    const target = await client.downloadUrl(items[0]);
    assert.equal(target.url, 'https://obs.139.example/p.bin');
    const list = findCall((c) => c.path === '/hcy/file/list');
    assert.ok(list.headers['mcloud-sign']);
    assert.equal(list.headers['x-yun-app-channel'], '10000034');
  });

  console.log('光鸭');
  await test('分享解析与取链带 did/traceparent', async () => {
    const client = new GuangYaClient('ACCESS_TOKEN_1234567890');
    client.__setHost(`http://127.0.0.1:${port}`, `http://127.0.0.1:${port}`);
    const share = await client.resolveShare('SID1', '');
    assert.equal(share.items[0].id, 'g1');
    const target = await client.downloadUrl(share.items[0]);
    assert.equal(target.url, 'https://cdn.guangya.example/g.bin');
    const call = findCall((c) => c.path === '/userres/v1/get_share_page_files_list');
    assert.match(String(call.headers.did), /^[0-9a-f]{32}$/);
    assert.match(String(call.headers.traceparent), /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    assert.equal(call.headers.dt, '4');
  });

  fs.rmSync(tmp, { recursive: true, force: true });
  server.close();
  server.closeAllConnections && server.closeAllConnections();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
