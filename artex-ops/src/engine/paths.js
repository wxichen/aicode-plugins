// Path resolution for the AiCode port of artex-ops.
//
// Plugin state lives under the plugin's own data directory (AICODE_DATA_DIR in
// the plugin process): state.json, secrets/, evidence/ and per-mission dirs.
import os from 'node:os'
import path from 'node:path'

/** Default data dir when no explicit config is given. */
export function defaultDataDir() {
  const fromEnv = process.env.AICODE_DATA_DIR
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return path.resolve(fromEnv.trim())
  return path.join(os.homedir(), '.aicode', 'plugins', 'data', 'wxichen.artex-ops')
}

/** Absolute data dir for this engine, honoring an explicit config override. */
export function resolveDataDir(config = {}) {
  const raw = typeof config?.dataDir === 'string' ? config.dataDir.trim() : ''
  const dir = raw !== '' ? path.resolve(raw) : defaultDataDir()
  return {
    root: dir,
    state: path.join(dir, 'state.json'),
    secrets: path.join(dir, 'secrets'),
    oob: path.join(dir, 'oob'),
    oobLog: path.join(dir, 'oob', 'hits.ndjson'),
    evidence: path.join(dir, 'evidence'),
  }
}

/** First non-internal IPv4, used as the default OOB public host. */
export function defaultPublicHost() {
  const nets = os.networkInterfaces()
  for (const name of Object.keys(nets)) {
    for (const entry of nets[name] ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) return entry.address
    }
  }
  return '127.0.0.1'
}
