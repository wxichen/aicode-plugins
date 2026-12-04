/**
 * 115 电脑端私有加解密（proapi 的 `data` 参数）。
 *
 * 两侧都只用 RSA 公钥指数做模幂：服务端用私钥「签」，客户端拿公钥就能「验回来」。
 * 因此不能用 Node 的 `crypto.publicEncrypt`（填充方向与标准 PKCS#1 不同），
 * 必须用 BigInt 自己算模幂。
 */

import { randomBytes } from 'node:crypto';

/** 144 字节密钥表，派生 key 时按 size 取固定位置。 */
const KEY_TABLE = Buffer.from([
  0xf0, 0xe5, 0x69, 0xae, 0xbf, 0xdc, 0xbf, 0x8a, 0x1a, 0x45, 0xe8, 0xbe, 0x7d, 0xa6, 0x73, 0xb8,
  0xde, 0x8f, 0xe7, 0xc4, 0x45, 0xda, 0x86, 0xc4, 0x9b, 0x64, 0x8b, 0x14, 0x6a, 0xb4, 0xf1, 0xaa,
  0x38, 0x01, 0x35, 0x9e, 0x26, 0x69, 0x2c, 0x86, 0x00, 0x6b, 0x4f, 0xa5, 0x36, 0x34, 0x62, 0xa6,
  0x2a, 0x96, 0x68, 0x18, 0xf2, 0x4a, 0xfd, 0xbd, 0x6b, 0x97, 0x8f, 0x4d, 0x8f, 0x89, 0x13, 0xb7,
  0x6c, 0x8e, 0x93, 0xed, 0x0e, 0x0d, 0x48, 0x3e, 0xd7, 0x2f, 0x88, 0xd8, 0xfe, 0xfe, 0x7e, 0x86,
  0x50, 0x95, 0x4f, 0xd1, 0xeb, 0x83, 0x26, 0x34, 0xdb, 0x66, 0x7b, 0x9c, 0x7e, 0x9d, 0x7a, 0x81,
  0x32, 0xea, 0xb6, 0x33, 0xde, 0x3a, 0xa9, 0x59, 0x34, 0x66, 0x3b, 0xaa, 0xba, 0x81, 0x60, 0x48,
  0xb9, 0xd5, 0x81, 0x9c, 0xf8, 0x6c, 0x84, 0x77, 0xff, 0x54, 0x78, 0x26, 0x5f, 0xbe, 0xe8, 0x1e,
  0x36, 0x9f, 0x34, 0x80, 0x5c, 0x45, 0x2c, 0x9b, 0x76, 0xd5, 0x1b, 0x8f, 0xcc, 0xc3, 0xb8, 0xf5
]);

const LONG_KEY = Buffer.from([0x78, 0x06, 0xad, 0x4c, 0x33, 0x86, 0x5d, 0x18, 0x4c, 0x01, 0x3f, 0x46]);

const RSA_N = BigInt(
  '0x8686980c0f5a24c4b9d43020cd2c22703ff3f450756529058b1cf88f09b86021' +
    '36477198a6e2683149659bd122c33592fdb5ad47944ad1ea4d36c6b172aad633' +
    '8c3bb6ac6227502d010993ac967d1aef00f0c8e038de2e4d3bc2ec368af2e9f1' +
    '0a6f1eda4f7262f136420c07c331b871bf139f74f3010e3c4fe57df3afb71683' +
    'e'
);
const RSA_E = 0x10001n;
const BLOCK_BYTES = 128;

/** out[i] = (seed[i % seed.length] + KEY_TABLE[size*i]) ^ KEY_TABLE[size*(size-1-i)] */
function deriveKey(seed: Buffer, size: number): Buffer {
  const out = Buffer.alloc(size);
  for (let i = 0; i < size; i += 1) {
    out[i] =
      ((seed[i % seed.length] + KEY_TABLE[size * i]) & 0xff) ^
      KEY_TABLE[size * (size - 1 - i)];
  }
  return out;
}

/** 前 offset 个字节用 key[i] 异或，其余按 (i-offset) 循环，保证首尾不错位。 */
function xorTransform(data: Buffer, key: Buffer): void {
  const offset = data.length % 4;
  for (let i = 0; i < data.length; i += 1) {
    const index = i < offset ? i % key.length : (i - offset) % key.length;
    data[i] ^= key[index];
  }
}

function modPow(base: bigint, exponent: bigint, modulus: bigint): bigint {
  let result = 1n;
  let value = base % modulus;
  let power = exponent;
  while (power > 0n) {
    if (power & 1n) result = (result * value) % modulus;
    value = (value * value) % modulus;
    power >>= 1n;
  }
  return result;
}

function bigintToFixed(value: bigint, length: number): Buffer {
  const hex = value.toString(16).padStart(length * 2, '0');
  // 极少数情况下模幂结果会多出一个前导字节，取末 length 字节。
  const full = Buffer.from(hex, 'hex');
  return full.length > length ? full.subarray(full.length - length) : full;
}

function bufferToBigint(value: Buffer): bigint {
  return BigInt(`0x${value.toString('hex') || '0'}`);
}

/** 每 128 字节一段做 RSA「加密」，逐段拼成 Base64。 */
function rsaEncode(plain: Buffer): Buffer {
  const chunks: Buffer[] = [];
  for (let offset = 0; offset < plain.length; offset += 117) {
    const chunk = plain.subarray(offset, Math.min(offset + 117, plain.length));
    const block = Buffer.alloc(BLOCK_BYTES);
    block[0] = 0x00;
    block[1] = 0x02;
    const separator = BLOCK_BYTES - chunk.length - 1;
    // PKCS#1 v1.5 Type 2 要求填充字节非零。
    for (let i = 2; i < separator; i += 1) {
      let byte = 0;
      while (byte === 0) byte = randomBytes(1)[0];
      block[i] = byte;
    }
    block[separator] = 0x00;
    chunk.copy(block, separator + 1);
    chunks.push(bigintToFixed(modPow(bufferToBigint(block), RSA_E, RSA_N), BLOCK_BYTES));
  }
  return Buffer.concat(chunks);
}

function rsaDecode(cipher: Buffer): Buffer {
  const chunks: Buffer[] = [];
  for (let offset = 0; offset < cipher.length; offset += BLOCK_BYTES) {
    const block = cipher.subarray(offset, offset + BLOCK_BYTES);
    if (block.length !== BLOCK_BYTES) throw new Error('115 密文块长度异常');
    const plain = bigintToFixed(modPow(bufferToBigint(block), RSA_E, RSA_N), BLOCK_BYTES);
    if (plain[0] !== 0x00 || (plain[1] !== 0x01 && plain[1] !== 0x02)) {
      throw new Error('115 密文头部校验失败');
    }
    let start = -1;
    for (let i = 2; i < BLOCK_BYTES; i += 1) {
      if (plain[i] === 0x00) {
        start = i + 1;
        break;
      }
    }
    if (start < 11 || start >= BLOCK_BYTES) throw new Error('115 密文分隔符异常');
    chunks.push(plain.subarray(start));
  }
  return Buffer.concat(chunks);
}

/** 自检用：私钥「加密」只用公钥模幂，所以 encode 后能原样 decode 回来。 */
export interface EncodedPayload {
  /** 表单里的 `data` 值。 */
  data: string;
  /** 响应要用同一把 key 解密。 */
  key: Buffer;
}

/** 原地反转字节序；Buffer#reverse 在部分运行时返回副本，不能依赖它的返回值。 */
function reverseInPlace(data: Buffer): void {
  for (let left = 0, right = data.length - 1; left < right; left += 1, right -= 1) {
    const byte = data[left];
    data[left] = data[right];
    data[right] = byte;
  }
}

/**
 * 对称混淆部分（XOR → 反转 → 长密钥 XOR）。
 *
 * 单独导出是为了能脱离 RSA 做往返验证：RSA 两侧都用公钥指数，
 * `encode → decode` 本身不自反（真实链路里由服务端用私钥反向还原）。
 */
export function symmetricEncode(data: Buffer, key: Buffer): void {
  xorTransform(data, deriveKey(key, 4));
  reverseInPlace(data);
  xorTransform(data, LONG_KEY);
}

export function symmetricDecode(data: Buffer, key: Buffer, salt: Buffer): void {
  xorTransform(data, deriveKey(salt, 12));
  reverseInPlace(data);
  xorTransform(data, deriveKey(key, 4));
}

/** 明文 JSON → 表单 data。 */
export function encode115(payload: string, key = randomBytes(16)): EncodedPayload {
  const body = Buffer.from(payload, 'utf8');
  symmetricEncode(body, key);
  const plain = Buffer.concat([key, body]);
  return { data: rsaEncode(plain).toString('base64'), key };
}

/** 响应 data → 明文 JSON。 */
export function decode115(encoded: string, key: Buffer): string {
  const cipher = Buffer.from(encoded.trim(), 'base64');
  if (cipher.length === 0 || cipher.length % BLOCK_BYTES !== 0) {
    throw new Error('115 响应密文长度异常');
  }
  const plain = rsaDecode(cipher);
  if (plain.length <= 16) throw new Error('115 响应明文长度异常');
  const salt = plain.subarray(0, 16);
  const body = Buffer.from(plain.subarray(16));
  symmetricDecode(body, key, salt);
  return body.toString('utf8');
}
