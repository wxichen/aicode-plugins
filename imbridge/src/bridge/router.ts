import { hostCall } from '@jieapi/plugin-sdk';
import {
  createSession,
  renameSession,
  sendUserMessage,
  stopRun,
  getRunState,
  listMessagesAfter,
  latestTimestamp,
  describeProgress,
  switchMode,
  sessionExists
} from './aiSession.js';
import { dispatchReply } from './reply.js';
import { listApprovals, answerQuestion, resolvePlan } from './interactions.js';
import type { UserQuestionItem, UserQuestionAnswer } from '@jieapi/plugin-sdk';
import type { ReplySink } from './reply.js';
import {
  decideApproval,
  describePendingForIm,
  listPending,
  pendingCount
} from '../approvals.js';
import {
  getBinding,
  loadConfig,
  saveBinding,
  removeBinding,
  saveConfig,
  type BridgeConfig,
  type ChannelKind,
  type PeerBinding
} from '../store.js';

export interface InboundContext {
  peerId: string;
  /** 消息来自哪个通道，用于选择该通道的回复方式。 */
  channel: ChannelKind;
  text: string;
  send: (text: string, isFinal?: boolean) => Promise<void>;
  typing?: (active: boolean) => Promise<void>;
  /** 把工作区文件发回当前通道；由通道层注入。 */
  sendFile?: (path: string) => Promise<{ ok: boolean; error?: string }>;
}

export const HELP = [
  'AiCode 桥接用法：',
  '直接发文字 → 交给当前绑定的会话执行',
  '/new [标题] → 新建会话并绑定（也认 /新对话）',
  '/list → 列出当前工作区会话（也认 /列表）',
  '/use <序号> → 绑定到已有会话（也认 /用）',
  '/stop → 停止当前会话正在执行的一轮（也认 /中断）',
  '/status → 查看运行状态与待审批（也认 /状态）',
  '/allow [序号] / /deny [序号] → 处理工具审批（也认 /允许 /拒绝）',
  '/answer <序号[:内容]> → 回答 AI 的提问（也认 /回答）',
  '/approve / /refine → 批准或让 AI 调整执行计划',
  '/mode → 查看或切换回复模式（complete / stream）',
  '/unbind → 解除当前绑定',
  '/help → 显示本说明（也认 /帮助）',
  '',
  '以下为 AiCode 内置指令，会转给当前会话执行：',
  '/plan / /build → 切换执行模式（只出方案 / 直接动手）',
  '/send <路径> → 把工作区里的文件发回聊天',
  '/compress → 压缩当前会话上下文',
  '/init → 分析代码库并生成/改进项目规则',
  '/usage → 查看调用次数与 token 用量',
  '/goal → 设定/查看当前会话的持续目标',
  '/技能名 → 触发已启用的技能'
].join('\n');

/**
 * 中文别名 → 标准指令。
 * 手机上敲斜杠英文很别扭，同名中文更好用。
 */
const COMMAND_ALIASES: Record<string, string> = {
  '/新对话': '/new',
  '/新建': '/new',
  '/列表': '/list',
  '/用': '/use',
  '/中断': '/stop',
  '/停止': '/stop',
  '/状态': '/status',
  '/允许': '/allow',
  '/拒绝': '/deny',
  '/回答': '/answer',
  '/批准': '/approve',
  '/调整': '/refine',
  '/模式': '/mode',
  '/解绑': '/unbind',
  '/帮助': '/help'
};

/** 把中文别名归一到标准指令名。 */
export function normalizeCommand(command: string): string {
  const lower = command.toLowerCase();
  return COMMAND_ALIASES[lower] ?? lower;
}

/**
 * 同一会话的回传串行锁。
 * 消息本身交给宿主排队（连续发两条会按顺序执行），
 * 但两条几乎同时到达时，各自记录的基线时间戳可能相同，
 * 导致把同一段输出回传两遍。用它把回传阶段串行化即可。
 */
const replyLocks = new Map<string, Promise<void>>();

async function withReplyLock(sessionId: string, task: () => Promise<void>): Promise<void> {
  const previous = replyLocks.get(sessionId) ?? Promise.resolve();
  const next = previous.then(task, task);
  replyLocks.set(sessionId, next.catch(() => undefined));
  await next.catch(() => undefined);
}

async function ensureBinding(ctx: InboundContext): Promise<PeerBinding> {
  const existing = await getBinding(ctx.peerId);

  if (existing) {
    // 会话可能已经被用户在 App 里删了，这种绑定直接丢弃重建，
    // 否则后面每一条消息都会往一个不存在的会话里发。
    if (await sessionExists(existing.sessionId)) return existing;
    await removeBinding(ctx.peerId);
  }

  const title = bindingTitle(ctx.peerId);
  const sessionId = await createSession(title, 'build');
  const binding: PeerBinding = {
    peerId: ctx.peerId,
    sessionId,
    cursor: Date.now(),
    title
  };
  await saveBinding(binding);
  await ctx.send(
    existing
      ? `原来的会话已被删除，已新建「${title}」。`
      : `已新建会话「${title}」，后续消息都会交给它执行。`
  );
  return binding;
}

/** 会话标题带上通道前缀，在 App 的会话列表里能分清来源。 */
function bindingTitle(peerId: string): string {
  const prefix = peerId.startsWith('wx:') ? '微信' : 'QQ';
  return `${prefix} · ${peerId.slice(-6)}`;
}

async function runPrompt(ctx: InboundContext, binding: PeerBinding, config: BridgeConfig): Promise<void> {
  // 不在这里拦截“上一轮未结束”：宿主自带消息队列，sendMessage 会把新消息
  // 排到当前轮之后自动执行（UI 里手动输入也走同一队列）。
  // 本地拦截会让用户没法中途追问。

  // 用会话当前最新时间戳作为基线，而不是本地 Date.now()：
  // 两者可能不同步，会让本轮消息被 after 过滤掉，导致回复丢失。
  const startCursor = await latestTimestamp(binding.sessionId);
  const outcome = await sendUserMessage(binding.sessionId, ctx.text);
  if (!outcome.ok) {
    await ctx.send(`发送失败：${outcome.reason ?? '未知原因'}`);
    return;
  }

  // 正在跑本轮时，后面排队的消息由各自那次调用负责回传，
  // 这里只等本轮自己的结果。
  const sink: ReplySink = {
    send: (text, isFinal) => ctx.send(text, isFinal),
    typing: ctx.typing
  };

  try {
    // 回传阶段串行，避免同一会话两轮同时拉取造成重复发送
    await withReplyLock(binding.sessionId, async () => {
      const result = await dispatchReply(
        config.replyMode[ctx.channel],
        binding.sessionId,
        startCursor,
        config,
        sink
      );
      const latest = await getBinding(ctx.peerId);
      if (latest) {
        latest.cursor = result.lastTimestamp || latest.cursor;
        await saveBinding(latest);
      }
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await ctx.send(`回传失败：${message.slice(0, 300)}`);
  }
}


/**
 * 把「/answer 1」或「/answer 1:自定义内容」转成宿主要求的 answers。
 * 依次分配给各题：序号按题目顺序消费，带冒号的部分作为该题的自定义答案。
 */
function parseAnswers(
  input: string,
  questions: UserQuestionItem[]
): { answers: UserQuestionAnswer[] } | { error: string } {
  const raw = input.trim();
  if (!raw) return { error: '用法：/answer 1 或 /answer 1:你的内容（多题用逗号分隔）' };

  const segments = raw.split(/[,，]/).map((item) => item.trim()).filter(Boolean);
  const answers: UserQuestionAnswer[] = [];

  for (let index = 0; index < questions.length; index += 1) {
    const question = questions[index];
    const segment = segments[index];
    if (!segment) {
      return { error: `还有 ${questions.length - index} 个问题没回答，用逗号分隔各题答案。` };
    }

    const colonAt = segment.indexOf(':');
    if (colonAt >= 0) {
      const custom = segment.slice(colonAt + 1).trim();
      if (!custom) return { error: `第 ${index + 1} 题的自定义回答是空的。` };
      answers.push({ question: question.question, selected: [], customText: custom });
      continue;
    }

    const picked = segment
      .split(/[\s、]+/)
      .map((item) => Number.parseInt(item, 10))
      .filter((num) => Number.isInteger(num));

    if (picked.length === 0) {
      // 没给序号就当作自由文本回答
      answers.push({ question: question.question, selected: [], customText: segment });
      continue;
    }

    const labels: string[] = [];
    for (const num of picked) {
      const option = question.options[num - 1];
      if (!option) {
        return { error: `第 ${index + 1} 题没有序号 ${num} 的选项（共 ${question.options.length} 个）。` };
      }
      labels.push(option.label);
    }
    if (!question.multiSelect && labels.length > 1) {
      return { error: `第 ${index + 1} 题只能选一个。` };
    }
    answers.push({ question: question.question, selected: labels });
  }

  return { answers };
}

async function handleCommand(ctx: InboundContext, config: BridgeConfig): Promise<boolean> {
  const raw = ctx.text.trim();
  if (!raw.startsWith('/')) return false;

  const [command, ...rest] = raw.split(/\s+/);
  const arg = rest.join(' ').trim();
  const name = normalizeCommand(command);

  switch (name) {
    case '/help': {
      await ctx.send(HELP);
      return true;
    }
    case '/new': {
      const title = (arg || `QQ 会话 ${new Date().toLocaleString('zh-CN')}`).slice(0, 60);
      const sessionId = await createSession(title, 'build');
      await saveBinding({
        peerId: ctx.peerId,
        sessionId,
        cursor: Date.now(),
        title
      });
      await ctx.send(`已新建并绑定会话「${title}」。`);
      return true;
    }
    case '/list': {
      try {
        const result = await hostCall('host.chat.listSessions', { limit: 20 });
        const sessions = result.sessions ?? [];
        if (sessions.length === 0) {
          await ctx.send('当前工作区还没有会话，直接发消息会自动新建一个。');
          return true;
        }
        const lines = sessions.map(
          (session, index) => `${index + 1}. ${session.title}${session.isPinned ? '（置顶）' : ''}`
        );
        await ctx.send(['当前工作区会话：', ...lines, '', '用 /use <序号> 绑定'].join('\n'));
      } catch (error) {
        await ctx.send(`读取会话列表失败：${error instanceof Error ? error.message.slice(0, 200) : ''}`);
      }
      return true;
    }
    case '/use': {
      const index = Number.parseInt(arg, 10);
      if (!Number.isFinite(index) || index < 1) {
        await ctx.send('用法：/use <序号>，序号来自 /list');
        return true;
      }
      try {
        const result = await hostCall('host.chat.listSessions', { limit: 50 });
        const sessions = result.sessions ?? [];
        const target = sessions[index - 1];
        if (!target) {
          await ctx.send(`序号超出范围，当前共 ${sessions.length} 个会话。`);
          return true;
        }
        await saveBinding({
          peerId: ctx.peerId,
          sessionId: target.id,
          cursor: Date.now(),
          title: target.title
        });
        await ctx.send(`已绑定到会话「${target.title}」。`);
      } catch (error) {
        await ctx.send(`绑定失败：${error instanceof Error ? error.message.slice(0, 200) : ''}`);
      }
      return true;
    }
    case '/send': {
      if (!ctx.sendFile) {
        await ctx.send('当前通道不支持发送文件。');
        return true;
      }
      if (!arg) {
        await ctx.send('用法：/send <工作区相对路径>，例如 /send dist/app.apk');
        return true;
      }
      const outcome = await ctx.sendFile(arg.trim());
      if (!outcome.ok) await ctx.send(`发送失败：${outcome.error ?? '未知原因'}`);
      return true;
    }
    case '/plan':
    case '/build': {
      // 模式切换由宿主指令实现，这里只补一条确认回复，避免看起来没反应
      const binding = await getBinding(ctx.peerId);
      if (!binding) {
        await ctx.send('当前没有绑定会话，直接发消息会自动新建。');
        return true;
      }
      const outcome = await switchMode(binding.sessionId, command === '/plan' ? 'plan' : 'build');
      await ctx.send(
        outcome.ok
          ? command === '/plan'
            ? '已切到 PLAN 模式：只出方案，不动文件。'
            : '已切到 BUILD 模式：可以改文件和跑命令。'
          : `切换失败：${outcome.error ?? '未知原因'}`
      );
      return true;
    }
    case '/compress': {
      const binding = await getBinding(ctx.peerId);
      if (!binding) {
        await ctx.send('当前没有绑定会话，直接发消息会自动新建。');
        return true;
      }
      // /compress 是宿主内置指令，沿正常投递路径发送，由聊天页执行压缩
      const outcome = await sendUserMessage(binding.sessionId, '/compress');
      await ctx.send(
        outcome.ok
          ? '已请求压缩当前会话上下文，稍等片刻。'
          : `压缩请求失败：${outcome.reason ?? '未知原因'}`
      );
      return true;
    }
    case '/unbind': {
      await removeBinding(ctx.peerId);
      await ctx.send('已解除绑定，下次发消息会新建会话。');
      return true;
    }
    case '/stop': {
      const binding = await getBinding(ctx.peerId);
      if (!binding) {
        await ctx.send('当前没有绑定会话。');
        return true;
      }
      const stopped = await stopRun(binding.sessionId);
      await ctx.send(stopped ? '已请求停止本轮执行。' : '停止请求未被接受，可能本轮已结束。');
      return true;
    }
    case '/status': {
      const binding = await getBinding(ctx.peerId);
      if (!binding) {
        await ctx.send('当前没有绑定会话，直接发消息会自动新建。');
        return true;
      }
      const state = await getRunState(binding.sessionId);
      // 只读消息汇总进度，不向会话写任何内容，因此不会进入上下文
      const progress = await describeProgress(binding.sessionId);
      const lines = [
        `会话：${binding.title ?? binding.sessionId}`,
        `状态：${state.running ? `执行中（${state.status}）` : '空闲'}`
      ];

      if (progress.tools.length > 0) {
        lines.push(`已调用工具：${progress.tools.slice(-6).join(' → ')}`);
        if (progress.errors > 0) lines.push(`其中失败 ${progress.errors} 次`);
      } else if (state.running) {
        lines.push('已调用工具：暂无（可能正在思考或准备调用）');
      }

      if (progress.latestText) {
        const preview =
          progress.latestText.length > 300
            ? `${progress.latestText.slice(0, 300)}…`
            : progress.latestText;
        lines.push('', '最近输出：', preview);
      }

      // 除工具审批外，AI 的提问与计划审批同样会让本轮停住，必须一并显示
      const approvals = await listApprovals(binding.sessionId);
      if (approvals?.plan) {
        lines.push('', '待处理：有一个执行计划等待批准（/approve 或 /refine）');
      }
      if (approvals?.question) {
        lines.push('', '待处理：AI 正在等你回答问题（用 /answer 回复）');
      }

      lines.push('', `回复模式：${config.replyMode}`);
      if (pendingCount() > 0) lines.push('', await describePendingForIm());
      await ctx.send(lines.join('\n'));
      return true;
    }
    case '/answer': {
      const binding = await getBinding(ctx.peerId);
      if (!binding) {
        await ctx.send('当前没有绑定会话。');
        return true;
      }
      const approvals = await listApprovals(binding.sessionId);
      if (!approvals?.question) {
        await ctx.send('现在没有待回答的问题。');
        return true;
      }
      const parsed = parseAnswers(arg, approvals.question.questions);
      if ('error' in parsed) {
        await ctx.send(parsed.error);
        return true;
      }
      const outcome = await answerQuestion(binding.sessionId, approvals.question.id, parsed.answers);
      await ctx.send(outcome.ok ? '已提交回答，AI 继续执行。' : `提交失败：${outcome.error ?? '未知原因'}`);
      return true;
    }
    case '/approve':
    case '/refine': {
      const binding = await getBinding(ctx.peerId);
      if (!binding) {
        await ctx.send('当前没有绑定会话。');
        return true;
      }
      const approvals = await listApprovals(binding.sessionId);
      if (!approvals?.plan) {
        await ctx.send('现在没有待批准的计划。');
        return true;
      }
      const choice = command === '/approve' ? 'approve' : 'refine';
      const outcome = await resolvePlan(binding.sessionId, approvals.plan.id, choice);
      await ctx.send(
        outcome.ok
          ? choice === 'approve'
            ? '已批准计划，开始执行。'
            : '已要求继续调整计划。'
          : `提交失败：${outcome.error ?? '未知原因'}`
      );
      return true;
    }
    case '/allow':
    case '/deny': {
      const index = arg ? Number.parseInt(arg, 10) : undefined;
      const decision = name === '/allow' ? 'allow' : 'deny';
      const result = decideApproval(decision, Number.isFinite(index) ? index : undefined);
      if (!result.ok) {
        await ctx.send(`${result.message}\n\n${await describePendingForIm()}`);
      } else {
        await ctx.send(result.message);
      }
      return true;
    }
    case '/mode': {
      if (!arg) {
        await ctx.send(`当前回复模式：${config.replyMode}\n用 /mode complete 或 /mode stream 切换。`);
        return true;
      }
      const next = arg.toLowerCase();
      if (next !== 'complete' && next !== 'stream' && next !== 'summary') {
        await ctx.send('只支持 complete、stream 或 summary。');
        return true;
      }
      // 只改当前通道，另一条通道保持自己的设置
      const current = await loadConfig();
      const saved = await saveConfig({
        replyMode: { ...current.replyMode, [ctx.channel]: next }
      });
      await ctx.send(`当前通道的回复模式已切换为 ${saved.replyMode[ctx.channel]}。`);
      return true;
    }
    default: {
      // 不是桥接自己的指令时，转给当前会话——AiCode 内置指令（如 /init、/usage、/goal）
      // 与技能都由宿主在接收端解析，插件不重复实现。
      const binding = await getBinding(ctx.peerId);
      if (!binding) {
        await ctx.send(`未知指令 ${command}。先发条消息建立会话，或发 /help 查看桥接用法。`);
        return true;
      }
      const outcome = await sendUserMessage(binding.sessionId, raw);
      if (!outcome.ok) {
        await ctx.send(`指令发送失败：${outcome.reason ?? '未知原因'}`);
      }
      return true;
    }
  }
}

/** 统一入口：先判指令，再走普通对话。 */
export async function handleInbound(ctx: InboundContext): Promise<void> {
  const text = ctx.text.trim();
  if (!text) return;

  const config = await loadConfig();

  if (await handleCommand(ctx, config)) return;

  let binding: PeerBinding;
  try {
    binding = await ensureBinding(ctx);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await ctx.send(`创建会话失败：${message.slice(0, 300)}`);
    return;
  }

  await runPrompt(ctx, binding, config);
}

/** 审批请求推送到 IM 时的文案。 */
export function formatApprovalMessage(toolName: string, summary: string, total: number): string {
  return [
    '需要你确认一次工具调用：',
    summary,
    '',
    `工具：${toolName}`,
    total > 1 ? `当前共有 ${total} 条待审批，可用 /allow <序号> 指定。` : '',
    '回复 /allow 允许本次，/deny 拒绝。',
    '超过 4 分钟未处理会自动交回 App 内确认。'
  ]
    .filter(Boolean)
    .join('\n');
}

export async function listPendingSummaries(): Promise<string> {
  return describePendingForIm();
}

export function pendingApprovalCount(): number {
  return listPending().length;
}

export async function renameBoundSession(peerId: string, title: string): Promise<void> {
  const binding = await getBinding(peerId);
  if (!binding) return;
  await renameSession(binding.sessionId, title);
  binding.title = title;
  await saveBinding(binding);
}

export async function recentMessages(peerId: string, limit = 5): Promise<string> {
  const binding = await getBinding(peerId);
  if (!binding) return '当前没有绑定会话。';
  const messages = await listMessagesAfter(binding.sessionId, 0);
  const tail = messages.slice(-limit);
  if (tail.length === 0) return '暂无消息。';
  return tail.map((message) => `[${message.role}] ${message.content.slice(0, 200)}`).join('\n');
}
