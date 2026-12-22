// 录制代理客户端：接口与原 TrafficRecorder 对齐，实际代理运行在 transport 所在执行环境。
export class RecorderClient {
  constructor({ transport, root = '' }) {
    this.transport = transport
    this.root = root
    this.cachedInfo = { running: false, port: 0, url: '', upstream: '', recorded: 0, file: '' }
  }

  info() {
    return this.cachedInfo
  }

  async refresh() {
    try {
      this.cachedInfo = normalizeInfo(await this.transport.recorderInfo())
    } catch {
      this.cachedInfo = { running: false, port: 0, url: '', upstream: '', recorded: 0, file: '' }
    }
    return this.cachedInfo
  }

  async start({ port = 18090, upstream = '' } = {}) {
    const info = await this.transport.recorderStart({ port, upstream })
    this.cachedInfo = normalizeInfo(info)
    return this.cachedInfo
  }

  async stop() {
    const info = await this.transport.recorderStop()
    this.cachedInfo = normalizeInfo(info)
    return this.cachedInfo
  }

  async clear() {
    const info = await this.transport.recorderClear()
    this.cachedInfo = normalizeInfo(info)
    return this.cachedInfo
  }

  async list({ limit = 20 } = {}) {
    const result = await this.transport.recorderList(limit)
    return Array.isArray(result?.entries) ? result.entries : []
  }

  async har() {
    return this.transport.recorderHar()
  }

  async ingest(entries = []) {
    const result = await this.transport.recorderIngest(entries)
    await this.refresh()
    return { ingested: Number(result?.ingested) || 0, total: Number(result?.total) || this.cachedInfo.recorded || 0 }
  }
}

function normalizeInfo(raw) {
  const info = raw && typeof raw === 'object' ? raw : {}
  return {
    running: info.running === true,
    port: Number(info.port) || 0,
    url: typeof info.url === 'string' ? info.url : '',
    upstream: typeof info.upstream === 'string' ? info.upstream : '',
    recorded: Number(info.recorded) || 0,
    file: typeof info.file === 'string' ? info.file : '',
  }
}
