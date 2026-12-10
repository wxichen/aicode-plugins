import { hostCall } from '@jieapi/plugin-sdk';
import type { QQAttachment } from '../channels/qqbot.js';

/**
 * 把用户在 IM 里发来的图片/文件落到工作区，供会话引用。
 *
 * 宿主没有「直接给会话传附件」的接口，但支持在消息文本里用 @相对路径 引用文件，
 * 所以这里先落盘，再把相对路径拼进指令。
 */

/** 单文件上限与 QQ 富媒体硬限制保持一致。 */
const MAX_BYTES = 200 * 1024 * 1024;

/**
 * 两种通道的附件入参：
 * - QQ 给的是可下载的 url，由本模块自己 fetch
 * - 微信已经下载并解密完，直接给 buffer
 */
export type InboundAttachment =
  | QQAttachment
  | { kind: 'image' | 'file'; name: string; buffer: Buffer };

function safeName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? 'file';
  return base.replace(/[^\w.\-()\u4e00-\u9fa5]/g, '_').slice(0, 80) || 'file';
}

function uniqueName(name: string): string {
  const stamp = Date.now().toString(36);
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return `${name}-${stamp}`;
  return `${name.slice(0, dot)}-${stamp}${name.slice(dot)}`;
}

async function fetchAttachment(url: string): Promise<Buffer | undefined> {
  try {
    const response = await fetch(url);
    if (!response.ok) return undefined;
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength === 0 || buffer.byteLength > MAX_BYTES) return undefined;
    return buffer;
  } catch {
    return undefined;
  }
}

/**
 * 下载一个附件到工作区，返回相对工作区的路径。
 * 失败时返回 undefined，由调用方决定是否提示用户。
 */
export async function saveAttachment(
  attachment: InboundAttachment,
  workspace: string
): Promise<{ relPath: string; absPath: string } | undefined> {
  try {
    const buffer = 'buffer' in attachment ? attachment.buffer : await fetchAttachment(attachment.url);
    if (!buffer || buffer.byteLength === 0 || buffer.byteLength > MAX_BYTES) return undefined;

    const dir = `${workspace}/.aicode/inbox`;
    const name = uniqueName(safeName(attachment.name));
    const absPath = `${dir}/${name}`;

    await hostCall('host.fs.mkdir', { path: dir });
    await hostCall('host.fs.writeBinary', { path: absPath, base64: buffer.toString('base64') });

    return { relPath: `.aicode/inbox/${name}`, absPath };
  } catch {
    return undefined;
  }
}

/** 取当前工作区绝对路径。 */
export async function resolveWorkspace(): Promise<string> {
  try {
    const info = await hostCall('host.app.info', {});
    const workspace = (info as { workspace?: string })?.workspace;
    if (typeof workspace === 'string' && workspace) return workspace;
  } catch {
    // 回落到环境变量
  }
  return process.env.AICODE_WORKSPACE ?? '~/workspace';
}

/**
 * 把附件拼成交给会话的指令文本。
 * 用 @相对路径 让宿主把文件带进上下文。
 */
export function buildAttachmentPrompt(
  text: string,
  saved: Array<{ relPath: string; kind: 'image' | 'file'; name: string }>
): string {
  if (saved.length === 0) return text;

  const lines = saved.map((item) =>
    item.kind === 'image' ? `@${item.relPath}（图片 ${item.name}）` : `@${item.relPath}（文件 ${item.name}）`
  );
  const intro = text.trim() || '看一下我发的内容';
  return `${intro}\n\n${lines.join('\n')}`;
}

/** 从工作区读回文件并转成 base64，用于发回 QQ。 */
export async function readFileAsBase64(
  path: string
): Promise<{ name: string; base64: string; size: number } | undefined> {
  try {
    const stat = await hostCall('host.fs.stat', { path });
    if (!stat.exists || stat.isDir) return undefined;
    if (typeof stat.size === 'number' && stat.size > MAX_BYTES) return undefined;

    const result = await hostCall('host.fs.readBinary', { path });
    const name = path.split('/').pop() ?? 'file';
    return { name, base64: result.base64, size: result.size };
  } catch {
    return undefined;
  }
}
