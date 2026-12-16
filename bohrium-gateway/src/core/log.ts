import type { LogEntry } from './types';

const MAX_LOGS = 200;
const logs: LogEntry[] = [];
let forwarder: ((entry: LogEntry) => void) | null = null;

export function setLogForwarder(fn: ((entry: LogEntry) => void) | null): void {
  forwarder = fn;
}

export function addLog(level: LogEntry['level'], message: string): void {
  const text = message.length > 1200 ? message.slice(0, 1200) + '…' : message;
  const entry: LogEntry = { at: Date.now(), level, message: text };
  logs.push(entry);
  if (logs.length > MAX_LOGS) logs.splice(0, logs.length - MAX_LOGS);
  if (forwarder) {
    try {
      forwarder(entry);
    } catch {
      // 日志转发失败不影响主流程
    }
  }
}

export function info(message: string): void {
  addLog('info', message);
}

export function warn(message: string): void {
  addLog('warn', message);
}

export function error(message: string): void {
  addLog('error', message);
}

export function recentLogs(limit = 120): LogEntry[] {
  return logs.slice(-limit).reverse();
}
