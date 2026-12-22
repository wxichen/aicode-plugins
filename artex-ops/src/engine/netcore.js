// 网络内核：出站 HTTP 请求、OOB 回连监听、录制代理。
//
// 同一份实现运行在两个地方：
// - 本地容器模式：插件进程内直接调用（createNetCore）；
// - SSH 远程模式：打成单文件桥部署到远端执行环境，经 HTTP RPC 调用。
// 只依赖 Node 内置模块，不引入任何第三方依赖。
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import dgram from 'node:dgram'
import os from 'node:os'
import { URL } from 'node:url'

const MAX_HITS = 500
const MAX_HIT_BODY = 4096
const HIT_HEADER_MAX = 300
const TOKEN_RE = /[a-f0-9]{16,}/
const REC_MAX_BODY = 64 * 1024

function truncate(value, max) {
  const text = typeof value === 'string' ? value : String(value ?? '')
  return text.length <= max ? text : `${text.slice(0, max)}…(+${text.length - max}B)`
}

function clipText(text) {
  const value = String(text ?? '')
  return value.length > REC_MAX_BODY ? `${value.slice(0, REC_MAX_BODY)}…(truncated)` : value
}

function pickHeaders(headers) {
  const out = {}
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (value === undefined) continue
    out[key] = truncate(Array.isArray(value) ? value.join(', ') : String(value), HIT_HEADER_MAX)
  }
  return out
}

function headerValue(headers, name) {
  const target = name.toLowerCase()
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (key.toLowerCase() === target) return value
  }
  return undefined
}

function normaliseHeaders(raw) {
  const out = {}
  for (const [key, value] of Object.entries(raw ?? {})) {
    if (value === undefined || value === null) continue
    out[String(key).toLowerCase()] = String(value)
  }
  return out
}

function normaliseBody(method, headers, body) {
  let payload = body
  if (payload !== undefined && payload !== null && typeof payload === 'object' && !Buffer.isBuffer(payload)) {
    if (!Object.keys(headers).some((key) => key.toLowerCase() === 'content-type')) {
      headers['content-type'] = 'application/json'
    }
    payload = JSON.stringify(payload)
  }
  if (method === 'GET' || method === 'HEAD') payload = undefined
  if (payload === undefined || payload === null) return null
  const buffer = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8')
  if (!Object.keys(headers).some((key) => key.toLowerCase() === 'content-length')) {
    headers['content-length'] = String(buffer.length)
  }
  return buffer
}

function performOnce({ url, rawPath = '', method = 'GET', headers = {}, body = null, timeoutMs = 9000, rejectUnauthorized = true, maxBytes = 20 * 1024 * 1024 }) {
  return new Promise((resolve) => {
    const started = performance.now()
    let parsed
    try {
      parsed = new URL(url)
    } catch (error) {
      resolve({ status: 0, ms: 0, headers: {}, setCookie: [], body: Buffer.alloc(0), bytes: 0, truncated: false, error: `bad url: ${error?.message ?? error}` })
      return
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      resolve({ status: 0, ms: 0, headers: {}, setCookie: [], body: Buffer.alloc(0), bytes: 0, truncated: false, error: `unsupported protocol: ${parsed.protocol}` })
      return
    }
    const isHttps = parsed.protocol === 'https:'
    const lib = isHttps ? https : http
    const outHeaders = normaliseHeaders(headers)
    const payload = normaliseBody(String(method).toUpperCase(), outHeaders, body)
    const path = rawPath !== '' ? rawPath : `${parsed.pathname || '/'}${parsed.search || ''}`
    let settled = false
    let timer = null
    const finish = (result) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(result)
    }
    const req = lib.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path,
        method: String(method).toUpperCase(),
        headers: outHeaders,
        rejectUnauthorized,
      },
      (res) => {
        const chunks = []
        let size = 0
        let truncated = false
        res.on('data', (chunk) => {
          size += chunk.length
          if (size > maxBytes) {
            truncated = true
            const keep = maxBytes - (size - chunk.length)
            if (keep > 0) chunks.push(chunk.subarray(0, keep))
            res.destroy()
            return
          }
          chunks.push(chunk)
        })
        const complete = () => {
          const buffer = Buffer.concat(chunks)
          const headersOut = {}
          let setCookie = []
          for (const [key, value] of Object.entries(res.headers ?? {})) {
            if (value === undefined) continue
            const lower = key.toLowerCase()
            if (lower === 'set-cookie') {
              setCookie = Array.isArray(value) ? value.slice() : [String(value)]
              continue
            }
            headersOut[lower] = Array.isArray(value) ? value.join(', ') : String(value)
          }
          finish({
            status: res.statusCode ?? 0,
            ms: Math.round(performance.now() - started),
            headers: headersOut,
            setCookie,
            body: buffer,
            bytes: size,
            truncated,
            error: '',
          })
        }
        res.on('end', complete)
        res.on('close', () => {
          if (!settled) complete()
        })
        res.on('error', (error) => finish({ status: 0, ms: Math.round(performance.now() - started), headers: {}, setCookie: [], body: Buffer.alloc(0), bytes: 0, truncated: false, error: String(error?.message ?? error) }))
      }
    )
    timer = setTimeout(() => {
      try {
        req.destroy(new Error('timeout'))
      } catch {}
    }, Math.max(1, Number(timeoutMs) || 9000))
    req.on('timeout', () => {
      try {
        req.destroy(new Error('timeout'))
      } catch {}
    })
    req.on('error', (error) => {
      finish({ status: 0, ms: Math.round(performance.now() - started), headers: {}, setCookie: [], body: Buffer.alloc(0), bytes: 0, truncated: false, error: String(error?.message ?? error) })
    })
    if (payload !== null && payload.length > 0) req.write(payload)
    req.end()
  })
}

async function requestWithRedirects(options) {
  let method = String(options.method ?? 'GET').toUpperCase()
  let url = options.url
  let headers = { ...(options.headers ?? {}) }
  let body = options.body ?? null
  let rawPath = options.rawPath ?? ''
  const follow = options.followRedirect === true
  const maxRedirects = Math.min(10, Math.max(0, Number(options.maxRedirects ?? 5)))
  const started = performance.now()
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const result = await performOnce({
      url,
      rawPath: hop === 0 ? rawPath : '',
      method,
      headers,
      body: method === 'GET' || method === 'HEAD' ? null : body,
      timeoutMs: options.timeoutMs,
      rejectUnauthorized: options.rejectUnauthorized !== false,
      maxBytes: options.maxBytes,
    })
    if (result.status === 0 || !follow) return { ...result, ms: Math.round(performance.now() - started), finalUrl: url }
    const location = headerValue(result.headers, 'location')
    if (![301, 302, 303, 307, 308].includes(result.status) || !location || hop === maxRedirects) {
      return { ...result, ms: Math.round(performance.now() - started), finalUrl: url }
    }
    let nextUrl
    try {
      nextUrl = new URL(location, url).href
    } catch {
      return { ...result, ms: Math.round(performance.now() - started), finalUrl: url }
    }
    if (result.status === 303 || ((result.status === 301 || result.status === 302) && method === 'POST')) {
      method = 'GET'
      body = null
      headers = Object.fromEntries(
        Object.entries(headers).filter(([key]) => !['content-type', 'content-length'].includes(key.toLowerCase()))
      )
    }
    url = nextUrl
    rawPath = ''
  }
  return { status: 0, ms: Math.round(performance.now() - started), headers: {}, setCookie: [], body: Buffer.alloc(0), bytes: 0, truncated: false, error: 'too many redirects', finalUrl: url }
}

async function request(options = {}) {
  const result = await requestWithRedirects({
    url: String(options.url ?? ''),
    rawPath: typeof options.rawPath === 'string' ? options.rawPath : '',
    method: options.method ?? 'GET',
    headers: options.headers ?? {},
    body: options.body ?? null,
    timeoutMs: Number(options.timeoutMs) || 9000,
    followRedirect: options.followRedirect === true,
    maxRedirects: Number(options.maxRedirects) || 5,
    rejectUnauthorized: options.rejectUnauthorized !== false,
    maxBytes: Number(options.maxBytes) || 20 * 1024 * 1024,
  })
  const text = result.body.toString('utf8')
  return {
    status: result.status,
    ms: result.ms,
    headers: result.headers,
    setCookie: result.setCookie,
    body: text,
    bytes: result.bytes,
    truncated: result.truncated === true,
    finalUrl: result.finalUrl,
    error: result.error ?? '',
  }
}

function decodeQName(buffer) {
  const labels = []
  let offset = 12
  while (offset < buffer.length) {
    const length = buffer[offset]
    if (length === 0) break
    if ((length & 0xc0) !== 0) {
      offset += 2
      break
    }
    labels.push(buffer.toString('ascii', offset + 1, offset + 1 + length))
    offset += length + 1
  }
  return labels.join('.')
}

function buildAnswer(query, ip = '127.0.0.1') {
  const answer = Buffer.alloc(query.length + 16)
  query.copy(answer, 0)
  answer.writeUInt16BE(0x8180, 2)
  answer.writeUInt16BE(1, 6)
  let offset = 12
  while (offset < query.length && query[offset] !== 0) {
    if ((query[offset] & 0xc0) !== 0) {
      offset += 2
      break
    }
    offset += query[offset] + 1
  }
  offset += 1
  answer.writeUInt16BE(0xc00c, offset)
  answer.writeUInt16BE(1, offset + 2)
  answer.writeUInt16BE(1, offset + 4)
  answer.writeUInt32BE(1, offset + 6)
  answer.writeUInt16BE(4, offset + 10)
  const octets = ip.split('.').map((part) => Number(part) & 0xff)
  for (let i = 0; i < 4; i++) answer[offset + 12 + i] = octets[i] ?? 0
  return answer.subarray(0, offset + 16)
}

function defaultPublicHost() {
  const nets = os.networkInterfaces()
  for (const name of Object.keys(nets)) {
    for (const entry of nets[name] ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) return entry.address
    }
  }
  return '127.0.0.1'
}

class OobServer {
  constructor(log) {
    this.log = log
    this.httpServer = null
    this.dnsSocket = null
    this.bound = null
    this.dnsBound = null
    this.activeConfig = null
    this.lastConfig = ''
    this.hits = []
    this.hitSeq = 0
    this.starting = null
  }

  desiredConfig(config = {}) {
    return {
      bindHost: typeof config.bindHost === 'string' && config.bindHost.trim() !== '' ? config.bindHost.trim() : '127.0.0.1',
      port: Number.isFinite(Number(config.port)) && Number(config.port) >= 0 && Number(config.port) <= 65535 ? Math.trunc(Number(config.port)) : 18080,
      publicHost: typeof config.publicHost === 'string' ? config.publicHost.trim() : '',
      publicPort: Number.isFinite(Number(config.publicPort)) && Number(config.publicPort) > 0 ? Math.trunc(Number(config.publicPort)) : 0,
      dns: config.dns && typeof config.dns === 'object' ? config.dns : { enabled: false },
    }
  }

  publicHostOf(cfg) {
    if (cfg.publicHost !== '') return cfg.publicHost
    if (cfg.bindHost === '0.0.0.0' || cfg.bindHost === '::') return defaultPublicHost()
    return cfg.bindHost
  }

  baseUrl(cfg = this.activeConfig) {
    if (!this.bound || !cfg) return ''
    const port = cfg.publicPort > 0 ? cfg.publicPort : this.bound.port
    return `http://${this.publicHostOf(cfg)}:${port}`
  }

  info() {
    return {
      listening: this.bound !== null,
      bindHost: this.bound?.host ?? '',
      port: this.bound?.port ?? 0,
      publicHost: this.bound && this.activeConfig ? this.publicHostOf(this.activeConfig) : '',
      baseUrl: this.baseUrl(),
      dns: this.dnsBound ?? { active: false },
      hits: this.hits.length,
    }
  }

  async ensure(rawConfig = {}) {
    const cfg = this.desiredConfig(rawConfig)
    const key = JSON.stringify(cfg)
    if (this.bound && this.lastConfig === key) return this.info()
    if (this.starting) await this.starting.catch(() => {})
    if (this.bound && this.lastConfig !== key) await this.close()
    this.activeConfig = cfg
    this.lastConfig = key
    this.starting = (async () => {
      const listen = (port) =>
        new Promise((resolve, reject) => {
          const server = http.createServer((req, res) => this.handleRequest(req, res))
          server.on('clientError', (_error, socket) => socket.destroy())
          const onError = (error) => {
            server.removeListener('listening', onListening)
            reject(error)
          }
          const onListening = () => {
            server.removeListener('error', onError)
            resolve(server)
          }
          server.once('error', onError)
          server.once('listening', onListening)
          server.listen(port, cfg.bindHost)
        })
      try {
        this.httpServer = await listen(cfg.port)
      } catch (error) {
        if ((error?.code === 'EADDRINUSE' || error?.code === 'EACCES') && cfg.port !== 0) {
          this.httpServer = await listen(0)
        } else {
          throw error
        }
      }
      const address = this.httpServer.address()
      this.bound = { port: typeof address === 'object' && address ? address.port : 0, host: cfg.bindHost }
      this.httpServer.unref?.()
      this.log(`oob http listening on ${cfg.bindHost}:${this.bound.port} (public ${this.publicHostOf(cfg)})`)
      await this.startDns(cfg)
      return this.info()
    })()
    try {
      return await this.starting
    } finally {
      this.starting = null
    }
  }

  async startDns(cfg) {
    const dnsConfig = cfg.dns ?? {}
    if (dnsConfig.enabled !== true) return
    const port = Number(dnsConfig.port ?? 53)
    const bindHost = typeof dnsConfig.bindHost === 'string' ? dnsConfig.bindHost : '0.0.0.0'
    const socket = dgram.createSocket('udp4')
    await new Promise((resolve) => {
      socket.once('error', (error) => {
        this.dnsBound = { active: false, error: error?.code ?? String(error) }
        this.log(`oob dns disabled: ${this.dnsBound.error}`)
        try {
          socket.close()
        } catch {}
        resolve()
      })
      socket.on('message', (message, remote) => {
        try {
          const qname = decodeQName(message)
          this.recordHit({
            proto: 'dns',
            path: qname,
            method: 'QUERY',
            remote: `${remote.address}:${remote.port}`,
            headers: {},
            body: '',
          })
          const isQuery = message.length > 4 && (message[2] & 0x80) === 0
          if (isQuery) socket.send(buildAnswer(message), remote.port, remote.address, () => {})
        } catch (error) {
          this.log(`oob dns parse error: ${error?.message ?? error}`)
        }
      })
      socket.bind(port, bindHost, () => {
        socket.unref?.()
        this.dnsBound = { active: true, port, bindHost }
        this.log(`oob dns listening on ${bindHost}:${port}`)
        resolve()
      })
    })
    this.dnsSocket = socket
  }

  handleRequest(req, res) {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      if (size >= MAX_HIT_BODY) return
      size += chunk.length
      chunks.push(chunk)
    })
    req.on('end', () => {
      const body = truncate(Buffer.concat(chunks).toString('utf8'), MAX_HIT_BODY)
      this.recordHit({
        proto: 'http',
        path: truncate(req.url ?? '/', 2048),
        method: req.method ?? 'GET',
        remote: `${req.socket?.remoteAddress ?? '?'}:${req.socket?.remotePort ?? 0}`,
        headers: pickHeaders(req.headers),
        body,
      })
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      res.end('ok\n')
    })
    req.on('error', () => {})
  }

  recordHit({ proto, path: hitPath, method, remote, headers, body }) {
    const haystack = `${hitPath} ${body} ${headers?.['x-forwarded-host'] ?? ''}`
    const match = haystack.match(TOKEN_RE)
    const token = match ? match[0] : ''
    this.hitSeq += 1
    const hit = {
      seq: this.hitSeq,
      ts: Date.now(),
      proto,
      token,
      method,
      path: truncate(hitPath, 2048),
      remote,
      headers,
      body,
    }
    this.hits.push(hit)
    if (this.hits.length > MAX_HITS) this.hits.splice(0, this.hits.length - MAX_HITS)
    return hit
  }

  queryHits({ sinceId = 0, limit = 500 } = {}) {
    const since = Math.max(0, Number(sinceId) || 0)
    const rows = this.hits.filter((hit) => hit.seq > since)
    const cap = Math.max(1, Math.min(MAX_HITS, Number(limit) || 500))
    return { hits: rows.slice(-cap), lastId: this.hitSeq, total: this.hits.length }
  }

  async close() {
    const closers = []
    if (this.httpServer) {
      const server = this.httpServer
      this.httpServer = null
      this.bound = null
      closers.push(new Promise((resolve) => server.close(() => resolve())))
    }
    if (this.dnsSocket) {
      const socket = this.dnsSocket
      this.dnsSocket = null
      this.dnsBound = null
      closers.push(new Promise((resolve) => socket.close(() => resolve())))
    }
    this.activeConfig = null
    this.lastConfig = ''
    await Promise.all(closers)
  }
}

function headerPairs(headers = {}) {
  return Object.entries(headers).map(([name, value]) => ({
    name,
    value: Array.isArray(value) ? value.join(', ') : String(value ?? ''),
  }))
}

class Recorder {
  constructor(log) {
    this.log = log
    this.server = null
    this.sockets = new Set()
    this.entries = []
    this.seq = 0
    this.port = 0
    this.upstream = ''
  }

  info() {
    return {
      running: this.server !== null,
      port: this.port,
      url: this.server ? `http://127.0.0.1:${this.port}` : '',
      upstream: this.upstream,
      recorded: this.entries.length,
      file: '',
    }
  }

  record(entry) {
    this.seq += 1
    const row = { id: `rec-${this.seq}`, ts: Date.now(), ...entry }
    this.entries.push(row)
    if (this.entries.length > 3000) this.entries.splice(0, this.entries.length - 3000)
    return row
  }

  list(limit = 20) {
    return this.entries.slice(-Math.max(1, Math.min(100, Number(limit) || 20))).reverse()
  }

  async start({ port = 18090, upstream = '' } = {}) {
    if (this.server) return this.info()
    this.upstream = String(upstream ?? '').replace(/\/+$/, '')
    const server = http.createServer((req, res) => {
      this.handle(req, res).catch((error) => {
        try {
          res.writeHead(502, { 'content-type': 'text/plain' })
          res.end(`recorder error: ${error?.message ?? error}`)
        } catch {}
      })
    })
    server.on('connect', (req, clientSocket, head) => {
      const hostPort = String(req.url ?? '')
      const [host, portText] = hostPort.split(':')
      const targetPort = Number(portText) || 443
      this.record({
        method: 'CONNECT',
        url: `https://${hostPort}`,
        tunnel: true,
        status: 200,
        note: 'HTTPS 隧道：未解密（无 CA），只记录目标；抓 TLS 内容请用浏览器导出 HAR → pt_recon action=import',
      })
      const upstreamSocket = net.connect(targetPort, host, () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (head && head.length > 0) upstreamSocket.write(head)
        upstreamSocket.pipe(clientSocket)
        clientSocket.pipe(upstreamSocket)
      })
      upstreamSocket.on('error', () => clientSocket.destroy())
      clientSocket.on('error', () => upstreamSocket.destroy())
    })
    this.server = server
    await new Promise((resolve, reject) => {
      const onError = (error) => reject(error)
      server.once('error', onError)
      const listenPort = Number.isFinite(Number(port)) && Number(port) >= 0 ? Number(port) : 18090
      server.listen(listenPort, '127.0.0.1', () => {
        server.removeListener('error', onError)
        this.port = server.address().port
        resolve()
      })
    })
    server.on('connection', (socket) => {
      this.sockets.add(socket)
      socket.on('close', () => this.sockets.delete(socket))
    })
    this.log(`recorder listening on 127.0.0.1:${this.port}`)
    return this.info()
  }

  async stop() {
    const server = this.server
    this.server = null
    if (!server) return this.info()
    for (const socket of this.sockets) {
      try {
        socket.destroy()
      } catch {}
    }
    this.sockets.clear()
    await new Promise((resolve) => server.close(resolve))
    return this.info()
  }

  clear() {
    this.entries = []
    this.seq = 0
    return this.info()
  }

  async handle(req, res) {
    const started = Date.now()
    const rawUrl = String(req.url ?? '')
    let targetUrl = ''
    if (/^https?:\/\//i.test(rawUrl)) targetUrl = rawUrl
    else if (this.upstream !== '') targetUrl = new URL(rawUrl, `${this.upstream}/`).toString()
    if (targetUrl === '') {
      res.writeHead(400, { 'content-type': 'text/plain' })
      res.end('artex recorder: 需要绝对 URI（代理模式）或 start 时给 upstream（反代模式）')
      return
    }
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      chunks.push(chunk)
      size += chunk.length
      if (size > 2 * 1024 * 1024) break
    }
    const requestBody = Buffer.concat(chunks).toString('utf8')
    const headers = {}
    for (const [key, value] of Object.entries(req.headers)) {
      if (key === 'proxy-connection' || key === 'host' || key === 'content-length') continue
      headers[key] = Array.isArray(value) ? value.join(', ') : value
    }
    let parsed
    try {
      parsed = new URL(targetUrl)
    } catch {
      res.writeHead(400, { 'content-type': 'text/plain' })
      res.end('artex recorder: bad url')
      return
    }
    headers.host = parsed.host
    const method = String(req.method ?? 'GET').toUpperCase()
    const result = await performOnce({
      url: targetUrl,
      method,
      headers,
      body: method === 'GET' || method === 'HEAD' ? null : requestBody,
      timeoutMs: 30000,
      rejectUnauthorized: true,
      maxBytes: 20 * 1024 * 1024,
    })
    if (result.status === 0) {
      this.record({
        method,
        url: targetUrl,
        requestHeaders: headers,
        requestBody: clipText(requestBody),
        status: 0,
        error: result.error,
        durationMs: Date.now() - started,
      })
      res.writeHead(502, { 'content-type': 'text/plain' })
      res.end(`recorder upstream error: ${result.error}`)
      return
    }
    const responseText = result.body.toString('utf8')
    const responseHeaders = {}
    for (const [key, value] of Object.entries(result.headers ?? {})) {
      if (key === 'content-encoding' || key === 'transfer-encoding' || key === 'content-length') continue
      responseHeaders[key] = value
    }
    this.record({
      method,
      url: targetUrl,
      requestHeaders: headers,
      requestBody: clipText(requestBody),
      status: result.status,
      responseHeaders,
      responseBody: clipText(responseText),
      contentType: String(headerValue(result.headers, 'content-type') ?? ''),
      durationMs: Date.now() - started,
    })
    res.writeHead(result.status, responseHeaders)
    res.end(result.body)
  }

  ingest(rows = []) {
    let count = 0
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue
      const { id: _id, ts: _ts, ...rest } = row
      this.record(rest)
      count += 1
    }
    return { ingested: count, total: this.entries.length }
  }

  har() {
    const entries = []
    for (const entry of this.entries) {
      if (entry.tunnel || entry.method === 'CONNECT') continue
      let parsed
      try {
        parsed = new URL(entry.url)
      } catch {
        continue
      }
      entries.push({
        startedDateTime: new Date(entry.ts).toISOString(),
        time: entry.durationMs ?? 0,
        request: {
          method: entry.method,
          url: entry.url,
          httpVersion: 'HTTP/1.1',
          headers: headerPairs(entry.requestHeaders),
          queryString: [...parsed.searchParams.entries()].map(([name, value]) => ({ name, value })),
          cookies: [],
          headersSize: -1,
          bodySize: Buffer.byteLength(entry.requestBody ?? ''),
          postData: entry.requestBody
            ? { mimeType: String(entry.requestHeaders?.['content-type'] ?? ''), text: entry.requestBody }
            : undefined,
        },
        response: {
          status: entry.status ?? 0,
          statusText: '',
          httpVersion: 'HTTP/1.1',
          headers: headerPairs(entry.responseHeaders),
          cookies: [],
          content: {
            size: Buffer.byteLength(entry.responseBody ?? ''),
            mimeType: entry.contentType ?? '',
            text: entry.responseBody ?? '',
          },
          redirectURL: String(entry.responseHeaders?.location ?? ''),
        },
        cache: {},
        timings: { send: 0, wait: entry.durationMs ?? 0, receive: 0 },
      })
    }
    return { log: { version: '1.2', creator: { name: 'artex-ops recorder', version: '1' }, entries } }
  }
}

export function createNetCore({ log = () => {} } = {}) {
  const oob = new OobServer(log)
  const recorder = new Recorder(log)
  return {
    request,
    oobEnsure: (config) => oob.ensure(config),
    oobInfo: () => oob.info(),
    oobHits: (options) => oob.queryHits(options),
    oobClose: () => oob.close(),
    recorderStart: (options) => recorder.start(options),
    recorderStop: () => recorder.stop(),
    recorderInfo: () => recorder.info(),
    recorderList: (limit) => ({ entries: recorder.list(limit) }),
    recorderClear: () => recorder.clear(),
    recorderIngest: ({ rows }) => recorder.ingest(rows),
    recorderHar: () => recorder.har(),
    async close() {
      await recorder.stop()
      await oob.close()
    },
  }
}
