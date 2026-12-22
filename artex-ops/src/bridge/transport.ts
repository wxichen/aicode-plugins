// 远端 transport：与本地 transport 同一接口，实际经桥 RPC 落到 SSH 远端服务器。
import type { Transport, RequestOptions, RequestResult } from '../engine/transport';
import {
  ensureBridge,
  bridgeRequest,
  bridgeCall,
  readRemoteText,
  writeRemoteText,
} from './client';

export function createRemoteTransport(): Transport {
  return {
    mode: 'remote',
    request: (options: RequestOptions): Promise<RequestResult> => bridgeRequest(options),
    oobEnsure: (config) => bridgeCall('/oob/ensure', { config }),
    oobInfo: () => bridgeCall('/oob/info', {}),
    oobHits: (options) => bridgeCall('/oob/hits', { sinceId: options?.sinceId ?? 0, limit: options?.limit ?? 500 }),
    oobClose: () => bridgeCall('/oob/close', {}),
    recorderStart: (options) => bridgeCall('/recorder/start', { port: options.port ?? 18090, upstream: options.upstream ?? '' }),
    recorderStop: () => bridgeCall('/recorder/stop', {}),
    recorderInfo: () => bridgeCall('/recorder/info', {}),
    recorderList: (limit) => bridgeCall('/recorder/list', { limit }),
    recorderClear: () => bridgeCall('/recorder/clear', {}),
    recorderIngest: (rows) => bridgeCall('/recorder/ingest', { rows }),
    recorderHar: () => bridgeCall('/recorder/har', {}),
    readEnvFile: (file, maxBytes) => readRemoteText(file, maxBytes),
    writeEnvFile: (file, content) => writeRemoteText(file, content),
    async close() {
      await ensureBridge().catch(() => undefined);
    },
  };
}
