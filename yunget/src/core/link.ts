/** 分享链接识别与提取码读取，规则对齐 YunGet 的 parser.go。 */

export type Platform =
  | 'quark'
  | 'uc'
  | 'xunlei'
  | 'baidu'
  | 'pan123'
  | 'c139'
  | 'pan115'
  | 'guangya'
  | 'lanzou'
  | 'ilanzou';

export interface ParsedLink {
  platform: Platform;
  shareId: string;
  password: string;
  /** 规范化后的原始链接。 */
  raw: string;
}

const RE_DEL = /([A-Za-z0-9:/._?#&=%-])(?:删|%e5%88%a0)([A-Za-z0-9:/._?#&=%-])/gi;
const RE_URL = /https?:\/\/[^\s\u4e00-\u9fff<>"]+/i;
const RE_BARE = /(?:pan\.quark\.cn|drive\.uc\.cn|pan\.xunlei\.com|pan\.baidu\.com|yun\.139\.com|(?:[a-z0-9-]+\.)*123(?:pan|\d+)\.(?:com|cn)|115(?:cdn|rc)?\.com|guangyapan\.com|(?:[a-z0-9-]+\.)*ilanzou\.(?:com|net|org|cn)|(?:[a-z0-9-]+\.)*(?:lanzou[a-z0-9-]*|lan[zs]o[ux]|lanzn)\.(?:com|net|org|cn))\/[^\s\u4e00-\u9fff<>"]+/i;
const RE_PWD_URL = /[?&#](?:pwd|password|pass|passcode|code|p)=([A-Za-z0-9]{4,8})/i;
const RE_PWD_TEXT = /(?:提取码|访问码|密码)[：:\s]*([A-Za-z0-9]{4,8})/;
const RE_PWD_FRAGMENT = /#([A-Za-z0-9]{4,6})$/;

const RE_QUARK = /pan\.quark\.cn\/s\/([A-Za-z0-9]+)/i;
const RE_UC = /drive\.uc\.cn\/s\/([A-Za-z0-9]+)/i;
const RE_XUNLEI = /pan\.xunlei\.com\/s\/([A-Za-z0-9_-]+)/i;
const RE_BAIDU = /pan\.baidu\.com\/s\/([A-Za-z0-9_-]+)/i;
const RE_BAIDU_SURL = /pan\.baidu\.com\/[^?\s]*[?&]surl=([A-Za-z0-9_-]+)/i;
const RE_123 = /(?:^|[/.])123(?:pan|\d+)\.(?:com|cn)\/s\/([A-Za-z0-9_-]+)/i;
const RE_123_SUB = /123(?:pan|\d+)\.(?:com|cn)\/123pan\/([A-Za-z0-9_-]+)/i;
const RE_123_SK = /123(?:pan|\d+)\.(?:com|cn)\/[^?\s]*[?&]sk=([A-Za-z0-9_-]+)/i;
const RE_C139 = /yun\.139\.com\/(?:shareweb\/.*?\/w\/i\/|m\/i\?|w\/)([A-Za-z0-9_-]+)/i;
const RE_C139_LINK = /yun\.139\.com\/[^?\s]*[?&]linkID=([A-Za-z0-9_-]+)/i;
const RE_115 = /115(?:cdn|rc)?\.com\/s\/([A-Za-z0-9]+)/i;
const RE_115_CMD = /115(?:cdn|rc)?\.com\/(sw[A-Za-z0-9]{8,})-([A-Za-z0-9]{4,8})/i;
const RE_GUANGYA = /guangyapan\.com\/s\/([A-Za-z0-9_-]+)/i;
const RE_ILANZOU = /(?:^|[/.])ilanzou\.(?:com|net|org|cn)\/s\/([A-Za-z0-9_-]+)/i;
const RE_LANZOU = /(?:^|[/.])(?:lanzou[a-z0-9-]*|lan[zs]o[ux]|lanzn)\.(?:com|net|org|cn)\/([A-Za-z0-9_-]+)/i;

/** 去掉防和谐的「删」字与转义反斜杠，和原文保持同一套清洗顺序。 */
export function sanitizeShareInput(raw: string): string {
  let text = raw.trim().replace(/https\\:\/\//g, 'https://').replace(/http\\:\/\//g, 'http://');
  for (let i = 0; i < 4; i += 1) {
    const next = text.replace(RE_DEL, '$1$2');
    if (next === text) break;
    text = next;
  }
  return text;
}

export function extractShareUrl(raw: string): string {
  const text = sanitizeShareInput(raw);
  let url = RE_URL.exec(text)?.[0] ?? '';
  if (!url) {
    const bare = RE_BARE.exec(text)?.[0];
    if (bare) url = `https://${bare}`;
  }
  if (!url) return '';
  const cut = url.indexOf('](');
  if (cut > 0) url = url.slice(0, cut);
  return url.replace(/[。，,;；)\]}"'`]+$/g, '');
}

export function extractPassword(raw: string, url: string): string {
  const byUrl = RE_PWD_URL.exec(url)?.[1];
  if (byUrl) return byUrl;
  const byText = RE_PWD_TEXT.exec(raw)?.[1];
  return byText ?? '';
}

/** 解析分享链接；返回 null 表示不是受支持的网盘分享。 */
export function parseShareLink(input: string, manualPassword = ''): ParsedLink | null {
  const url = extractShareUrl(input);
  const password = manualPassword.trim() || extractPassword(input, url);
  const base = { password, raw: url };

  let match = RE_QUARK.exec(url);
  if (match) return { ...base, platform: 'quark', shareId: match[1] };

  match = RE_UC.exec(url);
  if (match) return { ...base, platform: 'uc', shareId: match[1] };

  match = RE_XUNLEI.exec(url);
  if (match) return { ...base, platform: 'xunlei', shareId: match[1] };

  match = RE_BAIDU.exec(url);
  if (match) {
    // 百度分享链接的短码带一个固定前缀 `1`，接口里要用去掉后的部分。
    const raw = match[1];
    const shareId = raw.length > 1 && raw.startsWith('1') ? raw.slice(1) : raw;
    return { ...base, platform: 'baidu', shareId };
  }

  match = RE_BAIDU_SURL.exec(url);
  if (match) return { ...base, platform: 'baidu', shareId: match[1] };

  for (const pattern of [RE_123, RE_123_SUB, RE_123_SK]) {
    match = pattern.exec(url);
    if (match) return { ...base, platform: 'pan123', shareId: match[1] };
  }

  match = RE_C139.exec(url);
  if (match) return { ...base, platform: 'c139', shareId: match[1] };

  match = RE_C139_LINK.exec(url);
  if (match) return { ...base, platform: 'c139', shareId: match[1] };

  // 115 的分享口令形态 `115.com/swxxxx-pwd`
  match = RE_115_CMD.exec(url);
  if (match) return { platform: 'pan115', shareId: match[1], password: match[2], raw: url };

  match = RE_115.exec(url);
  if (match) return { ...base, platform: 'pan115', shareId: match[1] };

  match = RE_GUANGYA.exec(url);
  if (match) return { ...base, platform: 'guangya', shareId: match[1] };

  match = RE_ILANZOU.exec(url);
  if (match) return { ...base, platform: 'ilanzou', shareId: match[1] };

  match = RE_LANZOU.exec(url);
  if (match) {
    // 蓝奏的提取码有时放在 `#xxxx` 片段里。
    const fragment = RE_PWD_FRAGMENT.exec(url)?.[1];
    return { ...base, platform: 'lanzou', shareId: match[1], password: base.password || fragment || '' };
  }

  return null;
}

export const PLATFORM_LABEL: Record<Platform, string> = {
  quark: '夸克',
  uc: 'UC',
  xunlei: '迅雷',
  baidu: '百度网盘',
  pan123: '123 网盘',
  c139: '139 网盘',
  pan115: '115 网盘',
  guangya: '光鸭云盘',
  lanzou: '蓝奏云',
  ilanzou: '蓝奏优享版'
};

/** 与 PLATFORM_LABEL 顺序一致，页面与清单都从这里取。 */
export const ALL_PLATFORMS: Platform[] = [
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

/** 各平台根目录 id：只有百度用绝对路径。 */
export function rootParentId(platform: Platform): string {
  return platform === 'baidu' ? '/' : '0';
}
