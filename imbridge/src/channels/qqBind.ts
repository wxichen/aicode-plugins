import crypto from 'node:crypto';

/**
 * QQ 官方机器人扫码绑定。
 *
 * 手填 AppSecret 很容易出错（只展示一次、复制常带空格），腾讯给了一个免手抄的通道：
 *   1. 本地生成 32 字节随机密钥，POST /lite/create_bind_task 换 task_id
 *   2. 把 connect.html?task_id=... 渲染成二维码，用手机 QQ 扫码确认
 *   3. 轮询 /lite/poll_bind_result，成功后用本地密钥 AES-256-GCM 解出 AppSecret
 *
 * 密钥只在本机内存里存在，服务端拿到的是加密后的密文。
 */

const BIND_HOST = 'https://q.qq.com';

/** 服务端返回的绑定状态。 */
const BIND_STATUS = { NONE: 0, PENDING: 1, COMPLETED: 2, EXPIRED: 3 } as const;

const POLL_INTERVAL_MS = 2000;
const TASK_TTL_MS = 5 * 60_000;

export interface QqBindCredential {
  appId: string;
  appSecret: string;
  /** 扫码人自己的 openid，可直接放进白名单。 */
  userOpenId?: string;
}

export interface QqBindCallbacks {
  onQrcode: (url: string) => void;
  onStatus: (phase: string, message: string) => void;
}

interface BindTaskResponse {
  retcode?: number;
  msg?: string;
  data?: { task_id?: string };
}

interface PollResponse {
  retcode?: number;
  msg?: string;
  data?: {
    status?: number;
    bot_appid?: string;
    bot_encrypt_secret?: string;
    user_openid?: string;
  };
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`${BIND_HOST}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${path} HTTP ${response.status}: ${text.slice(0, 200)}`);
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`${path} 返回的不是 JSON: ${text.slice(0, 200)}`);
  }
}

function buildConnectUrl(taskId: string): string {
  return `${BIND_HOST}/qqbot/openclaw/connect.html?task_id=${encodeURIComponent(taskId)}&source=&_wv=2`;
}

/**
 * 解密服务端下发的 AppSecret。
 * 报文结构是 base64(iv[12] + 密文 + tag[16])，密钥是本地生成的 32 字节。
 */
export function decryptBindSecret(encryptedBase64: string, bindKeyBase64: string): string {
  const key = Buffer.from(bindKeyBase64, 'base64');
  if (key.length !== 32) throw new Error('绑定密钥长度不是 32 字节');
  const body = Buffer.from(encryptedBase64, 'base64');
  if (body.length < 12 + 16 + 1) throw new Error('加密的 AppSecret 结构不完整');
  const iv = body.subarray(0, 12);
  const authTag = body.subarray(body.length - 16);
  const cipherText = body.subarray(12, body.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(cipherText), decipher.final()]).toString('utf8');
}

/** 发起绑定：拿到 task_id 与二维码链接。 */
export async function createBindTask(): Promise<{ taskId: string; bindKey: string; url: string }> {
  const bindKey = crypto.randomBytes(32).toString('base64');
  const response = await postJson<BindTaskResponse>('/lite/create_bind_task', { key: bindKey });
  if (response.retcode !== 0) {
    throw new Error(response.msg || `create_bind_task 失败（retcode ${response.retcode}）`);
  }
  const taskId = response.data?.task_id;
  if (!taskId) throw new Error('create_bind_task 没有返回 task_id');
  return { taskId, bindKey, url: buildConnectUrl(taskId) };
}

/**
 * 轮询扫码结果，直到成功、过期或被中止。
 * 成功后返回解密的 AppSecret，调用方负责存进加密键值库。
 */
export async function waitForBind(
  task: { taskId: string; bindKey: string },
  callbacks: QqBindCallbacks,
  signal: AbortSignal
): Promise<QqBindCredential | undefined> {
  callbacks.onStatus('waiting', '用手机 QQ 扫描二维码');

  const deadline = Date.now() + TASK_TTL_MS;

  while (!signal.aborted && Date.now() < deadline) {
    let response: PollResponse;
    try {
      response = await postJson<PollResponse>('/lite/poll_bind_result', { task_id: task.taskId });
    } catch (error) {
      if (signal.aborted) break;
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
      continue;
    }

    if (response.retcode !== 0) {
      throw new Error(response.msg || `poll_bind_result 失败（retcode ${response.retcode}）`);
    }

    const data = response.data ?? {};
    const status = data.status ?? BIND_STATUS.NONE;

    if (status === BIND_STATUS.COMPLETED) {
      const appId = String(data.bot_appid ?? '');
      const encrypted = String(data.bot_encrypt_secret ?? '');
      if (!appId || appId === '0' || !encrypted) {
        callbacks.onStatus('error', '服务端说绑定完成，但没有下发 AppID 或 AppSecret');
        return undefined;
      }
      const appSecret = decryptBindSecret(encrypted, task.bindKey);
      callbacks.onStatus('confirmed', '绑定成功');
      return {
        appId,
        appSecret,
        userOpenId: data.user_openid ? String(data.user_openid) : undefined
      };
    }

    if (status === BIND_STATUS.EXPIRED) {
      callbacks.onStatus('expired', '二维码已过期，请重新生成');
      return undefined;
    }

    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }

  if (!signal.aborted) callbacks.onStatus('expired', '二维码已过期，请重新生成');
  return undefined;
}
