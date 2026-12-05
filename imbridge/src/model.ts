import { hostCall } from '@jieapi/plugin-sdk';

/**
 * 插件自助调用已配置模型的封装。
 *
 * 宿主的模型句柄无状态：不保存对话历史，也不保存思考签名，
 * 跨轮上下文与工具循环都由这里维护。
 */

export interface ModelProvider {
  id: string;
  name?: string;
}

/** `listModels` 返回的模型元数据。 */
export interface ModelInfo {
  id: string;
  displayName?: string;
  contextTokens?: number | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  supportsTools?: boolean;
  supportsVision?: boolean;
  supportsReasoning?: boolean;
  inputCostUsdPerM?: number | null;
  outputCostUsdPerM?: number | null;
}

export interface ModelChoice {
  providerId: string;
  model: string;
}

export interface ChatTurn {
  role: 'user' | 'assistant' | 'tool';
  content: string;
  toolCallId?: string;
  name?: string;
  toolCalls?: ToolCall[];
  reasoning?: string;
  providerState?: { signature?: string; thinkingBlocksJson?: string };
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ToolDefinition {
  type: 'app' | 'custom';
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface ModelRequestResult {
  ok: boolean;
  content: string;
  toolCalls: ToolCall[];
  providerState?: { signature?: string; thinkingBlocksJson?: string };
  usage?: { input: number; output: number };
  error?: string;
}

let cachedHandle: { id: string; key: string } | null = null;

/** 列出可用供应商。 */
export async function listProviders(): Promise<ModelProvider[]> {
  try {
    const result = await hostCall('host.model.listProviders', {});
    return (result.providers ?? []) as ModelProvider[];
  } catch {
    return [];
  }
}

/** 列出某供应商下的模型，返回完整元数据用于展示。 */
export async function listModels(providerId: string): Promise<ModelInfo[]> {
  try {
    const result = await hostCall('host.model.listModels', { providerId });
    return ((result.models ?? []) as unknown[])
      .map((item) => {
        if (typeof item === 'string') return { id: item } as ModelInfo;
        const raw = item as Partial<ModelInfo> & { id?: string };
        return raw?.id ? (raw as ModelInfo) : undefined;
      })
      .filter((item): item is ModelInfo => Boolean(item?.id));
  } catch {
    return [];
  }
}

/** 释放旧句柄，切换模型时调用。 */
export async function releaseHandle(): Promise<void> {
  if (!cachedHandle) return;
  try {
    await hostCall('host.model.close', { handleId: cachedHandle.id });
  } catch {
    // 句柄可能已失效，忽略
  }
  cachedHandle = null;
}

async function ensureHandle(choice: ModelChoice, systemPrompt: string): Promise<string> {
  const key = `${choice.providerId}::${choice.model}::${systemPrompt.length}`;
  if (cachedHandle && cachedHandle.key === key) return cachedHandle.id;

  await releaseHandle();
  const result = await hostCall('host.model.create', {
    providerId: choice.providerId,
    model: choice.model,
    name: 'QQ 桥接',
    systemPrompt
  });
  const handleId = (result as { handle?: { id?: string } }).handle?.id;
  if (!handleId) throw new Error('创建模型句柄失败：响应里没有 handle.id');
  cachedHandle = { id: handleId, key };
  return handleId;
}

/** 解析流事件，直到 done。 */
async function readStream(streamId: string): Promise<ModelRequestResult> {
  let cursor: unknown;
  let content = '';
  for (let guard = 0; guard < 500; guard += 1) {
    const page = await hostCall('host.model.read', {
      streamId,
      cursor,
      maxEvents: 64,
      waitMs: 15000
    });

    for (const event of page.events ?? []) {
      if (event.type === 'text' && typeof event.text === 'string') content += event.text;
    }
    cursor = page.cursor;

    if (!page.done) continue;

    if (page.status === 'error') {
      const detail = page.error?.message ?? '模型请求失败';
      return { ok: false, content: '', toolCalls: [], error: detail.slice(0, 300) };
    }
    if (page.status === 'cancelled') {
      return { ok: false, content: '', toolCalls: [], error: '请求已取消' };
    }

    const final = page.final ?? {};
    const finalContent = typeof final.content === 'string' && final.content ? final.content : content;
    return {
      ok: true,
      content: finalContent,
      toolCalls: (final.toolCalls ?? []) as ToolCall[],
      providerState: final.providerState as ModelRequestResult['providerState'],
      usage: final.usage as ModelRequestResult['usage']
    };
  }
  return { ok: false, content: '', toolCalls: [], error: '读取流事件超时' };
}

/** 发起一次模型请求（单轮，不含工具循环）。 */
export async function callModel(
  choice: ModelChoice,
  systemPrompt: string,
  messages: ChatTurn[],
  tools?: ToolDefinition[],
  params?: Record<string, unknown>
): Promise<ModelRequestResult> {
  try {
    const handleId = await ensureHandle(choice, systemPrompt);
    const started = await hostCall('host.model.start', {
      handleId,
      messages: messages as never,
      ...(tools && tools.length > 0 ? { tools } : {}),
      ...(params ? { params } : {})
    });
    return await readStream(started.streamId);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, content: '', toolCalls: [], error: detail.slice(0, 300) };
  }
}

/**
 * 带工具循环的调用：模型请求工具 → 执行 → 回填结果 → 再来一轮。
 * 最多 4 轮，避免死循环。
 */
export async function callModelWithTools(
  choice: ModelChoice,
  systemPrompt: string,
  messages: ChatTurn[],
  tools: ToolDefinition[],
  runTool: (call: ToolCall) => Promise<{ content: string; isError?: boolean }>
): Promise<ModelRequestResult> {
  const history = [...messages];
  let last: ModelRequestResult | null = null;

  for (let round = 0; round < 4; round += 1) {
    const result = await callModel(choice, systemPrompt, history, tools);
    if (!result.ok) return result;

    if (result.toolCalls.length === 0) return result;

    // 回传顺序必须是 assistant（带 toolCalls）→ tool
    history.push({
      role: 'assistant',
      content: result.content,
      toolCalls: result.toolCalls,
      providerState: result.providerState
    });

    for (const call of result.toolCalls) {
      const outcome = await runTool(call);
      history.push({
        role: 'tool',
        toolCallId: call.id,
        name: call.name,
        content: outcome.isError ? `[失败] ${outcome.content}` : outcome.content
      });
    }
    last = result;
  }

  return last ?? { ok: false, content: '', toolCalls: [], error: '工具循环超出上限' };
}
