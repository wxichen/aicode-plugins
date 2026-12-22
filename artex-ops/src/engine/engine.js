// ARTEX ops engine: one state layer + one tool surface.
//
// The engine no longer owns network listeners directly: every outbound request,
// OOB listener and traffic recorder runs through the transport bound to the
// current execution environment (local container process or remote SSH bridge).
import { Store } from './store.js'
import { buildTools } from './tools.js'
import { OobClient } from './oob-client.js'
import { RecorderClient } from './recorder-client.js'
import { createLocalTransport, withTransport } from './transport.js'

export function createEngine(config = {}, transport = null) {
  const activeTransport = transport ?? createLocalTransport({ log: () => {} })
  const store = new Store(config)
  store.load()
  const oob = new OobClient({ store, transport: activeTransport, config })
  const recorder = new RecorderClient({ transport: activeTransport, root: store.paths.root })
  const tools = buildTools({ store, oob, config, recorder })
  const byName = new Map(tools.map((tool) => [tool.name, tool]))

  return {
    store,
    oob,
    recorder,
    transport: activeTransport,
    tools,
    config,
    withTransport(fn) {
      return withTransport(activeTransport, fn)
    },
    /** Tool catalog in MCP shape (name/description/inputSchema). */
    catalog() {
      return tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.parameters ?? { type: 'object', properties: {} },
      }))
    },
    names() {
      return tools.map((tool) => tool.name)
    },
    /**
     * Execute one tool by name. Returns a JSON-serializable value.
     * @param {string} name
     * @param {object} args
     * @param {{signal?: AbortSignal}} [exec]
     */
    async call(name, args = {}, exec = { signal: undefined }) {
      const tool = byName.get(name)
      if (!tool) throw new Error(`unknown tool ${JSON.stringify(name)}; known: ${[...byName.keys()].join(', ')}`)
      return withTransport(activeTransport, () => tool.execute(args ?? {}, exec))
    },
    async close() {
      await recorder.stop().catch(() => {})
      await oob.close().catch(() => {})
      await activeTransport.close().catch(() => {})
    },
    get dataDir() {
      return store.paths.root
    },
  }
}

export { createLocalTransport }
