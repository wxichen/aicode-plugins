// Shared request helper for the differential (pt_authz) and bypass (pt_bypass) engines.
// Mirrors the probe engine's request shape so the three tools behave identically
// with respect to redirects, timeouts and response capture. Requests go through
// the active transport (local container or remote bridge in SSH mode).
import { netRequest } from './transport.js'

function headersToObject(headers) {
  if (Array.isArray(headers)) return Object.fromEntries(headers)
  const out = {}
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (value === undefined || value === null) continue
    out[String(key).toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value)
  }
  return out
}

export async function sendHttp({ method = 'GET', url = '', headers = {}, body = undefined, timeoutMs = 9000 } = {}) {
  const started = performance.now()
  const outHeaders = { 'user-agent': 'artex-ops-probe/1.0', ...headers }
  let payload = body
  if (payload !== undefined && payload !== null && typeof payload === 'object') {
    const hasType = Object.keys(outHeaders).some((key) => key.toLowerCase() === 'content-type')
    if (!hasType) outHeaders['content-type'] = 'application/json'
    payload = JSON.stringify(payload)
  }
  const methodUpper = String(method).toUpperCase()
  if (methodUpper === 'GET' || methodUpper === 'HEAD') payload = undefined
  try {
    const response = await netRequest({
      method: methodUpper,
      url,
      headers: outHeaders,
      body: payload === undefined ? null : payload,
      timeoutMs,
      followRedirect: false,
    })
    const text = String(response.body ?? '')
    return {
      status: Number(response.status) || 0,
      ms: Math.round(performance.now() - started),
      headers: headersToObject(response.headers),
      body: text.length > 60000 ? `${text.slice(0, 60000)}…` : text,
      bytes: text.length,
      error: response.error || '',
    }
  } catch (error) {
    return {
      status: 0,
      ms: Math.round(performance.now() - started),
      headers: {},
      body: '',
      bytes: 0,
      error: String(error?.message ?? error),
    }
  }
}

/** 文本相似度（0..1）：数字归一 + 词集合 Jaccard。用来判断"两个身份拿到的是不是同一份数据"。 */
export function textSimilarity(a, b) {
  const norm = (text) => String(text ?? '').replace(/\d+/g, '#').replace(/\s+/g, ' ').trim()
  const x = norm(a)
  const y = norm(b)
  if (x === y) return 1
  if (x === '' || y === '') return 0
  const xs = new Set(x.split(' '))
  const ys = new Set(y.split(' '))
  let inter = 0
  for (const token of xs) if (ys.has(token)) inter += 1
  return inter / (xs.size + ys.size - inter)
}

export function snippet(text, max = 400) {
  return String(text ?? '').replace(/\s+/g, ' ').slice(0, max)
}
