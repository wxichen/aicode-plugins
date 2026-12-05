import { callModelWithTools, type ChatTurn, type ModelChoice, type ToolCall } from './model.js';
import { hostCall } from '@jieapi/plugin-sdk';

/**
 * 插件模型的意图路由。
 *
 * 每条 QQ 消息先交给插件模型判断：
 * - 只是问进度/闲聊 → 直接回，不污染会话上下文
 * - 真要干活 → 交给 AiCode 会话执行
 */

export type IntentAction = 'reply' | 'delegate' | 'command';

export interface IntentDecision {
  action: IntentAction;
  /** action=reply 时要发给用户的内容。 */
  reply?: string;
  /** action=delegate 时补充给会话的指令（通常原样）。 */
  instruction?: string;
  /** action=command 时由插件执行的斜杠指令。 */
  command?: string;
}

export interface IntentContext {
  /** 会话标题。 */
  sessionTitle: string;
  /** 是否正在执行。 */
  running: boolean;
  /** 已调用的工具。 */
  tools: string[];
  /** 最近一段输出。 */
  latestText: string;
  /** 是否已配置模型；未配置时直接走 delegate。 */
  model?: ModelChoice;
}

const SYSTEM_PROMPT = `你是 QQ 消息的意图路由器，运行在一个把 QQ 消息接到编程助手 AiCode 的桥接插件里。

桥接插件本身支持这些斜杠指令（由插件执行，不需要 AI）：

{{COMMANDS}}

你的任务：判断用户这条消息该怎么处理。

可选动作有三种：

1. command：用户想做的正是上面某个指令的能力。
   例如用户说「给我建一个新会话，叫 123」→ 对应 /new 123
   例如「列一下有哪些会话」→ /list
   例如「切到那个会话」→ /use ...
   例如「停下」→ /stop
   例如「看看进度」「做到哪了」→ /status
   注意：用户不会说「斜杠指令」这种术语，会用自然语言表达相同意图，要能识别出来。
   回复格式：ACTION: command
             第二行写要执行的完整指令（必须以 / 开头，含参数）。

2. reply：你自己直接回答，不走编程助手，也不涉及上面的指令。
   适用：简单闲聊、确认、感谢、打招呼、问插件怎么用。
   注意：不要声称自己「做不到某些事」——如果用户的请求对应某个指令，就选 command。
   回复格式：ACTION: reply
             第二行开始写要回给用户的正文（简洁口语化，不超过 200 字）。

3. delegate：交给编程助手 AiCode 执行。
   适用：要读代码、改文件、跑命令、查目录等实际动手的任务；
        需要读取项目内容才能回答的问题。
   回复格式：ACTION: delegate

判断原则：
- 先看是不是某个指令能做的事，是就选 command。
- 再判断是否需要在工作区里动手，需要就 delegate。
- 都不需要才 reply。
- 拿不准时选 delegate，宁可多给编程助手也不要把任务漏掉。
- 绝对不要说「我做不到」「这属于别的层」「你自己去发指令」这类推脱的话。

当前会话状态：
{{STATE}}`;

function buildState(ctx: IntentContext): string {
  const parts = [
    `会话：${ctx.sessionTitle || '未命名'}`,
    `执行状态：${ctx.running ? '正在执行' : '空闲'}`
  ];
  if (ctx.tools.length > 0) parts.push(`已调用工具：${ctx.tools.slice(-6).join(' → ')}`);
  if (ctx.latestText) {
    const preview = ctx.latestText.length > 300 ? `${ctx.latestText.slice(0, 300)}…` : ctx.latestText;
    parts.push(`最近输出：${preview}`);
  }
  return parts.join('\n');
}

function parseDecision(text: string): IntentDecision {
  const normalized = text.trim();
  const match = normalized.match(/ACTION:\s*(reply|delegate|command)/i);
  if (!match) {
    // 格式不符时按 delegate 处理，避免把任务误判成闲聊
    return { action: 'delegate' };
  }

  const action = match[1].toLowerCase() as IntentAction;
  if (action === 'delegate') return { action: 'delegate' };

  const body = normalized.slice(match.index! + match[0].length).trim();
  if (!body) return { action: 'delegate' };

  if (action === 'command') {
    // 只接受以斜杠开头的单行指令，避免模型编出奇怪内容
    const line = body.split(/\r?\n/)[0].trim();
    if (!line.startsWith('/')) return { action: 'delegate' };
    return { action: 'command', command: line.slice(0, 200) };
  }

  return { action: 'reply', reply: body };
}

/** 判断一条消息该怎么处理。模型不可用时保守地交给会话。 */
export async function decideIntent(
  text: string,
  ctx: IntentContext,
  commandList: string
): Promise<IntentDecision> {
  if (!ctx.model) return { action: 'delegate' };

  const messages: ChatTurn[] = [
    { role: 'user', content: `用户消息：${text}` }
  ];

  const systemPrompt = SYSTEM_PROMPT.replace('{{COMMANDS}}', commandList || '（无）').replace(
    '{{STATE}}',
    buildState(ctx)
  );

  const result = await callModelWithTools(
    ctx.model,
    systemPrompt,
    messages,
    [],
    async () => ({ content: '', isError: true })
  );

  if (!result.ok) {
    // 模型出错时不能让用户的消息丢掉，退回交给会话
    return { action: 'delegate' };
  }
  return parseDecision(result.content);
}

/** 让插件模型直接回答（不进会话），用于纯闲聊回合。 */
export async function replyWithModel(
  choice: ModelChoice,
  history: ChatTurn[],
  userText: string
): Promise<{ ok: boolean; text: string; error?: string }> {
  const messages: ChatTurn[] = [...history, { role: 'user', content: userText }];
  const result = await callModelWithTools(choice, '你是通过 QQ 与用户对话的助手，回答简洁口语化。', messages, [], async () => ({
    content: '',
    isError: true
  }));
  if (!result.ok) return { ok: false, text: '', error: result.error };
  return { ok: true, text: result.content.trim() };
}

/** 供工具循环执行内置工具（如需要时使用）。 */
export async function runAppTool(call: ToolCall): Promise<{ content: string; isError?: boolean }> {
  try {
    const result = await hostCall('host.tools.execute', {
      name: call.name,
      arguments: call.arguments,
      timeoutMs: 60000
    });
    if (result.status === 'error') {
      return { content: result.message ?? '工具执行失败', isError: true };
    }
    return { content: typeof result.data === 'string' ? result.data : JSON.stringify(result.data ?? '') };
  } catch (error) {
    return { content: error instanceof Error ? error.message : String(error), isError: true };
  }
}
