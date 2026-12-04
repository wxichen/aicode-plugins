/** 各平台共用的账号与条目模型。 */

import type { Platform } from '../core/link';

export interface Account {
  platform: Platform;
  /** 账号标识（昵称或备注），仅用于展示。 */
  label: string;
  /** 凭据原文。多数平台是 Cookie，123 是 token，蓝奏优享是 appToken|uuid。 */
  credential: string;
  createdAt: number;
}

export interface DriveItem {
  id: string;
  name: string;
  size: number;
  isDir: boolean;
  /** 平台内的父目录 id；百度是绝对路径。 */
  parentId?: string;
  /** 百度这类按路径操作的平台需要它。 */
  path?: string;
  /** 取链时平台要求的附加凭证（分享 token / etag 组合等）。 */
  token?: string;
  shareId?: string;
  shareToken?: string;
  userId?: string;
  modifyTime?: string;
}

export interface DownloadTarget {
  url: string;
  /** 下载时必须回带的请求头（UA / Referer / Cookie 等）。 */
  headers: Record<string, string>;
  /** 平台刷新过的 Cookie，取链后要回写账号。 */
  refreshedCredential?: string;
}

/** 短信验证码登录的中间态：发码与校验共用，避免把临时令牌丢在页面里。 */
export interface SmsChallenge {
  platform: Platform;
  phone: string;
  deviceId: string;
  /** 平台要求回传的临时令牌（迅雷 creditkey/token，光鸭 captcha_token）。 */
  creditKey: string;
  smsToken: string;
  /** 直接展示给用户的提示。 */
  message: string;
  createdAt: number;
}

/** 网盘写操作。页面与 AI 工具共用同一套名字。 */
export type DriveOp = 'mkdir' | 'rename' | 'move' | 'delete' | 'share' | 'transfer' | 'copy';

/** 创建分享的参数。各平台取值域不同，由客户端自己映射。 */
export interface ShareOptions {
  /** 分享标题，留空由平台决定。 */
  title?: string;
  /** 提取码；留空表示不要提取码。 */
  passcode?: string;
  /** 有效期天数：1 / 7 / 30，0 表示永久。 */
  expireDays?: number;
}

export interface ShareResult {
  shareId: string;
  /** 可直接发给别人的链接。 */
  url: string;
  passcode: string;
}

/** 转存别人分享时需要的上下文。 */
export interface ShareRef {
  shareId: string;
  password: string;
}

