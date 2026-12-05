import { hostCall } from '@jieapi/plugin-sdk';
import type {
  ChatApprovals,
  PendingUserQuestion,
  PlanApprovalRequest,
  UserQuestionAnswer
} from '@jieapi/plugin-sdk';

/**
 * AI 侧的交互请求（提问、计划审批）。
 *
 * waitForRun 只在「本轮真正结束」时返回，而 AI 发起提问或计划审批时本轮不会结束——
 * 所以必须边等边查待处理项，否则任务会一直卡住、用户也收不到任何提示。
 */

export interface PendingInteraction {
  kind: 'question' | 'plan';
  sessionId: string;
  requestId: string;
  /** 推给 IM 的文本。 */
  text: string;
  /** question 的题目结构，用于解析用户回答。 */
  questions?: PendingUserQuestion['questions'];
  reason?: string;
}

export async function listApprovals(sessionId: string): Promise<ChatApprovals | null> {
  try {
    const result = await hostCall('host.chat.listApprovals', { sessionId });
    return result as unknown as ChatApprovals;
  } catch {
    return null;
  }
}

export function describeQuestion(question: PendingUserQuestion): string {
  const lines: string[] = ['AI 需要你确认一下：'];
  question.questions.forEach((item, index) => {
    const head = item.header ? `【${item.header}】` : '';
    lines.push('', `${index + 1}. ${head}${item.question}`);
    item.options.forEach((opt, optIndex) => {
      const desc = opt.description ? ` — ${opt.description}` : '';
      lines.push(`   ${optIndex + 1}) ${opt.label}${desc}`);
    });
    if (item.multiSelect) lines.push('   （可多选，用逗号分隔序号）');
  });
  lines.push('', '回复序号即可，例如 /answer 1；自定义回答用 /answer 1:你的内容');
  return lines.join('\n');
}

export function describePlan(plan: PlanApprovalRequest): string {
  const reason = plan.reason?.trim() || '（没有提供说明）';
  return [
    'AI 提交了一个执行计划，等待你批准：',
    '',
    reason.length > 1200 ? `${reason.slice(0, 1200)}…` : reason,
    '',
    '回复 /approve 批准执行，或 /refine 让它继续调整。'
  ].join('\n');
}

/** 从 listApprovals 结果里挑出需要用户在 IM 侧处理的项。 */
export function pickInteraction(approvals: ChatApprovals | null): PendingInteraction | null {
  if (!approvals) return null;

  if (approvals.plan) {
    return {
      kind: 'plan',
      sessionId: approvals.sessionId,
      requestId: approvals.plan.id,
      text: describePlan(approvals.plan),
      reason: approvals.plan.reason
    };
  }

  if (approvals.question) {
    return {
      kind: 'question',
      sessionId: approvals.sessionId,
      requestId: approvals.question.id,
      text: describeQuestion(approvals.question),
      questions: approvals.question.questions
    };
  }

  return null;
}

export async function answerQuestion(
  sessionId: string,
  requestId: string,
  answers: UserQuestionAnswer[]
): Promise<{ ok: boolean; error?: string }> {
  try {
    const result = await hostCall('host.chat.resolveQuestion', { sessionId, requestId, answers });
    return { ok: Boolean(result.ok) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function resolvePlan(
  sessionId: string,
  requestId: string,
  choice: 'approve' | 'refine'
): Promise<{ ok: boolean; error?: string }> {
  try {
    const result = await hostCall('host.chat.resolvePlanApproval', { sessionId, requestId, choice });
    return { ok: Boolean(result.ok) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** 记录已经推送过的请求，避免同一项反复发消息占用回复额度。 */
const notified = new Set<string>();

export function hasNotified(requestId: string): boolean {
  return notified.has(requestId);
}

export function markNotified(requestId: string): void {
  if (notified.size > 200) notified.clear();
  notified.add(requestId);
}

export function forgetNotified(requestId: string): void {
  notified.delete(requestId);
}
