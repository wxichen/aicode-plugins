export interface ModelInfo {
  id: string;
  name: string;
  ctx: number;
  maxOut: number;
  vision: boolean;
  reasoning: boolean;
  efforts: string[];
  defaultEffort?: string;
  /** 官方 presentation.default=true 的模型，作为 auto/空模型名时的默认模型。 */
  isDefault?: boolean;
  /** 官方 presentation.sortOrder，数值小排在前面。 */
  sortOrder?: number;
  protocols: string[];
  vendor: string;
}

export type ClaimState = 'unknown' | 'received' | 'eligible' | 'ineligible';

export interface Account {
  id: string;
  uid: string;
  orgId: string;
  nickname: string;
  token: string;
  expiresAt: number;
  apiKey: string;
  apiKeyId: string;
  addedAt: number;
  disabled: boolean;
  photon?: number;
  claimState?: ClaimState;
  claimNote?: string;
  dailyDate?: string;
  dailyDone?: number;
  dailyTotal?: number;
  noviceOpen?: boolean;
  noviceDone?: number;
  noviceTotal?: number;
  lastStatusAt?: number;
  lastTaskAt?: number;
  lastTaskSummary?: string;
  lastTaskLines?: string[];
  lastAutoDate?: string;
  lastError?: string;
}

export interface Settings {
  gatewayToken: string;
  autoDailyEnabled: boolean;
  autoDailyTime: string;
  models: ModelInfo[];
  modelsAt: number;
  /** 模型目录来源版本：变更时旧缓存作废，启动后强制重新拉取。 */
  modelsSource: string;
}

/** Sigma 登录态直调目录（1.0.5 起使用）；旧版官方 API Key 网关目录已弃用。 */
export const MODELS_SOURCE = 'sigma-llm-v2';

export const DEFAULT_SETTINGS: Settings = {
  gatewayToken: '',
  autoDailyEnabled: true,
  autoDailyTime: '09:05',
  models: [],
  modelsAt: 0,
  modelsSource: ''
};

export type JobStepStatus = 'pending' | 'running' | 'ok' | 'skip' | 'error';

export interface JobStep {
  key: string;
  label: string;
  status: JobStepStatus;
  message?: string;
}

export interface JobState {
  accountId: string;
  action: string;
  running: boolean;
  startedAt: number;
  finishedAt?: number;
  steps: JobStep[];
  lines: string[];
  summary?: string;
  error?: string;
}

export interface LogEntry {
  at: number;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface PublicAccount {
  id: string;
  uid: string;
  orgId: string;
  nickname: string;
  disabled: boolean;
  expiresAt: number;
  daysLeft: number;
  expired: boolean;
  addedAt: number;
  photon?: number;
  claimState?: ClaimState;
  claimNote?: string;
  dailyDate?: string;
  dailyDone?: number;
  dailyTotal?: number;
  noviceOpen?: boolean;
  noviceDone?: number;
  noviceTotal?: number;
  lastStatusAt?: number;
  lastTaskAt?: number;
  lastTaskSummary?: string;
  lastTaskLines?: string[];
  lastAutoDate?: string;
  lastError?: string;
}
