/**
 * 宿主文件接口的薄封装（进程侧 `host.fs.*`）。
 *
 * 本地模式下插件进程在 PRoot 容器里，宿主项目目录（filesDir/projects/<名>）没有挂进容器，
 * 容器内的 `~/workspace` 只是 rootfs 里的空目录；只有宿主按容器路径映射的 `host.fs.*`
 * 才能落到真实项目目录。SSH 模式下 `host.fs.*` 操作远端路径，不走这里。
 */

import { randomUUID } from 'node:crypto';
import { hostCall } from '@jieapi/plugin-sdk';

export interface HostEntry {
  name: string;
  isDir: boolean;
}

function isNotFound(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === 'NOT_FOUND';
}

export async function hostList(path: string): Promise<HostEntry[] | null> {
  try {
    const result = await hostCall<{ entries?: HostEntry[] }>('host.fs.list', { path });
    return Array.isArray(result?.entries) ? result.entries : [];
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

export async function hostRead(path: string): Promise<string | null> {
  try {
    const result = await hostCall<{ content?: string; size?: number }>('host.fs.read', { path });
    if (typeof result?.content !== 'string' || (result.size !== undefined && result.size !== Buffer.byteLength(result.content))) throw new Error('未能读取完整记忆');
    return result.content;
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

export async function hostWrite(path: string, content: string, create: boolean): Promise<void> {
  if (Buffer.byteLength(content) > 512 * 1024) throw new Error('项目记忆超过宿主可回读的 512 KiB 上限');
  if (!create) {
    await hostCall('host.fs.write', { path, content });
    return;
  }
  const tmp = `${path.slice(0, path.lastIndexOf('/'))}/.${randomUUID()}.tmp`;
  await hostCall('host.fs.write', { path: tmp, content });
  try {
    await hostCall('host.fs.copy', { from: tmp, to: path, overwrite: false });
  } finally {
    await hostCall('host.fs.delete', { path: tmp }).catch(() => {});
  }
}

export async function hostMkdir(path: string): Promise<void> {
  await hostCall('host.fs.mkdir', { path });
}

export async function hostStat(path: string): Promise<{ exists: boolean; isDir: boolean; size: number }> {
  try {
    const result = await hostCall<{ exists?: boolean; isDir?: boolean; size?: number }>('host.fs.stat', { path });
    return {
      exists: result?.exists === true,
      isDir: result?.isDir === true,
      size: typeof result?.size === 'number' ? result.size : 0
    };
  } catch (error) {
    if (!isNotFound(error)) throw error;
    return { exists: false, isDir: false, size: 0 };
  }
}

export async function hostDelete(path: string): Promise<boolean> {
  const before = await hostStat(path);
  if (!before.exists) return false;
  if (before.isDir) throw new Error('不能删除目录');
  try {
    await hostCall('host.fs.delete', { path });
  } catch (error) {
    if (isNotFound(error)) return false;
    throw error;
  }
  return true;
}
