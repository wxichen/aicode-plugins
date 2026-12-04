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
