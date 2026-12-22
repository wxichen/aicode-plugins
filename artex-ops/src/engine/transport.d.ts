// 引擎侧类型声明，供 bridge/ 与 host/ TypeScript 代码做静态检查。

export interface RequestOptions {
  url: string;
  rawPath?: string;
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  followRedirect?: boolean;
  maxRedirects?: number;
  rejectUnauthorized?: boolean;
  maxBytes?: number;
}

export interface RequestResult {
  status: number;
  ms: number;
  headers: Record<string, string>;
  setCookie: string[];
  body: string;
  bytes: number;
  truncated: boolean;
  finalUrl?: string;
  error: string;
}

export interface OobHitsOptions {
  sinceId?: number;
  limit?: number;
}

export interface Transport {
  mode: 'local' | 'remote';
  request(options: RequestOptions): Promise<RequestResult>;
  oobEnsure(config: Record<string, unknown>): Promise<Record<string, unknown>>;
  oobInfo(): Promise<Record<string, unknown>>;
  oobHits(options?: OobHitsOptions): Promise<{ hits: Record<string, unknown>[]; lastId: number; total: number }>;
  oobClose(): Promise<unknown>;
  recorderStart(options: { port?: number; upstream?: string }): Promise<Record<string, unknown>>;
  recorderStop(): Promise<Record<string, unknown>>;
  recorderInfo(): Promise<Record<string, unknown>>;
  recorderList(limit?: number): Promise<{ entries: Record<string, unknown>[] }>;
  recorderClear(): Promise<Record<string, unknown>>;
  recorderIngest(rows: Record<string, unknown>[]): Promise<Record<string, unknown>>;
  recorderHar(): Promise<Record<string, unknown>>;
  readEnvFile(file: string, maxBytes?: number): Promise<string>;
  writeEnvFile(file: string, content: string): Promise<{ ok: boolean; path?: string }>;
  close(): Promise<void>;
}
