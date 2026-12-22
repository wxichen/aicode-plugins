// 网络传输层：请求、OOB、录制、环境文件读取都经由当前执行环境的 transport。
//
// - 本地容器模式：createLocalTransport() 直接在本进程内跑 netcore；
// - SSH 远程模式：插件侧实现 RemoteTransport，经端口转发调用部署在服务器上的桥。
//
// 各工具模块通过 currentTransport() 取得当前引擎的 transport，用 AsyncLocalStorage
// 绑定在 engine.call 的执行上下文中，多个引擎实例并行时不会串线。
import { AsyncLocalStorage } from 'node:async_hooks'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createNetCore } from './netcore.js'

const als = new AsyncLocalStorage()

let fallbackTransport = null

export function withTransport(transport, fn) {
  return als.run(transport, fn)
}

export function currentTransport() {
  const active = als.getStore() ?? fallbackTransport
  if (!active) throw new Error('artex-ops: network transport is not configured')
  return active
}

export function setFallbackTransport(transport) {
  fallbackTransport = transport
}

export function createLocalTransport({ log = () => {} } = {}) {
  const core = createNetCore({ log })
  return {
    mode: 'local',
    request: (options) => core.request(options),
    oobEnsure: (config) => core.oobEnsure(config),
    oobInfo: () => core.oobInfo(),
    oobHits: (options) => core.oobHits(options),
    oobClose: () => core.oobClose(),
    recorderStart: (options) => core.recorderStart(options),
    recorderStop: () => core.recorderStop(),
    recorderInfo: () => core.recorderInfo(),
    recorderList: (limit) => core.recorderList(limit),
    recorderClear: () => core.recorderClear(),
    recorderIngest: (rows) => core.recorderIngest({ rows }),
    recorderHar: () => core.recorderHar(),
    readEnvFile: async (file, maxBytes = 8 * 1024 * 1024) => {
      const target = expandHome(file)
      const stat = fs.statSync(target)
      if (stat.size > maxBytes) throw new Error(`文件过大：${file} (${stat.size} bytes > ${maxBytes})`)
      return fs.readFileSync(target, 'utf8')
    },
    writeEnvFile: async (file, content) => {
      const target = expandHome(file)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, String(content ?? ''), 'utf8')
      return { ok: true, path: file }
    },
    async close() {
      await core.close()
    },
  }
}

function expandHome(file) {
  const raw = String(file ?? '').trim()
  if (raw === '~') return os.homedir()
  if (raw.startsWith('~/')) return path.join(os.homedir(), raw.slice(2))
  if (!path.isAbsolute(raw)) {
    const workspace = process.env.AICODE_WORKSPACE
    if (typeof workspace === 'string' && workspace.trim() !== '') return path.join(workspace.trim(), raw)
  }
  return raw
}

/** 通过当前 transport 发一个 HTTP 请求（响应体为字符串）。 */
export async function netRequest(options) {
  return currentTransport().request(options)
}

/** 读取当前执行环境（本地容器或远端服务器）里的文本文件。 */
export async function readEnvFile(file, maxBytes) {
  return currentTransport().readEnvFile(file, maxBytes)
}

/** 在当前执行环境里写文本文件；返回 {ok, path}。 */
export async function writeEnvFile(file, content) {
  return currentTransport().writeEnvFile(file, content)
}
