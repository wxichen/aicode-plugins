// engine.js / transport.js 的类型声明（JS 文件由 esbuild 打包，TS 只做调用侧检查）。
import type { Transport } from './transport';

export interface EngineStore {
  paths: { root: string };
  state: Record<string, any>;
  missionView?: () => Record<string, any> | null;
}

export interface Engine {
  store: EngineStore;
  dataDir: string;
  oob: { status(): Promise<Record<string, unknown>> };
  catalog(): { name: string; description: string; inputSchema: Record<string, unknown> }[];
  names(): string[];
  call(name: string, args?: Record<string, unknown>): Promise<unknown>;
  close(): Promise<void>;
}

export declare function createEngine(
  config?: { dataDir?: string; oob?: object },
  transport?: Transport | null
): Engine;
export declare function createLocalTransport(options?: { log?: (text: string) => void }): Transport;
