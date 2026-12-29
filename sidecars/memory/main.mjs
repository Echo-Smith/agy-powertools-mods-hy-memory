/**
 * Antigravity Sidecar entry for agy-powertools-mods-hy-memory.
 *
 * 1. Starts the unified local Hy-Memory daemon (loopback control API for Hooks & MCP).
 * 2. When ANTIGRAVITY_SIDECAR_WEB_PORT is set, serves the authenticated Auxiliary Pane
 *    Web UI using Antigravity's preload.js and semantic CSS variables.
 */
import { timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createDaemon } from '../../lib/daemon.mjs'
import { renderSidecarHtml } from './ui.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = join(__dirname, '..', '..')

function readVersion() {
  try {
    const pkg = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'plugin.json'), 'utf8'))
    if (typeof pkg?.version === 'string' && pkg.version) return pkg.version
  } catch {}
  return process.env.AGY_HY_MEMORY_VERSION || '0.1.0'
}

function findPreloadJs(env = process.env) {
  const candidates = [
    env.ANTIGRAVITY_APP_DATA_DIR && join(env.ANTIGRAVITY_APP_DATA_DIR, 'lib', 'node_modules', 'sidecar_sdk', 'preload.js'),
    join(homedir(), '.gemini', 'antigravity', 'lib', 'node_modules', 'sidecar_sdk', 'preload.js'),
  ].filter(Boolean)
  for (const path of candidates) {
    if (existsSync(path)) {
      try {
        return readFileSync(path, 'utf8')
      } catch {}
    }
  }
  return ''
}

async function startWebUiServer({ daemon, version, port, token, env = process.env }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null
  const preloadJs = findPreloadJs(env)
  const cleanToken = String(token || '').trim()

  const authorized = (req, url) => {
    if (url.pathname === '/preload.js' || url.pathname === '/') return true
    if (!cleanToken) return false
    const rawHeader = req.headers['x-sidecar-token']
    const provided = String((Array.isArray(rawHeader) ? rawHeader[0] : rawHeader) || url.searchParams.get('token') || '')
    const a = Buffer.from(provided, 'utf8')
    const b = Buffer.from(cleanToken, 'utf8')
    if (a.length !== b.length) return false
    return timingSafeEqual(a, b)
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', `http://127.0.0.1:${port}`)
    if (!authorized(req, url)) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: 'unauthorized' }))
      return
    }
    if (req.method === 'GET' && url.pathname === '/preload.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' })
      res.end(preloadJs)
      return
    }
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(renderSidecarHtml({ version, token: cleanToken }))
      return
    }
    if (url.pathname.startsWith('/api/')) {
      void daemon.handleApi(req, res, url.pathname).catch(() => {})
      return
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Not found')
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
  return server
}

async function main() {
  const version = readVersion()
  const daemon = await createDaemon({ version })
  const webPort = Number(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || 0)
  const webToken = process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN || ''
  const webServer = await startWebUiServer({ daemon, version, port: webPort, token: webToken })

  const shutdown = async () => {
    try {
      if (webServer) await new Promise((r) => webServer.close(() => r()))
    } catch {}
    await daemon.close()
    process.exit(0)
  }

  process.on('SIGINT', () => void shutdown())
  process.on('SIGTERM', () => void shutdown())
}

main().catch((err) => {
  console.error('[hy-memory sidecar]', err)
  process.exit(1)
})
