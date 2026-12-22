// OOB 客户端：对引擎内工具暴露与原 OobServer 一致的接口，
// 实际监听在 transport 所在执行环境（本地 netcore 或远端桥）。
//
// 回连计数（state.oobs[].hits）从拉取到的 hit.token 归属后在本机更新，
// 本地与远端两种模式走同一条路径。
const MAX_LOCAL_HITS = 500

export class OobClient {
  constructor({ store, transport, config = {} }) {
    this.store = store
    this.transport = transport
    this.config = config
    this.cachedInfo = emptyInfo()
    this.hits = []
    this.lastSeq = 0
    this.seen = new Set()
  }

  oobConfigForRequest() {
    return normalizeOobConfig(this.config?.oob ?? {})
  }

  dnsDomain() {
    const raw = this.config?.oob?.dnsDomain
    return typeof raw === 'string' ? raw.trim().replace(/^\.+|\.+$/g, '') : ''
  }

  /** 确保监听已启动（幂等），并同步回连。 */
  async ensure() {
    const cfg = this.oobConfigForRequest()
    const info = await this.transport.oobEnsure(cfg)
    this.cachedInfo = normalizeInfo(info, cfg)
    await this.sync()
    return this.cachedInfo
  }

  /** 只刷新监听状态信息（轻量，不等同于 ensure）。 */
  async status() {
    try {
      const cfg = this.oobConfigForRequest()
      const info = await this.transport.oobInfo()
      this.cachedInfo = normalizeInfo(info, cfg)
    } catch {
      this.cachedInfo = emptyInfo()
    }
    return this.cachedInfo
  }

  /** 刷新状态并拉取最新回连。 */
  async refresh() {
    const info = await this.status()
    await this.sync()
    return info
  }

  /** 拉取自上次以来新增的回连，按 token 归属并累计 hits。 */
  async sync() {
    let response = null
    try {
      response = await this.transport.oobHits({ sinceId: this.lastSeq, limit: MAX_LOCAL_HITS })
    } catch {
      return 0
    }
    const rows = Array.isArray(response?.hits) ? response.hits : []
    let added = 0
    for (const hit of rows) {
      const seq = Number(hit?.seq) || this.lastSeq + 1
      if (seq > this.lastSeq) this.lastSeq = seq
      if (this.seen.has(seq)) continue
      this.seen.add(seq)
      this.hits.push(hit)
      added += 1
      const token = String(hit?.token ?? '')
      if (token !== '') {
        const shot = this.store.oobShot(token)
        if (shot) {
          try {
            this.store.bumpHit(shot.id)
          } catch {}
        }
      }
    }
    if (this.seen.size > MAX_LOCAL_HITS * 2) {
      const keep = [...this.seen].slice(-MAX_LOCAL_HITS)
      this.seen = new Set(keep)
    }
    if (this.hits.length > MAX_LOCAL_HITS) this.hits.splice(0, this.hits.length - MAX_LOCAL_HITS)
    return added
  }

  info() {
    return this.cachedInfo
  }

  /** 与 OobServer.poll 相同的过滤语义：按探测点 token / 时间 / 条数。 */
  poll({ id = '', since = 0, limit = 20 } = {}) {
    let rows = this.hits
    if (id !== '') {
      const shot = this.store.oobShot(id)
      const token = shot?.token ?? id
      rows = rows.filter((hit) => hit.token === token)
    }
    if (since > 0) rows = rows.filter((hit) => hit.ts > since)
    const cap = Math.max(1, Math.min(100, Number(limit) || 20))
    return rows.slice(-cap)
  }

  async close() {
    try {
      await this.transport.oobClose()
    } catch {}
    this.cachedInfo = emptyInfo()
  }
}

function emptyInfo() {
  return { listening: false, bindHost: '', port: 0, publicHost: '', baseUrl: '', dns: { active: false }, hits: 0 }
}

function normalizeInfo(raw, cfg) {
  const info = raw && typeof raw === 'object' ? raw : {}
  return {
    listening: info.listening === true,
    bindHost: typeof info.bindHost === 'string' ? info.bindHost : cfg.bindHost,
    port: Number(info.port) || 0,
    publicHost: typeof info.publicHost === 'string' ? info.publicHost : cfg.publicHost,
    baseUrl: typeof info.baseUrl === 'string' ? info.baseUrl : '',
    dns: info.dns && typeof info.dns === 'object' ? info.dns : { active: false },
    hits: Number(info.hits) || 0,
  }
}

function normalizeOobConfig(raw) {
  const cfg = raw && typeof raw === 'object' ? raw : {}
  return {
    bindHost: typeof cfg.bindHost === 'string' && cfg.bindHost.trim() !== '' ? cfg.bindHost.trim() : '127.0.0.1',
    port: Number.isFinite(Number(cfg.port)) && Number(cfg.port) >= 0 ? Math.trunc(Number(cfg.port)) : 18080,
    publicHost: typeof cfg.publicHost === 'string' ? cfg.publicHost.trim() : '',
    publicPort: Number.isFinite(Number(cfg.publicPort)) && Number(cfg.publicPort) > 0 ? Math.trunc(Number(cfg.publicPort)) : 0,
    dns: cfg.dns && typeof cfg.dns === 'object' ? cfg.dns : { enabled: false },
  }
}
