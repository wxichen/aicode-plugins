/** 带稳定错误码的异常，handler 抛出后由 SDK 转成 JSON-RPC error。 */
export class PluginError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'PluginError';
    this.code = code;
  }
}

export function fail(code: string, message: string): never {
  throw new PluginError(code, message);
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
