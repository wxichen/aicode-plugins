/**
 * 从 aria2 的终端输出里取出已下载字节数。
 *
 * aria2 的进度行形如 `[#3dbd05 1.3MiB/118MiB(1%) CN:8 DL:167KiB ETA:11m57s]`，
 * 斜杠前的量就是已完成字节数。卡住时它会重写同一行，所以取最后一次出现的。
 *
 * 为什么不能直接读 .part 的 stat.size：`--file-allocation=none` 下 aria2 写的是
 * 稀疏文件，多连接分片写入时 size 只反映已写到的最大偏移，会长期停在 0 或忽大忽小。
 */
export function parseAria2Received(text: string): number | null {
  let result: number | null = null;
  const pattern = /\[#[0-9a-fA-F]+\s+([\d.]+)([KMGT]?)i?B\//g;
  for (const match of text.matchAll(pattern)) {
    const value = Number(match[1]);
    if (!Number.isFinite(value)) continue;
    const unit = match[2];
    const multiplier =
      unit === 'K' ? 1024 : unit === 'M' ? 1024 ** 2 : unit === 'G' ? 1024 ** 3 : unit === 'T' ? 1024 ** 4 : 1;
    result = Math.round(value * multiplier);
  }
  return result;
}
