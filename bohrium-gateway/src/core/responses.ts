/** OpenAI Responses API ↔ Chat Completions 转换（上游只有 chat 端点）。 */

type Obj = Record<string, unknown>;

function obj(value: unknown): Obj | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Obj) : null;
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const part of content) {
    const p = obj(part);
    if (!p) continue;
    const type = str(p.type);
    if (type === 'input_text' || type === 'output_text' || type === 'text') {
      parts.push(str(p.text));
    } else if (type === 'input_image') {
      const url = str(p.image_url) || str(obj(p.image_url)?.url);
      if (url) parts.push(url);
    }
  }
  return parts.join('');
}

function toChatContent(content: unknown): unknown {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return contentText(content);
  const parts: Obj[] = [];
  for (const part of content) {
    const p = obj(part);
    if (!p) continue;
    const type = str(p.type);
    if (type === 'input_text' || type === 'output_text' || type === 'text') {
      parts.push({ type: 'text', text: str(p.text) });
    } else if (type === 'input_image') {
      const url = str(p.image_url) || str(obj(p.image_url)?.url);
      if (url) parts.push({ type: 'image_url', image_url: { url } });
    }
  }
  return parts.length > 0 ? parts : '';
}

function convertTools(tools: unknown): Obj[] | undefined {
  if (!Array.isArray(tools)) return undefined;
  const out: Obj[] = [];
  for (const raw of tools) {
    const t = obj(raw);
    if (!t) continue;
    if (str(t.type) !== 'function') continue;
    if (t.function && typeof t.function === 'object') {
      out.push(t);
      continue;
    }
    const fn: Obj = { name: str(t.name) };
    if (typeof t.description === 'string') fn.description = t.description;
    if (t.parameters !== undefined) fn.parameters = t.parameters;
    out.push({ type: 'function', function: fn });
  }
  return out.length > 0 ? out : undefined;
}

export interface ResponsesToChat {
  chat: Obj;
  meta: { customToolNames: Set<string> };
}

/** Responses 请求体 → Chat 请求体。 */
export function responsesToChat(body: Obj, model: string): ResponsesToChat {
  const chat: Obj = { model };
  const messages: Obj[] = [];
  const instructions = str(body.instructions);
  if (instructions) messages.push({ role: 'system', content: instructions });

  const input = body.input;
  if (typeof input === 'string') {
    messages.push({ role: 'user', content: input });
  } else if (Array.isArray(input)) {
    for (const raw of input) {
      const item = obj(raw);
      if (!item) continue;
      const type = str(item.type);
      if (type === 'function_call') {
        const callId = str(item.call_id) || str(item.id) || `call_${messages.length}`;
        const call: Obj = {
          id: callId,
          type: 'function',
          function: { name: str(item.name), arguments: str(item.arguments) || '{}' }
        };
        const last = messages[messages.length - 1];
        if (last && last.role === 'assistant' && Array.isArray(last.tool_calls)) {
          (last.tool_calls as Obj[]).push(call);
        } else {
          messages.push({ role: 'assistant', content: null, tool_calls: [call] });
        }
      } else if (type === 'function_call_output') {
        messages.push({
          role: 'tool',
          tool_call_id: str(item.call_id),
          content: contentText(item.output) || str(item.output)
        });
      } else if (type === 'reasoning') {
        // 历史思考内容不回放，避免占上下文
      } else {
        const role = str(item.role) || (type === 'message' ? 'user' : 'user');
        messages.push({ role, content: toChatContent(item.content) });
      }
    }
  } else if (obj(input)) {
    const item = obj(input) as Obj;
    messages.push({ role: str(item.role) || 'user', content: toChatContent(item.content) });
  }
  if (messages.length === 0) messages.push({ role: 'user', content: '' });
  chat.messages = messages;

  const tools = convertTools(body.tools);
  if (tools) chat.tools = tools;
  if (body.tool_choice !== undefined) chat.tool_choice = body.tool_choice;
  if (body.parallel_tool_calls !== undefined) chat.parallel_tool_calls = body.parallel_tool_calls;
  if (body.temperature !== undefined) chat.temperature = body.temperature;
  if (body.top_p !== undefined) chat.top_p = body.top_p;
  if (body.max_output_tokens !== undefined) chat.max_tokens = body.max_output_tokens;
  else if (body.max_completion_tokens !== undefined) chat.max_tokens = body.max_completion_tokens;
  if (body.reasoning !== undefined) {
    const reasoning = obj(body.reasoning);
    if (reasoning && typeof reasoning.effort === 'string') chat.reasoning_effort = reasoning.effort;
  }
  if (typeof body.reasoning_effort === 'string') chat.reasoning_effort = body.reasoning_effort;
  if (body.stream === true) chat.stream = true;
  if (body.stream_options !== undefined) chat.stream_options = body.stream_options;
  if (body.user !== undefined) chat.user = body.user;
  return { chat, meta: { customToolNames: new Set() } };
}

function statusOf(finishReason: string): string {
  return finishReason === 'length' || finishReason === 'max_tokens' || finishReason === 'content_filter'
    ? 'incomplete'
    : 'completed';
}

function messageItem(id: string, text: string): Obj {
  return {
    type: 'message',
    id: `msg_${id}`,
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }]
  };
}

function functionCallItem(callId: string, name: string, args: string): Obj {
  return {
    type: 'function_call',
    id: `fc_${callId}`,
    call_id: callId,
    name,
    arguments: args || '{}',
    status: 'completed'
  };
}

/** Chat 非流式 JSON → Responses 对象。 */
export function chatToResponses(chatJson: Obj, model: string, id: string): Obj {
  const choices = Array.isArray(chatJson.choices) ? chatJson.choices : [];
  const choice = obj(choices[0]) ?? {};
  const message = obj(choice.message) ?? {};
  const output: Obj[] = [];
  const reasoning = str(message.reasoning_content);
  if (reasoning) {
    output.push({
      type: 'reasoning',
      id: `rs_${id}`,
      summary: [{ type: 'summary_text', text: reasoning }]
    });
  }
  const text = str(message.content);
  if (text) output.push(messageItem(id, text));
  const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  for (const raw of toolCalls) {
    const tc = obj(raw);
    if (!tc) continue;
    const fn = obj(tc.function) ?? {};
    output.push(functionCallItem(str(tc.id) || `call_${id}`, str(fn.name), str(fn.arguments)));
  }
  const finish = str(choice.finish_reason);
  const status = statusOf(finish);
  const usage = obj(chatJson.usage) ?? {};
  const inputTokens = Number(usage.prompt_tokens) || 0;
  const outputTokens = Number(usage.completion_tokens) || 0;
  const response: Obj = {
    id,
    object: 'response',
    created_at: Math.floor(Date.now() / 1000),
    model,
    status,
    output,
    usage: {
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      total_tokens: inputTokens + outputTokens
    }
  };
  if (status === 'incomplete') {
    response.incomplete_details = { reason: finish === 'content_filter' ? 'content_filter' : 'max_output_tokens' };
  }
  return response;
}

/** 流式 Responses 事件组装器：把上游 Chat SSE 转成 Responses 事件。 */
export class ResponsesStream {
  private created = false;
  private textOpen = false;
  private reasoningOpen = false;
  private text = '';
  private reasoning = '';
  private finishReason = '';
  private usage: Obj | null = null;
  private readonly tools = new Map<number, { id: string; name: string; args: string; outIndex: number; done: boolean }>();
  private outCount = 0;
  private readonly outputOrder: Array<{ kind: 'reasoning' | 'message' | 'tool'; key: number }> = [];

  constructor(
    private readonly id: string,
    private readonly model: string,
    private readonly emit: (event: string, data: Obj) => void
  ) {}

  start(): void {
    if (this.created) return;
    this.created = true;
    this.emit('response.created', {
      response: {
        id: this.id,
        object: 'response',
        status: 'in_progress',
        created_at: Math.floor(Date.now() / 1000),
        model: this.model,
        output: []
      }
    });
  }

  feed(chunk: Obj): void {
    const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
    const choice = obj(choices[0]);
    if (choice) {
      const delta = obj(choice.delta) ?? {};
      const reasoning = str(delta.reasoning_content);
      if (reasoning) this.pushReasoning(reasoning);
      const text = str(delta.content);
      if (text) this.pushText(text);
      const toolCalls = Array.isArray(delta.tool_calls) ? delta.tool_calls : [];
      for (const raw of toolCalls) {
        const tc = obj(raw);
        if (!tc) continue;
        this.pushToolCall(Number(tc.index) || 0, tc);
      }
      const finish = str(choice.finish_reason);
      if (finish) this.finishReason = finish;
    }
    const usage = obj(chunk.usage);
    if (usage) this.usage = usage;
  }

  private emitItemAdded(index: number, item: Obj): void {
    this.emit('response.output_item.added', { output_index: index, item });
  }

  private pushReasoning(delta: string): void {
    if (!this.reasoningOpen) {
      const index = this.outCount++;
      this.reasoningOpen = true;
      this.outputOrder.push({ kind: 'reasoning', key: index });
      this.emitItemAdded(index, { type: 'reasoning', id: `rs_${this.id}`, summary: [] });
      this.emit('response.reasoning_summary_part.added', {
        item_id: `rs_${this.id}`,
        output_index: index,
        summary_index: 0,
        part: { type: 'summary_text' }
      });
    }
    this.reasoning += delta;
    const index = this.outputOrder.find((o) => o.kind === 'reasoning')?.key ?? 0;
    this.emit('response.reasoning_summary_text.delta', {
      item_id: `rs_${this.id}`,
      output_index: index,
      summary_index: 0,
      delta
    });
  }

  private pushText(delta: string): void {
    if (!this.textOpen) {
      const index = this.outCount++;
      this.textOpen = true;
      this.outputOrder.push({ kind: 'message', key: index });
      this.emitItemAdded(index, {
        type: 'message',
        id: `msg_${this.id}`,
        role: 'assistant',
        status: 'in_progress',
        content: []
      });
      this.emit('response.content_part.added', {
        item_id: `msg_${this.id}`,
        output_index: index,
        content_index: 0,
        part: { type: 'output_text', text: '', annotations: [] }
      });
    }
    const index = this.outputOrder.find((o) => o.kind === 'message')?.key ?? 0;
    this.text += delta;
    this.emit('response.output_text.delta', {
      item_id: `msg_${this.id}`,
      output_index: index,
      content_index: 0,
      delta
    });
  }

  private pushToolCall(streamIndex: number, tc: Obj): void {
    let tool = this.tools.get(streamIndex);
    if (!tool) {
      const outIndex = this.outCount++;
      const fn = obj(tc.function) ?? {};
      tool = {
        id: str(tc.id) || `call_${this.id}_${streamIndex}`,
        name: str(fn.name),
        args: '',
        outIndex,
        done: false
      };
      this.tools.set(streamIndex, tool);
      this.outputOrder.push({ kind: 'tool', key: streamIndex });
      this.emitItemAdded(outIndex, {
        type: 'function_call',
        id: `fc_${tool.id}`,
        call_id: tool.id,
        name: tool.name,
        arguments: '',
        status: 'in_progress'
      });
    }
    const fn = obj(tc.function);
    if (fn) {
      if (!tool.name && str(fn.name)) tool.name = str(fn.name);
      const args = str(fn.arguments);
      if (args) {
        tool.args += args;
        this.emit('response.function_call_arguments.delta', {
          item_id: `fc_${tool.id}`,
          output_index: tool.outIndex,
          delta: args
        });
      }
    }
  }

  finish(): void {
    if (!this.created) this.start();
    const status = statusOf(this.finishReason);
    const output: Obj[] = [];
    const sortedOutputs = [...this.outputOrder].sort((a, b) => {
      const ka = a.kind === 'reasoning' ? -1 : a.kind === 'message' ? 0 : a.key + 1;
      const kb = b.kind === 'reasoning' ? -1 : b.kind === 'message' ? 0 : b.key + 1;
      return ka - kb;
    });
    for (const entry of sortedOutputs) {
      if (entry.kind === 'reasoning') {
        const item: Obj = {
          type: 'reasoning',
          id: `rs_${this.id}`,
          summary: [{ type: 'summary_text', text: this.reasoning }]
        };
        this.emit('response.reasoning_summary_text.done', {
          item_id: `rs_${this.id}`,
          output_index: entry.key,
          summary_index: 0,
          text: this.reasoning
        });
        this.emit('response.output_item.done', { output_index: entry.key, item });
        output.push(item);
      } else if (entry.kind === 'message') {
        const item = messageItem(this.id, this.text);
        this.emit('response.output_text.done', {
          item_id: `msg_${this.id}`,
          output_index: entry.key,
          content_index: 0,
          text: this.text
        });
        this.emit('response.output_item.done', { output_index: entry.key, item });
        output.push(item);
      } else {
        const tool = this.tools.get(entry.key);
        if (!tool) continue;
        const item = functionCallItem(tool.id, tool.name, tool.args || '{}');
        this.emit('response.function_call_arguments.done', {
          item_id: `fc_${tool.id}`,
          output_index: tool.outIndex,
          arguments: tool.args || '{}'
        });
        this.emit('response.output_item.done', { output_index: tool.outIndex, item });
        output.push(item);
      }
    }
    const usageObj = this.usage ?? {};
    const inputTokens = Number(usageObj.prompt_tokens) || 0;
    const outputTokens = Number(usageObj.completion_tokens) || 0;
    const response: Obj = {
      id: this.id,
      object: 'response',
      status,
      created_at: Math.floor(Date.now() / 1000),
      model: this.model,
      output,
      usage: {
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        total_tokens: inputTokens + outputTokens
      }
    };
    if (status === 'incomplete') {
      response.incomplete_details = { reason: this.finishReason === 'content_filter' ? 'content_filter' : 'max_output_tokens' };
    }
    this.emit(status === 'incomplete' ? 'response.incomplete' : 'response.completed', { response });
  }
}
