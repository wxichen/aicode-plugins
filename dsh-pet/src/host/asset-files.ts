import { hostCall } from '@jieapi/plugin-sdk';
import { CATALOG_JSON } from '../catalog-data';
import { ROLES_JSON } from '../roles-data';
import { roleAssetName } from '../core/roles';

export const BINARY_LIMIT = 512 * 1024;
// readBinary 最多 512 KiB；非末片按 3 的整倍数切分，Base64 可以直接拼接。
const PART_SIZE = 510 * 1024;
const DIR = 'data://assets';
const PARTS = `${DIR}/parts`;
const large = new Map<string, number>();
for (const item of CATALOG_JSON.items) {
  if (!item.core && item.bytes > BINARY_LIMIT) large.set(item.name, item.bytes);
}
for (const role of ROLES_JSON.roles) {
  for (const asset of role.assets) {
    if (role.bytes[asset] > BINARY_LIMIT) large.set(roleAssetName(role.id, asset), role.bytes[asset]);
  }
}

type FileEntry = {name: string; isDir: boolean; size: number; split?: boolean};
const partPath = (name: string, index: number) => index ? `${PARTS}/${name}.${index}` : `${DIR}/${name}.webm`;

export function checkWebm(bytes: Buffer, expected: number) {
  if (expected && bytes.length !== expected) throw new Error('素材长度与清单不一致');
  if (bytes.length < 64 || bytes.readUInt32BE(0) !== 0x1a45dfa3 || !bytes.includes('webm') ||
      (!bytes.includes('V_VP8') && !bytes.includes('V_VP9'))) throw new Error('需要 VP8 / VP9 WebM 素材');
}

export async function writeDownload(name: string, bytes: Buffer) {
  const count = large.has(name) ? Math.ceil(bytes.length / PART_SIZE) : 1;
  if (count > 1) await hostCall('host.fs.mkdir', {path: PARTS});
  // 首片最后写入，下载中断时不能让新素材出现在已安装列表。
  for (let i = count - 1; i >= 0; i--) {
    const chunk = count === 1 ? bytes : bytes.subarray(i * PART_SIZE, (i + 1) * PART_SIZE);
    const result = await hostCall<{ok?: boolean}>('host.fs.writeBinary', {
      path: partPath(name, i), base64: chunk.toString('base64')
    });
    if (result?.ok === false) throw new Error('素材写入失败');
  }
}

export async function readAsset(name: string): Promise<string> {
  const read = (index: number) => hostCall<{base64: string}>('host.fs.readBinary', {path: partPath(name, index)});
  let data = (await read(0)).base64;
  const size = large.get(name);
  if (!size || data?.length !== PART_SIZE * 4 / 3) return data;
  for (let offset = PART_SIZE; offset < size; offset += PART_SIZE) {
    const part = await read(offset / PART_SIZE);
    const expected = Math.min(PART_SIZE, size - offset);
    if (!part.base64 || Buffer.byteLength(part.base64, 'base64') !== expected) throw new Error('动画分片不完整，请修复素材');
    data += part.base64;
  }
  return data;
}

export async function assetFiles() {
  const list = async (path: string) => (await hostCall<{entries: FileEntry[]}>('host.fs.list', {path})).entries;
  const entries = await list(DIR);
  if (!entries.some(e => e.isDir && e.name === 'parts')) return entries;
  const tails = new Map((await list(PARTS)).filter(e => !e.isDir).map(e => [e.name, e.size]));
  return entries.map(file => {
    if (file.isDir || file.size !== PART_SIZE || !file.name.endsWith('.webm')) return file;
    const name = file.name.slice(0, -5);
    const total = large.get(name) || 0;
    let size = file.size;
    for (let offset = PART_SIZE; offset < total; offset += PART_SIZE) {
      size += tails.get(`${name}.${offset / PART_SIZE}`) || 0;
    }
    return {...file, size, split: true};
  });
}

export async function removeParts(name: string) {
  const size = large.get(name) || 0;
  for (let offset = PART_SIZE; offset < size; offset += PART_SIZE) {
    const path = partPath(name, offset / PART_SIZE);
    if ((await hostCall<{exists:boolean}>('host.fs.stat', {path})).exists) {
      const result = await hostCall<{ok?:boolean; deleted?:boolean}>('host.fs.delete', {path});
      if (result?.ok === false || result?.deleted === false) throw new Error('动画分片删除失败');
    }
  }
}
