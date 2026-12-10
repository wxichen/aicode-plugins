/**
 * 本地补丁：给 @jieapi/plugin-sdk 0.1.0 的 hostCall 补上按方法名推导的类型。
 * 运行时用的是 0.1.0（只走 NDJSON，不经过 IPC 二进制通道）。
 */

export interface HostFsReadResult {
  content: string;
  size: number;
}

export interface OkResult {
  ok: boolean;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool' | (string & {});
  content: string;
  timestamp: number;
  toolName?: string;
  isError: boolean;
  isCompacted: boolean;
  isContextSummary: boolean;
  isCompactionMarker: boolean;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  reasoning?: string;
  reasoningTruncated?: boolean;
  attachments?: unknown[];
}

export interface ChatSession {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  mode: string;
  isPinned: boolean;
}

export interface UserQuestionOption {
  label: string;
  description: string;
}

export interface UserQuestionItem {
  question: string;
  header: string;
  multiSelect: boolean;
  options: UserQuestionOption[];
}

export interface PendingUserQuestion {
  id: string;
  sessionId: string;
  questions: UserQuestionItem[];
}

export interface PlanApprovalRequest {
  id: string;
  sessionId?: string;
  reason: string;
}

export interface UserQuestionAnswer {
  question: string;
  selected: string[];
  customText?: string;
}

export interface ChatApprovals {
  sessionId: string;
  tool: Record<string, unknown> | null;
  question: PendingUserQuestion | null;
  plan: PlanApprovalRequest | null;
}

export interface ChatRun {
  running: boolean;
  status: string;
  error?: string;
  startedAt?: number;
  finishedAt?: number;
}

export type ChatMode = 'build' | 'plan';

declare module '@jieapi/plugin-sdk' {
  export interface HostMethodMap {
    'host.fs.read': { params: { path: string }; result: HostFsReadResult };
    'host.fs.write': { params: { path: string; content: string }; result: OkResult };
    'host.secrets.get': { params: { key: string }; result: { value: string } };
    'host.secrets.set': { params: { key: string; value: string }; result: OkResult };
    'host.secrets.delete': { params: { key: string }; result: OkResult };
    'host.secrets.list': { params: Record<string, never>; result: { keys: string[] } };
    'host.fs.mkdir': { params: { path: string }; result: OkResult };
    'host.fs.stat': {
      params: { path: string };
      result: { exists: boolean; isDir: boolean; size: number };
    };
    'host.fs.readBinary': { params: { path: string }; result: { base64: string; size: number } };
    'host.fs.writeBinary': { params: { path: string; base64: string }; result: OkResult };
    'host.fs.read': { params: { path: string }; result: HostFsReadResult };
    'host.app.info': {
      params: Record<string, never>;
      result: { workspace?: string; packageName?: string; version?: string };
    };
    'host.log': { params: { level: string; message: string; tag?: string }; result: OkResult };
    'host.chat.listSessions': {
      params: { includeSubagents?: boolean; limit?: number };
      result: { sessions: ChatSession[] };
    };
    'host.chat.createSession': {
      params: { title?: string; mode?: ChatMode };
      result: { session: ChatSession };
    };
    'host.chat.getSession': { params: { sessionId: string }; result: { session: ChatSession } };
    'host.chat.listMessages': {
      params: { sessionId: string; limit?: number; before?: number; after?: number };
      result: { sessionId: string; messages: ChatMessage[]; hasMore: boolean };
    };
    'host.chat.sendMessage': {
      params: { sessionId: string; text: string };
      result: { sessionId: string; accepted: boolean };
    };
    'host.chat.stop': { params: { sessionId: string }; result: { sessionId: string; accepted: boolean } };
    'host.chat.listApprovals': {
      params: { sessionId: string };
      result: {
        sessionId: string;
        tool: Record<string, unknown> | null;
        question: PendingUserQuestion | null;
        plan: PlanApprovalRequest | null;
      };
    };
    'host.chat.resolveQuestion': {
      params: { sessionId: string; requestId: string; answers: UserQuestionAnswer[] };
      result: { ok: boolean };
    };
    'host.chat.resolvePlanApproval': {
      params: { sessionId: string; requestId: string; choice: 'approve' | 'refine' };
      result: { ok: boolean };
    };
    'host.chat.getRunState': { params: { sessionId: string }; result: { sessionId: string; run: ChatRun } };
    'host.chat.waitForRun': {
      params: { sessionId: string; timeoutMs?: number };
      result: { sessionId: string; timedOut: boolean; run: ChatRun };
    };
    'host.model.listProviders': { params: Record<string, never>; result: { providers: unknown[] } };
    'host.model.listModels': { params: { providerId: string }; result: { providerId: string; models: unknown[]; selectedModel: string } };
    'host.model.create': { params: Record<string, unknown>; result: { handle: { id: string } } };
    'host.model.close': { params: { handleId: string }; result: { ok: boolean } };
    'host.model.start': { params: Record<string, unknown>; result: { streamId: string } };
    'host.model.read': {
      params: { streamId: string; cursor?: unknown; maxEvents?: number; waitMs?: number };
      result: {
        events: Array<{ type: string; text?: string }>;
        cursor?: unknown;
        done: boolean;
        status?: string;
        final?: Record<string, unknown>;
        error?: { code?: string; message?: string };
      };
    };
    'host.model.cancel': { params: { streamId: string }; result: { ok: boolean } };
    'host.tools.execute': {
      params: { name: string; arguments: Record<string, unknown>; sessionId?: string; timeoutMs?: number };
      result: { status: string; data?: unknown; message?: string };
    };
    'host.chat.renameSession': { params: { sessionId: string; title: string }; result: OkResult };
    'host.chat.deleteSession': { params: { sessionId: string }; result: { sessionId: string; accepted: boolean } };
  }

  export type ChatMessage = import('./sdk-host.js').ChatMessage;
  export type ChatApprovals = import('./sdk-host.js').ChatApprovals;
  export type PendingUserQuestion = import('./sdk-host.js').PendingUserQuestion;
  export type PlanApprovalRequest = import('./sdk-host.js').PlanApprovalRequest;
  export type UserQuestionAnswer = import('./sdk-host.js').UserQuestionAnswer;
  export type UserQuestionItem = import('./sdk-host.js').UserQuestionItem;

  export function hostCall<K extends keyof HostMethodMap>(
    method: K,
    params: HostMethodMap[K]['params']
  ): Promise<HostMethodMap[K]['result']>;
}
