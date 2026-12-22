#!/usr/bin/env node
/** 打包插件 zip：根目录为 plugin.json，排除源码与 node_modules。产物 dist-zip/{id}_{version}.zip */
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, statSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const manifest = JSON.parse(readFileSync(path.join(ROOT, 'plugin.json'), 'utf8'));
const files = new Set(['plugin.json']);
const addDir = (rel) => {
  const abs = path.join(ROOT, rel);
  if (!existsSync(abs)) return;
  const st = statSync(abs);
  if (st.isFile()) {
    files.add(rel.split(path.sep).join('/'));
    return;
  }
  for (const name of readdirSync(abs)) addDir(path.join(rel, name));
};
for (const dir of ['dist', 'schemas', 'skills', 'assets']) addDir(dir);

const crcTable = new Int32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c;
}
const crc32 = (buf) => {
  let c = -1;
  for (let i = 0; i < buf.length; i += 1) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
};

const rels = [...files].sort();
const chunks = [];
const central = [];
let offset = 0;
for (const rel of rels) {
  const data = readFileSync(path.join(ROOT, rel));
  const name = Buffer.from(rel, 'utf8');
  const crc = crc32(data);
  const deflated = deflateRawSync(data, { level: 9 });
  const useDeflate = deflated.length < data.length;
  const body = useDeflate ? deflated : data;
  const method = useDeflate ? 8 : 0;
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x0800, 6);
  local.writeUInt16LE(method, 8);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(body.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  chunks.push(local, name, body);
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0);
  cd.writeUInt16LE(20, 4);
  cd.writeUInt16LE(20, 6);
  cd.writeUInt16LE(0x0800, 8);
  cd.writeUInt16LE(method, 10);
  cd.writeUInt32LE(crc, 16);
  cd.writeUInt32LE(body.length, 20);
  cd.writeUInt32LE(data.length, 24);
  cd.writeUInt16LE(name.length, 28);
  cd.writeUInt32LE(offset, 42);
  central.push(Buffer.concat([cd, name]));
  offset += local.length + name.length + body.length;
}
const centralBuf = Buffer.concat(central);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(rels.length, 8);
end.writeUInt16LE(rels.length, 10);
end.writeUInt32LE(centralBuf.length, 12);
end.writeUInt32LE(offset, 16);
const outDir = path.join(ROOT, 'dist-zip');
mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, manifest.id + '_' + manifest.version + '.zip');
writeFileSync(outFile, Buffer.concat([...chunks, centralBuf, end]));
const size = statSync(outFile).size;
console.log('已打包 ' + rels.length + ' 个文件 -> ' + path.relative(ROOT, outFile) + ' (' + (size / 1024).toFixed(1) + ' KiB)');
