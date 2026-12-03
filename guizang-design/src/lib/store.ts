import { hostCall } from '@jieapi/plugin-sdk';

/**
 * 宿主文件接口的薄封装。
 *
 * 插件数据的读写统一走 `data://`：由宿主解析到当前执行环境，本地模式是手机容器，
 * SSH 模式是远端服务器。插件进程里的 node:fs 固定在手机容器，两边不是同一份数据，
 * 因此不用它碰数据目录，也不碰工作区里的作品文件。
 */
export async function readDataText(rel: string): Promise<string | null> {
  const path = rel.startsWith('data://') ? rel : `data://${rel}`;
  try {
    const result = await hostCall<{ content: string }>('host.fs.read', { path });
    return result.content;
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === 'NOT_FOUND' || /not a file|no such file|不存在/i.test(String((error as Error).message))) {
      return null;
    }
    throw error;
  }
}

export async function writeDataText(rel: string, content: string): Promise<void> {
  const path = rel.startsWith('data://') ? rel : `data://${rel}`;
  await hostCall('host.fs.write', { path, content });
}

export async function readDataJson<T>(rel: string, fallback: T): Promise<T> {
  const text = await readDataText(rel);
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

export async function writeDataJson(rel: string, value: unknown): Promise<void> {
  await writeDataText(rel, JSON.stringify(value, null, 2) + '\n');
}

export async function listDataDir(): Promise<string[]> {
  try {
    const result = await hostCall<{ entries: HostEntry[] }>('host.fs.list', { path: 'data://' });
    return result.entries.filter((entry) => !entry.isDir && !entry.name.startsWith('.')).map((entry) => entry.name);
  } catch {
    return [];
  }
}

export interface HostEntry {
  name: string;
  isDir: boolean;
  size: number;
}

/** 目标路径按当前执行环境解析：SSH 模式下 `stat` 的是远端文件。 */
export async function statPath(target: string): Promise<{ exists: boolean; isDir: boolean; size: number }> {
  try {
    const result = await hostCall<{ exists: boolean; isDir: boolean; size: number }>('host.fs.stat', { path: target });
    return { exists: result.exists !== false, isDir: !!result.isDir, size: result.size || 0 };
  } catch {
    return { exists: false, isDir: false, size: 0 };
  }
}

export async function listPath(target: string): Promise<HostEntry[]> {
  const result = await hostCall<{ entries: HostEntry[] }>('host.fs.list', { path: target });
  return result.entries || [];
}

/** 读二进制（单次上限 512 KiB）；文件过大或不存在时返回 null，由调用方决定怎么降级。 */
export async function readBinary(target: string): Promise<{ base64: string; size: number } | null> {
  try {
    const result = await hostCall<{ base64: string; size: number }>('host.fs.readBinary', { path: target });
    return { base64: result.base64, size: result.size };
  } catch {
    return null;
  }
}

export async function writeBinary(target: string, base64: string): Promise<void> {
  await hostCall('host.fs.writeBinary', { path: target, base64 });
}

export async function ensureDataDir(rel: string): Promise<void> {
  const path = rel.startsWith('data://') ? rel : `data://${rel}`;
  await hostCall('host.fs.mkdir', { path });
}

/** 删除数据目录里的文件；宿主报不存在时视为已达成目标。 */
export async function deleteDataPath(rel: string): Promise<void> {
  const path = rel.startsWith('data://') ? rel : `data://${rel}`;
  try {
    await hostCall('host.fs.delete', { path });
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === 'NOT_FOUND' || /not a file|no such file|不存在/i.test(String((error as Error).message))) return;
    throw error;
  }
}
