/** 展示与签名用的小工具：体积格式化、MIME 猜测、CRC32。 */

export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

const MIME_BY_EXT: Record<string, string> = {
  txt: 'text/plain',
  md: 'text/markdown',
  json: 'application/json',
  html: 'text/html',
  css: 'text/css',
  js: 'text/javascript',
  ts: 'text/plain',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  mp4: 'video/mp4',
  mkv: 'video/x-matroska',
  mp3: 'audio/mpeg',
  flac: 'audio/flac',
  pdf: 'application/pdf',
  zip: 'application/zip',
  '7z': 'application/x-7z-compressed',
  rar: 'application/vnd.rar',
  tar: 'application/x-tar',
  gz: 'application/gzip',
  apk: 'application/vnd.android.package-archive',
  exe: 'application/octet-stream',
  iso: 'application/x-iso9660-image'
};

export function guessMime(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot < 0) return 'application/octet-stream';
  return MIME_BY_EXT[name.slice(dot + 1).toLowerCase()] ?? 'application/octet-stream';
}

let crcTable: Uint32Array | null = null;

/** CRC32（IEEE 802.3），123 网盘的签名用它。 */
export function crc32Hex(input: string): string {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
      let value = i;
      for (let bit = 0; bit < 8; bit += 1) {
        value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
      }
      crcTable[i] = value >>> 0;
    }
  }
  const bytes = Buffer.from(input, 'utf8');
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return ((crc ^ 0xffffffff) >>> 0).toString(16);
}

/** 百度接口要求 key 升序、值编码后再把 `+` 还原成 `%20`。 */
export function sortedForm(params: Record<string, string>): string {
  return Object.keys(params)
    .sort()
    .map((key) => `${encodeForm(key)}=${encodeForm(params[key])}`)
    .join('&');
}

export function encodeForm(value: string): string {
  return encodeURIComponent(value).replace(/%7E/g, '~');
}

/** URL 查询串拼装：与 encodeURIComponent 一致，但保留 `+` 的编码差异。 */
export function buildQuery(params: Record<string, string | number | undefined>): string {
  return Object.keys(params)
    .filter((key) => params[key] !== undefined)
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(String(params[key]))}`)
    .join('&');
}

/** OSS/S3 的错误响应是 XML `<Error>`，可能带命名空间前缀，不能只看状态码。 */
export function xmlError(body: string): boolean {
  return /<(?:[\w-]+:)?Error(?:\s|>)/.test(body);
}

export function xmlValue(body: string, tag: string): string {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i').exec(body);
  return match ? match[1].trim() : '';
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
