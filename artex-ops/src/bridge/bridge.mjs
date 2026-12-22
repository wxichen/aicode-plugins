// ARTEX ops 远端网络桥：部署到 SSH 远程服务器的单文件 Node 脚本。
//
// 只依赖 Node 内置模块（构建时由 esbuild 打成单文件并内嵌进插件产物）。
// 监听 127.0.0.1 的随机端口，通过 stdout 打印就绪行，插件侧再用
// host.ports.forward 映射到手机 127.0.0.1 并带上 token 调用 HTTP RPC。
//
// 启动：node bridge.mjs --port 0 --token <secret>
// 就绪：ARTEX_BRIDGE_READY {"port":1234,"pid":1,"version":"1.0.0"}
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createNetCore } from '../engine/netcore.js'

const BRIDGE_VERSION = '1.0.0'
const args = process.argv.slice(2)
function argValue(name, fallback = '') {
  const index = args.indexOf(name)
  return index >= 0 && index + 1 < args.length ? args[index + 1] : fallback
}
const LISTEN_PORT = Number(argValue('--port', '0')) || 0
const TOKEN = argValue('--token', '')

function log(text) {
  process.stderr.write(`[artex-bridge] ${text}\n`)
}

const core = createNetCore({ log })

function expandPath(value) {
  const raw = String(value ?? '').trim()
  if (raw === '~') return os.homedir()
  if (raw.startsWith('~/')) return path.join(os.homedir(), raw.slice(2))
  if (!path.isAbsolute(raw)) return path.join(process.cwd(), raw)
  return raw
}

function readFileText(params) {
  const target = expandPath(params.path)
  const maxBytes = Math.max(1024, Number(params.maxBytes) || 8 * 1024 * 1024)
  const stat = fs.statSync(target)
  if (stat.size > maxBytes) throw new Error(`文件过大：${target} (${stat.size} bytes > ${maxBytes})`)
  return { content: fs.readFileSync(target, 'utf8'), size: stat.size, path: target }
}

function writeFileText(params) {
  const target = expandPath(params.path)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, String(params.content ?? ''), 'utf8')
  return { ok: true, path: target }
}

async function dispatch(pathname, params) {
  switch (pathname) {
    case '/health':
      return { ok: true, version: BRIDGE_VERSION, pid: process.pid, uptimeMs: Math.round(process.uptime() * 1000) }
    case '/request': {
      const response = await core.request(params)
      const { body, ...rest } = response
      return { ...rest, bodyBase64: Buffer.from(String(body ?? ''), 'utf8').toString('base64') }
    }
    case '/oob/ensure':
      return core.oobEnsure(params.config ?? {})
    case '/oob/info':
      return core.oobInfo()
    case '/oob/hits':
      return core.oobHits({ sinceId: params.sinceId, limit: params.limit })
    case '/oob/close':
      await core.oobClose()
      return core.oobInfo()
    case '/recorder/start':
      return core.recorderStart({ port: params.port ?? 18090, upstream: params.upstream ?? '' })
    case '/recorder/stop':
      return core.recorderStop()
    case '/recorder/info':
      return core.recorderInfo()
    case '/recorder/list':
      return core.recorderList(params.limit ?? 20)
    case '/recorder/clear':
      return core.recorderClear()
    case '/recorder/ingest':
      return core.recorderIngest({ rows: params.rows ?? [] })
    case '/recorder/har':
      return core.recorderHar()
    case '/file/read':
      return readFileText(params)
    case '/file/write':
      return writeFileText(params)
    case '/shutdown':
      setTimeout(() => void shutdown(), 10)
      return { ok: true }
    default:
      throw Object.assign(new Error(`unknown path ${pathname}`), { status: 404 })
  }
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(payload))
}

function readJson(req, limit = 32 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      if (raw === '') return resolve({})
      try {
        resolve(JSON.parse(raw))
      } catch (error) {
        reject(new Error(`bad json: ${error?.message ?? error}`))
      }
    })
    req.on('error', (error) => reject(error))
  })
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'method not allowed' })
      return
    }
    if (TOKEN !== '' && String(req.headers['x-artex-token'] ?? '') !== TOKEN) {
      sendJson(res, 403, { ok: false, error: 'forbidden' })
      return
    }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const params = req.method === 'POST' ? await readJson(req) : Object.fromEntries(url.searchParams.entries())
    const result = await dispatch(url.pathname, params)
    sendJson(res, 200, { ok: true, result })
  } catch (error) {
    sendJson(res, Number(error?.status) || 500, { ok: false, error: String(error?.message ?? error) })
  }
})

let shuttingDown = false
async function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  try {
    await core.close()
  } catch {}
  try {
    server.close()
  } catch {}
  process.exit(0)
}

process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())
process.on('SIGHUP', () => void shutdown())

server.listen(LISTEN_PORT, '127.0.0.1', () => {
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  process.stdout.write(`ARTEX_BRIDGE_READY ${JSON.stringify({ port, pid: process.pid, version: BRIDGE_VERSION })}\n`)
  log(`listening on 127.0.0.1:${port}`)
})
