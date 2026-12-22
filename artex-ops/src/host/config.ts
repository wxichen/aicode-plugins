// 插件配置：直接读写插件进程本地的数据目录（AICODE_DATA_DIR，本地与 SSH 模式都在手机容器）。
// 不经过 host.fs.*：SSH 模式下 host.fs.* 指向远端服务器，配置会随执行环境漂移。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type NetworkMode = 'auto' | 'local' | 'remote';

export interface OobConfig {
  bindHost: string;
  port: number;
  publicHost: string;
  publicPort: number;
  dnsDomain: string;
}

export interface PluginConfig {
  networkMode: NetworkMode;
  oob: OobConfig;
}

export function defaultConfig(): PluginConfig {
  return {
    networkMode: 'auto',
    oob: { bindHost: '127.0.0.1', port: 0, publicHost: '', publicPort: 0, dnsDomain: '' },
  };
}

function dataRoot(): string {
  const fromEnv = process.env.AICODE_DATA_DIR;
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv.trim();
  return path.join(os.homedir(), '.aicode', 'plugins', 'data', 'wxichen.artex-ops');
}

function configPath(): string {
  return path.join(dataRoot(), 'config.json');
}

function pickMode(value: unknown): NetworkMode {
  return value === 'local' || value === 'remote' ? value : 'auto';
}

function pickPort(value: unknown, fallback: number): number {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 && num <= 65535 ? Math.trunc(num) : fallback;
}

export function normalizeConfig(raw: unknown): PluginConfig {
  const input = (raw && typeof raw === 'object' ? raw : {}) as { networkMode?: unknown; oob?: Record<string, unknown> };
  const oobRaw = (input.oob && typeof input.oob === 'object' ? input.oob : {}) as Record<string, unknown>;
  const base = defaultConfig();
  return {
    networkMode: pickMode(input.networkMode),
    oob: {
      bindHost: typeof oobRaw.bindHost === 'string' && oobRaw.bindHost.trim() !== '' ? oobRaw.bindHost.trim() : base.oob.bindHost,
      port: pickPort(oobRaw.port, base.oob.port),
      publicHost: typeof oobRaw.publicHost === 'string' ? oobRaw.publicHost.trim() : '',
      publicPort: pickPort(oobRaw.publicPort, 0),
      dnsDomain: typeof oobRaw.dnsDomain === 'string' ? oobRaw.dnsDomain.trim() : '',
    },
  };
}

export async function loadConfig(): Promise<PluginConfig> {
  try {
    const raw = fs.readFileSync(configPath(), 'utf8');
    return normalizeConfig(JSON.parse(raw));
  } catch {
    return defaultConfig();
  }
}

export async function saveConfig(raw: unknown): Promise<PluginConfig> {
  const config = normalizeConfig(raw);
  fs.mkdirSync(dataRoot(), { recursive: true });
  fs.writeFileSync(configPath(), JSON.stringify(config, null, 2) + '\n', 'utf8');
  return config;
}
