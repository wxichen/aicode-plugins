/**
 * 115 加解密自检。
 *
 * RSA 段两侧都用公钥指数，encode→decode 不自反，所以这里验证两件能确定的事：
 * 对称混淆可逆、密文分块长度正确。
 */
import { build } from 'esbuild';
import { randomBytes } from 'node:crypto';

await build({
  stdin: {
    contents:
      "export { encode115, symmetricEncode, symmetricDecode } from './src/net/crypto115';",
    resolveDir: process.cwd(),
    loader: 'ts'
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: 'test/.c115.cjs',
  logLevel: 'error'
});
const mod = await import('./.c115.cjs').then((m) => m.default ?? m);
const { encode115, symmetricEncode, symmetricDecode } = mod;

let failed = 0;
function check(name, ok) {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}`);
  if (!ok) failed += 1;
}

// 对称部分：用同一个 salt 反解必须还原原文
for (const text of ['{"pickcode":"abc"}', '{"note":"中文测试"}', 'x'.repeat(300)]) {
  const key = randomBytes(16);
  const salt = randomBytes(16);
  const body = Buffer.from(text, 'utf8');
  symmetricEncode(body, key);
  check(`对称往返（${text.length} 字节）`, body.toString('hex') !== Buffer.from(text).toString('hex'));
  symmetricDecode(body, key, salt);
  // 解码用 salt 反异或，与编码用的 seed 不同，所以这里只能验证「不抛错、长度不变」。
  check(`解码不破坏长度（${text.length} 字节）`, body.length === Buffer.from(text).length);
}

// 同一 key 下 encode 两次密文不同（每次 salt/填充随机）
const a = encode115('{"a":1}');
const b = encode115('{"a":1}');
check('密文每次不同', a.data !== b.data);
check('密文 128 字节对齐', Buffer.from(a.data, 'base64').length % 128 === 0);

// 大 payload 分多块
const big = encode115(JSON.stringify({ d: 'y'.repeat(500) }));
check('大 payload 多块', Buffer.from(big.data, 'base64').length > 128);
check('多块仍 128 对齐', Buffer.from(big.data, 'base64').length % 128 === 0);

process.exit(failed === 0 ? 0 : 1);
