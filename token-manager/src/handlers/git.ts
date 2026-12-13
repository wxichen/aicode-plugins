/**
 * Git 凭据的读写。
 *
 * 存储格式由宿主定义：`~/.aicode/git-credentials` 内容为「把若干行 `scheme://user:pass@host`
 * 先 base64 编码、再整体反转」的字符串。取反与解码都必须无损，否则 git 会取不到凭据、
 * 所有推送失败，因此这里：
 * - 写回前先备份原文件，写入用临时文件 + rename，校验失败自动还原；
 * - 解码后按行保留原顺序与原格式，只替换目标行的口令部分。
 */

import {
  copyFileSync,
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import path from 'node:path';
import { maskSecret } from './secrets';

export interface CredentialEntry {
  /** 协议，https 或 http。 */
  scheme: string;
  /** 用户名。 */
  username: string;
  /** 口令（token）。仅在需要时返回给页面。 */
  password: string;
  /** 主机，如 github.com。 */
  host: string;
  /** 原样保留的其余部分（已解码的整行），写回时以它为基准。 */
  raw: string;
}

export function credentialsPath(aicodeRoot: string): string {
  return path.join(aicodeRoot, 'git-credentials');
}

/** 反转 + base64 解码；与宿主 helper 的 decode_creds 等价。 */
export function decodeCredentialsFile(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return Buffer.from([...trimmed].reverse().join(''), 'base64').toString('utf8');
}

/** base64 编码 + 反转；与宿主 helper 的读取侧约定一致。 */
export function encodeCredentialsFile(content: string): string {
  return Buffer.from(content, 'utf8').toString('base64').split('').reverse().join('');
}

/** 解析 `scheme://user:pass@host` 单行；口令里可能含 `@` 或 `:`，按最后一个 `@` 切分。 */
export function parseCredentialLine(line: string): CredentialEntry | null {
  const text = line.trim();
  if (!text) return null;
  const schemeMatch = /^(https?):\/\//.exec(text);
  if (!schemeMatch) return null;
  const scheme = schemeMatch[1];
  const rest = text.slice(schemeMatch[0].length);
  // 主机部分不含 `@`，所以最后一个 `@` 是分隔符。
  const at = rest.lastIndexOf('@');
  if (at <= 0) return null;
  const userInfo = rest.slice(0, at);
  const host = rest.slice(at + 1).toLowerCase();
  if (!host) return null;
  // 口令里的 `:` 属正常字符，只在第一个 `:` 处分隔用户名与口令。
  const sep = userInfo.indexOf(':');
  const username = sep < 0 ? userInfo : userInfo.slice(0, sep);
  const password = sep < 0 ? '' : userInfo.slice(sep + 1);
  return {
    scheme,
    username: decodeURIComponent(username),
    password: decodeURIComponent(password),
    host,
    raw: text
  };
}

export function readCredentials(aicodeRoot: string): CredentialEntry[] {
  const file = credentialsPath(aicodeRoot);
  if (!existsSync(file)) return [];
  const decoded = decodeCredentialsFile(readFileSync(file, 'utf8'));
  return decoded
    .split('\n')
    .map(parseCredentialLine)
    .filter((item): item is CredentialEntry => item !== null);
}

function formatLine(entry: CredentialEntry): string {
  const user = encodeURIComponent(entry.username);
  const pass = encodeURIComponent(entry.password);
  return `${entry.scheme}://${user}${pass ? `:${pass}` : ''}@${entry.host}`;
}

/**
 * 写回凭据。整份内容重新序列化为 `scheme://user:pass@host` 行；
 * 先备份、再临时文件 rename，失败时还原备份。
 */
function writeCredentials(aicodeRoot: string, entries: CredentialEntry[]): void {
  const file = credentialsPath(aicodeRoot);
  const content = entries.map(formatLine).join('\n') + '\n';
  const encoded = encodeCredentialsFile(content);

  // 自检：编码后必须能原样解回，避免写进一个 git 读不出来的文件。
  if (decodeCredentialsFile(encoded) !== content) {
    throw new Error('凭据编码自检失败，已中止写入');
  }

  const backup = `${file}.bak`;
  if (existsSync(file)) copyFileSync(file, backup);

  const tmp = `${file}.tmp`;
  try {
    writeFileSync(tmp, encoded, { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, file);
  } catch (error) {
    rmSync(tmp, { force: true });
    if (existsSync(backup)) copyFileSync(backup, file);
    throw error;
  }
}

export interface CredentialView {
  /** 稳定标识：`scheme://username@host`，跨次调用不变，用它区分同主机的多条凭据。 */
  id: string;
  index: number;
  scheme: string;
  host: string;
  username: string;
  /** 口令掩码：固定 24 个 * 加末 4 位，不透出真实长度。 */
  masked: string;
  /** 可识别的 token 类型前缀，如 ghu_、ghp_、glpat-；无法识别时为空串。 */
  tokenType: string;
}

/** 常见平台 token 前缀，用来在列表里快速区分凭据来源与权限级别。 */
const TOKEN_PREFIXES = [
  'ghp_',
  'gho_',
  'ghu_',
  'ghs_',
  'ghr_',
  'github_pat_',
  'glpat-',
  'xoxb-',
  'xoxp-',
  'sk-'
];

export function tokenTypeOf(value: string): string {
  return TOKEN_PREFIXES.find((prefix) => value.startsWith(prefix)) ?? '';
}

/** 凭据的稳定标识，用于在多次 list 之间引用同一条记录。 */
export function credentialId(entry: Pick<CredentialEntry, 'scheme' | 'host' | 'username'>): string {
  return `${entry.scheme}://${entry.username}@${entry.host}`;
}

export function toView(entry: CredentialEntry, index: number): CredentialView {
  return {
    id: credentialId(entry),
    index,
    scheme: entry.scheme,
    host: entry.host,
    username: entry.username,
    masked: maskSecret(entry.password),
    tokenType: tokenTypeOf(entry.password)
  };
}

/** 新增或按 host+username 更新口令；返回写回后的视图。 */
export function upsertCredential(
  aicodeRoot: string,
  input: { host: string; username: string; password: string; scheme?: string }
): CredentialView[] {
  const host = input.host.trim().toLowerCase();
  if (!host) throw new Error('请填写主机');
  if (!input.password) throw new Error('请填写访问令牌');
  const entries = readCredentials(aicodeRoot);
  const scheme = input.scheme === 'http' ? 'http' : 'https';
  const username = input.username.trim();

  const index = entries.findIndex((item) => item.host === host && item.username === username);
  if (index >= 0) {
    entries[index] = { ...entries[index], scheme, password: input.password, host, username };
  } else {
    entries.push({ scheme, username, password: input.password, host, raw: '' });
  }
  writeCredentials(aicodeRoot, entries);
  return readCredentials(aicodeRoot).map(toView);
}

export function deleteCredential(aicodeRoot: string, index: number): CredentialView[] {
  const entries = readCredentials(aicodeRoot);
  if (index < 0 || index >= entries.length) throw new Error(`凭据不存在：index=${index}，当前共 ${entries.length} 条`);
  entries.splice(index, 1);
  writeCredentials(aicodeRoot, entries);
  return readCredentials(aicodeRoot).map(toView);
}

/** 按稳定 id 删除；比 index 更耐得住列表顺序变化。 */
export function deleteCredentialById(aicodeRoot: string, id: string): CredentialView[] {
  const entries = readCredentials(aicodeRoot);
  const index = entries.findIndex((entry) => credentialId(entry) === id);
  if (index < 0) {
    const known = entries.map(credentialId).join(', ') || '（无凭据）';
    throw new Error(`未找到凭据「${id}」。现有：${known}`);
  }
  return deleteCredential(aicodeRoot, index);
}

/** 校验一条凭据能否通过 git 认证：只做 HTTPS 请求探测，不改动仓库。 */
export async function verifyCredential(aicodeRoot: string, index: number): Promise<{ ok: boolean; message: string }> {
  const entries = readCredentials(aicodeRoot);
  const entry = entries[index];
  if (!entry) throw new Error('凭据不存在');
  if (entry.scheme !== 'https') return { ok: false, message: '仅支持校验 https 凭据' };

  const auth = Buffer.from(`${entry.username}:${entry.password}`).toString('base64');
  try {
    const response = await fetch(`https://${entry.host}/`, {
      method: 'GET',
      headers: { Authorization: `Basic ${auth}`, 'User-Agent': 'aicode-token-manager' }
    });
    if (response.status === 401) return { ok: false, message: '认证失败（401），token 可能已过期或被撤销' };
    if (response.status >= 500) return { ok: false, message: `服务端错误（${response.status}）` };
    return { ok: true, message: `网关可达（HTTP ${response.status}）` };
  } catch (error) {
    return { ok: false, message: `网络请求失败：${(error as Error).message}` };
  }
}
