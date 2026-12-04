/**
 * 各平台写操作支持矩阵。
 *
 * 每一项都在参考源码里对应到具体函数，不是按「应该有」推断出来的。
 * 能力表与客户端的实现必须一致：工具入口拿它拦下不支持的操作并给出明确提示，
 * 避免调用方在运行到一半时才发现平台没这个端点。
 *
 * 矩阵含义：
 * - mkdir / rename / move / delete：10 家都有对应端点。
 *   蓝奏云的文件与文件夹是两套 task，移动只有文件版本，见 fileMoveOnly。
 * - share：蓝奏优享没有创建分享的端点。
 * - transfer：蓝奏云没有转存端点。
 * - copy：没有任何一家提供网盘内复制端点。
 *   123 的 copy/save 参数是 shareKey + fidToken，语义是分享转存，不是复制。
 */

import type { DriveOp } from './types';
import type { Platform } from '../core/link';

const ALL: Platform[] = [
  'quark',
  'uc',
  'xunlei',
  'pan123',
  'pan115',
  'c139',
  'guangya',
  'lanzou',
  'ilanzou',
  'baidu'
];

/** 支持创建分享链接的平台。 */
const SHARE_PLATFORMS: Platform[] = [
  'quark',
  'uc',
  'xunlei',
  'pan123',
  'pan115',
  'c139',
  'guangya',
  'lanzou',
  'baidu'
];

/** 移动只支持文件的平台：蓝奏云的移动接口只有文件版本。 */
const FILE_MOVE_ONLY: Platform[] = ['lanzou'];

/** 能转存别人分享到自己网盘的平台。 */
const TRANSFER_PLATFORMS: Platform[] = [
  'quark',
  'uc',
  'xunlei',
  'pan123',
  'pan115',
  'c139',
  'guangya',
  'ilanzou',
  'baidu'
];

/** 网盘内复制：没有任何平台提供该端点。 */
const COPY_PLATFORMS: Platform[] = [];

export interface OpSupport {
  supported: boolean;
  /** 不支持时给出的原因，会直接展示给用户与 AI。 */
  reason?: string;
  /** 只对文件夹生效时为 true，调用方要拦文件。 */
  folderOnly?: boolean;
  /** 只对文件生效时为 true，调用方要拦文件夹。 */
  fileOnly?: boolean;
}

export function opSupport(platform: Platform, op: DriveOp): OpSupport {
  switch (op) {
    case 'mkdir':
    case 'rename':
    case 'delete':
      return { supported: ALL.includes(platform) };

    case 'move':
      if (!ALL.includes(platform)) return { supported: false };
      if (FILE_MOVE_ONLY.includes(platform)) {
        return { supported: true, fileOnly: true };
      }
      return { supported: true };

    case 'share':
      if (!SHARE_PLATFORMS.includes(platform)) {
        return { supported: false, reason: '该平台没有创建分享的接口' };
      }
      return { supported: true };

    case 'transfer':
      if (!TRANSFER_PLATFORMS.includes(platform)) {
        return { supported: false, reason: '该平台没有把别人分享另存到自己网盘的接口' };
      }
      return { supported: true };

    case 'copy':
      if (!COPY_PLATFORMS.includes(platform)) {
        return { supported: false, reason: '该平台没有网盘内复制的接口' };
      }
      return { supported: true };

    default:
      return { supported: false, reason: '未知操作' };
  }
}

/** 该平台支持的写操作清单，供 status 与页面展示。 */
export function supportedOps(platform: Platform): DriveOp[] {
  const ops: DriveOp[] = ['mkdir', 'rename', 'move', 'delete', 'share', 'transfer', 'copy'];
  return ops.filter((op) => opSupport(platform, op).supported);
}
