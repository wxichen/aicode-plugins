import { hostCall } from '@jieapi/plugin-sdk';

export interface PendingApproval {
  callId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  summary: string;
  createdAt: number;
  /** 解析函数：把 IM 侧的 /allow /deny 转成 hook 的返回决定；pass 用于超时回落。 */
  resolve: (decision: 'allow' | 'deny' | 'pass') => void;
}

const pending = new Map<string, PendingApproval>();

/** hook 单次等待上限 5 分钟，留出余量给宿主。 */
const REVIEW_TIMEOUT_MS = 4 * 60 * 1000;

function summarizeArguments(toolName: string, args: Record<string, unknown>): string {
  const keys = Object.keys(args);
  if (keys.length === 0) return `${toolName}（无参数）`;
  const parts = keys.slice(0, 4).map((key) => {
    const raw = args[key];
    const text = typeof raw === 'string' ? raw : JSON.stringify(raw);
    const trimmed = text.length > 160 ? `${text.slice(0, 160)}…` : text;
    return `${key}=${trimmed}`;
  });
  return `${toolName}(${parts.join(', ')})`;
}

export function isAutoAllowed(toolName: string, allowList: string[]): boolean {
  if (allowList.includes(toolName)) return true;
  // MCP 工具形如 mcp__server__tool，按后缀匹配白名单里的短名
  const short = toolName.split('__').pop();
  return Boolean(short && short !== toolName && allowList.includes(short));
}

export function listPending(): PendingApproval[] {
  return [...pending.values()].sort((a, b) => a.createdAt - b.createdAt);
}

export function pendingCount(): number {
  return pending.size;
}

/**
 * 挂起一次审批，等待 IM 侧回 /allow 或 /deny。
 * 超时返回 pass，把请求交回 App 内确认框，避免一直卡住。
 */
export function waitForDecision(
  callId: string,
  toolName: string,
  args: Record<string, unknown>
): Promise<'allow' | 'deny' | 'pass'> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (decision: 'allow' | 'deny' | 'pass') => {
      if (settled) return;
      settled = true;
      pending.delete(callId);
      clearTimeout(timer);
      resolve(decision);
    };


    const timer = setTimeout(() => finish('pass'), REVIEW_TIMEOUT_MS);

    pending.set(callId, {
      callId,
      toolName,
      arguments: args,
      summary: summarizeArguments(toolName, args),
      createdAt: Date.now(),
      resolve: (decision) => finish(decision)
    });
  });
}

/** IM 侧 /allow [序号] 与 /deny [序号]。省略序号时处理最早的一条。 */
export function decideApproval(decision: 'allow' | 'deny', index?: number): { ok: boolean; message: string } {
  const items = listPending();
  if (items.length === 0) return { ok: false, message: '当前没有待审批的请求' };

  const target = index === undefined ? items[0] : items[index - 1];
  if (!target) return { ok: false, message: `序号超出范围，共 ${items.length} 条待审批` };

  target.resolve(decision);
  const verb = decision === 'allow' ? '已允许' : '已拒绝';
  return { ok: true, message: `${verb}：${target.summary}` };
}

/** 轮次结束或取消时清掉挂起项，避免泄漏。 */
export function clearAllPending(): void {
  for (const item of pending.values()) item.resolve('pass');
  pending.clear();
}

/**
 * 声明 agent.permission.review 时的处理入口。
 * 只读白名单命中直接 allow，其余转发到 IM 等待人工决定。
 */
export async function reviewPermission(
  payload: { callId: string; toolName: string; arguments: Record<string, unknown> },
  options: {
    autoAllowTools: string[];
    onRequest: (approval: PendingApproval, total: number) => Promise<void>;
  }
): Promise<{ decision: 'allow' | 'deny' | 'pass'; reason?: string }> {
  if (isAutoAllowed(payload.toolName, options.autoAllowTools)) {
    return { decision: 'allow', reason: '只读工具白名单自动放行' };
  }

  const decisionPromise = waitForDecision(payload.callId, payload.toolName, payload.arguments ?? {});
  const approval = pending.get(payload.callId);
  if (approval) {
    try {
      await options.onRequest(approval, pending.size);
    } catch {
      // 推送到 IM 失败时直接 pass，交回 App 处理
      approval.resolve('pass');
    }
  }

  const decision = await decisionPromise;
  if (decision === 'pass') return { decision: 'pass' };
  return { decision, reason: decision === 'allow' ? 'IM 侧已允许' : 'IM 侧已拒绝' };
}

/** 供状态页展示当前待审批摘要。 */
export async function describePendingForIm(): Promise<string> {
  const items = listPending();
  if (items.length === 0) return '当前没有待审批的请求';
  const lines = items.map((item, index) => `${index + 1}. ${item.summary}`);
  return ['待审批：', ...lines, '', '回复 /allow 或 /deny（可带序号）'].join('\n');
}

export async function notifyHostLog(message: string): Promise<void> {
  try {
    await hostCall('host.log', { level: 'info', message: message.slice(0, 2000), tag: 'im-bridge' });
  } catch {
    // 日志失败忽略
  }
}
