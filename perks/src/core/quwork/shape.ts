/**
 * 请求体形态：按 QuWork 客户端补齐字段（其余字段一个字不动）。
 * - deepseek 系：补 thinking 与 reasoning_effort
 * - stream：客户端恒为流式，补 stream 与 stream_options
 */
export function isDeepseekModel(model: unknown): boolean {
  const m = String(model ?? '').trim().toLowerCase();
  return m.startsWith('deepseek-') || m.startsWith('deepseek/');
}

export function shapeRequestBody(body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...body };
  out.stream = true;
  if (out.stream_options === undefined || out.stream_options === null) {
    out.stream_options = { include_usage: true };
  }
  if (isDeepseekModel(out.model)) {
    const effort = out.reasoning_effort === undefined ? 'high' : out.reasoning_effort;
    out.reasoning_effort = effort;
    if (out.thinking === undefined || out.thinking === null) {
      out.thinking = { type: String(effort).toLowerCase() === 'off' ? 'disabled' : 'enabled' };
    }
  }
  return out;
}
