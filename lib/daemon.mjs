/**
 * Unified local daemon server for agy-powertools-mods-hy-memory.
 *
 * One shared Node daemon (hosted by the Antigravity sidecar) manages:
 * - Settings & StateStore (with atomic writes)
 * - Python Hy-Memory SDK sidecar process
 * - Recall engine (used by PreInvocation hook)
 * - Capture queue (fed by Stop hook)
 * - Memory operations (used by MCP server & Web UI)
 * - Read-only Powertools provider metadata listing
 *
 * Exposes a loopback HTTP API authenticated by a per-launch random token
 * written to ~/.gemini/antigravity/plugin_data/agy-powertools-mods-hy-memory/runtime.json (0600).
 */
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { createCaptureEngine } from './capture.mjs'
import { runMaintenance } from './maintenance.mjs'
import { describeModel, readPowertoolsProviders, resolveModelRoute } from './model.mjs'
import { createMemoryOps } from './ops.mjs'
import { dataDir, pluginDataDir, runtimePath, snapshotsDir, statePath } from './paths.mjs'
import {
  ActivityLog,
  appendRecall,
  readRecallJournal,
  readRecallStats,
  readRecallUsage,
  recentDays,
  scoreRecallUsage,
  writeRecallUsage,
} from './recall-journal.mjs'
import { createRecallEngine } from './recall.mjs'
import { DEFAULT_SETTINGS, loadSettings, mergeSettings, sanitizeSettingsForView, saveSettings } from './settings.mjs'
import { Sidecar } from './sidecar.mjs'

const RECALL_USAGE_WINDOW_MS = 10 * 60_000

function safeJsonParse(raw, fallback = {}) {
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : fallback
  } catch {
    return fallback
  }
}

export class StateStore {
  #path
  #data
  #timer = null

  constructor(path, data) {
    this.#path = path
    this.#data = data
  }

  static open(env = process.env) {
    const path = statePath(env)
    let stored = {}
    try {
      stored = safeJsonParse(readFileSync(path, 'utf8'), {})
    } catch {}
    const data = {
      version: 1,
      projects: {},
      capture: { sessions: {}, queue: [] },
      forgottenHashes: [],
      memoryUsage: { writes: 0, prompt: 0, completion: 0, total: 0 },
      memoryUsageByDay: {},
      lastProject: '',
      lastSession: '',
      ...stored,
    }
    return new StateStore(path, data)
  }

  get data() {
    return this.#data
  }

  save() {
    if (this.#timer) return
    this.#timer = setTimeout(() => {
      this.#timer = null
      this.flush()
    }, 200)
    this.#timer.unref?.()
  }

  flush() {
    if (this.#timer) {
      clearTimeout(this.#timer)
      this.#timer = null
    }
    try {
      mkdirSync(dirname(this.#path), { recursive: true, mode: 0o700 })
      const temp = `${this.#path}.${process.pid}.${randomUUID()}.tmp`
      writeFileSync(temp, `${JSON.stringify(this.#data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
      renameSync(temp, this.#path)
    } catch {}
  }
}

const MAX_SNAPSHOTS = 20
const MAX_SNAPSHOT_RESTORE_BYTES = 16 * 1024 * 1024
const MAX_DAEMON_CLIENT_RESPONSE_BYTES = 8 * 1024 * 1024

function dirSizeBytes(dir) {
  if (!existsSync(dir)) return 0
  let total = 0
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) total += dirSizeBytes(full)
      else if (entry.isFile()) total += statSync(full).size
    }
  } catch {}
  return total
}

class HttpError extends Error {
  constructor(status, message, code = 'bad_request') {
    super(message)
    this.status = status
    this.code = code
  }
}

function readBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let totalBytes = 0
    let done = false
    const finish = (err, value) => {
      if (done) return
      done = true
      if (err) reject(err)
      else resolve(value)
    }
    req.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
      totalBytes += buf.byteLength
      if (totalBytes > maxBytes) {
        req.destroy()
        return finish(new HttpError(413, 'request body too large', 'payload_too_large'))
      }
      chunks.push(buf)
    })
    req.on('aborted', () => finish(new HttpError(400, 'request aborted', 'request_aborted')))
    req.on('end', () => {
      const raw = Buffer.concat(chunks, totalBytes).toString('utf8')
      if (!raw.trim()) return finish(null, {})
      try {
        finish(null, JSON.parse(raw))
      } catch {
        finish(new HttpError(400, 'invalid JSON body', 'invalid_json'))
      }
    })
    req.on('error', (err) => finish(err))
  })
}

function sendJson(res, status, data) {
  if (res.writableEnded || res.destroyed) return
  try {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(data))
  } catch {}
}

export async function createDaemon({ env = process.env, version = '0.1.0', port = 0, listen = true } = {}) {
  let settings = await loadSettings(env)
  const state = StateStore.open(env)
  const activity = new ActivityLog()
  const token = randomBytes(24).toString('hex')

  const sidecar = new Sidecar({
    settings: () => settings,
    emit: (ev) => {
      if (ev.state === 'ready') activity.record({ kind: 'sidecar', summary: `engine ready on port ${ev.port}`, ok: true })
      else if (ev.state === 'failed') activity.record({ kind: 'error', summary: 'engine failed', detail: ev.error, ok: false })
    },
    env,
  })

  const getClient = () => {
    const st = sidecar.status()
    return st.state === 'ready' && st.port ? sidecar.client : null
  }

  const ensureClient = async () => {
    if (settings.enabled === false) return null
    // Automatic reads/writes NEVER trigger PyPI downloads; only explicit /api/sidecar/start does.
    return sidecar.ensureStarted({ allowInstall: false })
  }

  const ops = createMemoryOps({
    settings: () => settings,
    state,
    activity,
    getClient,
    ensureClient,
    sidecarStatus: () => sidecar.status(),
    projectKeys: () => Object.keys(state.data.projects ?? {}),
    env,
  })

  const recallEngine = createRecallEngine({
    settings: () => settings,
    getClient,
    activity,
    onInjected: (record) => appendRecall(record, env),
  })

  const captureEngine = createCaptureEngine({
    settings: () => settings,
    state,
    activity,
    getClient,
    onAssistantText: (replyText) => {
      const [latest] = readRecallJournal(1, env).reverse()
      if (!latest) return
      const at = Number(latest.at ?? 0)
      if (!at || Date.now() - at > RECALL_USAGE_WINDOW_MS) return
      if (readRecallUsage(env)?.at === at) return
      const items = (latest.items ?? []).map((item) => ({
        id: item.id,
        signal: scoreRecallUsage(item.preview ?? '', replyText).signal,
      }))
      writeRecallUsage(at, {
        signal: items.some((i) => i.signal === 'likely_used') ? 'likely_used' : 'no_overlap',
        items,
      }, env)
    },
    env,
  })

  let settingsWriteQueue = Promise.resolve()

  function applySettingsPatch(patch) {
    const task = () => applySettingsPatchNow(patch)
    const chained = settingsWriteQueue.then(task, task)
    settingsWriteQueue = chained.catch(() => {})
    return chained
  }

  async function applySettingsPatchNow(patch) {
    const prev = settings
    const nextPatch = structuredClone(patch ?? {})
    if (nextPatch.llm && !nextPatch.llm.apiKey && nextPatch.llm.clearApiKey !== true) {
      delete nextPatch.llm.apiKey
    }
    if (nextPatch.llm?.clearApiKey === true) {
      nextPatch.llm.apiKey = ''
      delete nextPatch.llm.clearApiKey
    }
    if (nextPatch.embedding && !nextPatch.embedding.apiKey && nextPatch.embedding.clearApiKey !== true) {
      delete nextPatch.embedding.apiKey
    }
    if (nextPatch.embedding?.clearApiKey === true) {
      nextPatch.embedding.apiKey = ''
      delete nextPatch.embedding.clearApiKey
    }
    settings = mergeSettings(prev, nextPatch)
    await saveSettings(settings, env)
    activity.record({ kind: 'sidecar', summary: 'settings updated', ok: true })
    if (settings.enabled === false && sidecar.status().state !== 'idle') {
      await sidecar.stopAndWait()
      return sanitizeSettingsForView(settings)
    }
    const restartKeys = ['mode', 'language', 'llm', 'embedding', 'narrative']
    const needsRestart = restartKeys.some((k) => JSON.stringify(prev[k]) !== JSON.stringify(settings[k]))
    if (needsRestart && sidecar.status().state !== 'idle') {
      await sidecar.stopAndWait()
      if (settings.enabled !== false && settings.sidecar?.autoStart !== false) {
        void sidecar.ensureStarted().catch(() => {})
      }
    }
    return sanitizeSettingsForView(settings)
  }

  function isAuthorized(req) {
    const header = String(req.headers.authorization || req.headers['x-hy-memory-token'] || '')
    const provided = header.startsWith('Bearer ') ? header.slice(7).trim() : header.trim()
    const a = Buffer.from(provided, 'utf8')
    const b = Buffer.from(token, 'utf8')
    if (a.length !== b.length) return false
    return timingSafeEqual(a, b)
  }

  async function handleApi(req, res, pathname) {
    try {
      if (req.method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, { ok: true, version, pid: process.pid, sidecar: sidecar.status() })
      }
      if (req.method === 'GET' && pathname === '/api/status') {
        const route = resolveModelRoute(settings, env)
        const providers = await readPowertoolsProviders(env)
        const recallStats = readRecallStats(env) ?? { turns: 0, items: 0, tokens: 0, lexical: 0, byDay: {} }
        const storageBytes = dirSizeBytes(dataDir(env))
        return sendJson(res, 200, {
          ok: true,
          version,
          enabled: settings.enabled !== false,
          sidecar: sidecar.status(),
          model: describeModel(route, settings),
          capture: captureEngine.status(),
          projects: state.data.projects ?? {},
          lastProject: state.data.lastProject ?? '',
          lastSession: state.data.lastSession ?? '',
          storagePath: pluginDataDir(env),
          storageBytes,
          providers,
          usage: {
            recall: {
              ...recallStats,
              days: recentDays(recallStats.byDay, 7),
            },
            write: {
              ...(state.data.memoryUsage ?? { writes: 0, prompt: 0, completion: 0, total: 0 }),
              days: recentDays(state.data.memoryUsageByDay, 7),
            },
          },
          settings: sanitizeSettingsForView(settings),
        })
      }
      if (req.method === 'GET' && pathname === '/api/settings') {
        return sendJson(res, 200, { settings: sanitizeSettingsForView(settings) })
      }
      if (req.method === 'POST' && pathname === '/api/settings') {
        const body = await readBody(req)
        const updated = await applySettingsPatch(body)
        return sendJson(res, 200, { ok: true, settings: updated })
      }
      if (req.method === 'POST' && pathname === '/api/sidecar/start') {
        await sidecar.ensureStarted({ allowInstall: true })
        return sendJson(res, 200, { ok: true, sidecar: sidecar.status() })
      }
      if (req.method === 'POST' && pathname === '/api/sidecar/stop') {
        await sidecar.stopAndWait()
        return sendJson(res, 200, { ok: true, sidecar: sidecar.status() })
      }
      if (req.method === 'GET' && pathname === '/api/activity') {
        const url = new URL(req.url || '/', 'http://127.0.0.1')
        const since = Number(url.searchParams.get('since') || 0)
        return sendJson(res, 200, activity.list({ since, limit: 100 }))
      }
      if (req.method === 'GET' && pathname === '/api/recalls') {
        const url = new URL(req.url || '/', 'http://127.0.0.1')
        const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') || 20)))
        return sendJson(res, 200, {
          recalls: readRecallJournal(limit, env).reverse(),
          usage: readRecallUsage(env),
        })
      }
      if (req.method === 'POST' && pathname === '/api/recall') {
        const body = await readBody(req)
        const result = await recallEngine.recall(body)
        return sendJson(res, 200, result)
      }
      if (req.method === 'POST' && pathname === '/api/capture') {
        const body = await readBody(req)
        const result = captureEngine.ingest(body)
        return sendJson(res, 200, result)
      }
      if (req.method === 'POST' && pathname === '/api/memory/search') {
        const body = await readBody(req)
        return sendJson(res, 200, { groups: await ops.search(body) })
      }
      if (req.method === 'POST' && pathname === '/api/memory/list') {
        const body = await readBody(req)
        return sendJson(res, 200, await ops.list(body))
      }
      if (req.method === 'POST' && pathname === '/api/memory/get') {
        const body = await readBody(req)
        return sendJson(res, 200, await ops.get(body))
      }
      if (req.method === 'POST' && pathname === '/api/memory/add') {
        const body = await readBody(req)
        return sendJson(res, 200, await ops.add(body))
      }
      if (req.method === 'POST' && pathname === '/api/memory/update') {
        const body = await readBody(req)
        return sendJson(res, 200, await ops.update(body))
      }
      if (req.method === 'POST' && pathname === '/api/memory/delete') {
        const body = await readBody(req)
        return sendJson(res, 200, await ops.remove(body))
      }
      if (req.method === 'POST' && pathname === '/api/memory/forget') {
        const body = await readBody(req)
        return sendJson(res, 200, await ops.forget(body))
      }
      if (req.method === 'POST' && pathname === '/api/memory/counts') {
        const body = await readBody(req)
        return sendJson(res, 200, { counts: await ops.counts(body) })
      }
      if (req.method === 'POST' && pathname === '/api/memory/history') {
        const body = await readBody(req)
        return sendJson(res, 200, await ops.history(body))
      }
      if (req.method === 'POST' && pathname === '/api/memory/profile') {
        const body = await readBody(req)
        return sendJson(res, 200, { profile: await ops.profile(body) })
      }
      if (req.method === 'POST' && pathname === '/api/memory/finalize') {
        const body = await readBody(req)
        return sendJson(res, 200, await ops.finalizeSession(body))
      }
      if (req.method === 'POST' && pathname === '/api/memory/promote') {
        const body = await readBody(req)
        const result = await captureEngine.promoteSession({
          sessionId: body.sessionId || state.data.lastSession || '',
          projectKey: body.projectKey || state.data.lastProject || '',
          force: body.force === true,
        })
        return sendJson(res, 200, { ok: true, ...result })
      }
      if (req.method === 'POST' && pathname === '/api/memory/duplicates') {
        const body = await readBody(req)
        return sendJson(res, 200, await ops.duplicates(body))
      }
      if (req.method === 'POST' && pathname === '/api/memory/merge') {
        const body = await readBody(req)
        return sendJson(res, 200, await ops.merge(body))
      }
      if (req.method === 'POST' && pathname === '/api/memory/maintenance') {
        const report = await runMaintenance({ ops, state, activity, force: true })
        return sendJson(res, 200, { report })
      }
      if (req.method === 'POST' && pathname === '/api/memory/purge') {
        const body = await readBody(req)
        return sendJson(res, 200, await ops.purge(body))
      }
      if (req.method === 'POST' && pathname === '/api/snapshots/export') {
        const exported = await ops.exportMemories({})
        const dir = snapshotsDir(env)
        mkdirSync(dir, { recursive: true, mode: 0o700 })
        const name = `snapshot-${new Date().toISOString().replace(/[:.]/g, '-')}.json`
        const file = join(dir, name)
        writeFileSync(file, `${JSON.stringify(exported)}\n`, { encoding: 'utf8', mode: 0o600 })
        // Retain only the newest MAX_SNAPSHOTS files
        try {
          const existing = readdirSync(dir)
            .filter((f) => f.endsWith('.json'))
            .map((f) => ({ f, mtimeMs: statSync(join(dir, f)).mtimeMs }))
            .sort((a, b) => b.mtimeMs - a.mtimeMs)
          for (const stale of existing.slice(MAX_SNAPSHOTS)) {
            rmSync(join(dir, stale.f), { force: true })
          }
        } catch {}
        return sendJson(res, 200, { ok: true, name, file, count: Array.isArray(exported?.nodes) ? exported.nodes.length : 0 })
      }
      if (req.method === 'GET' && pathname === '/api/snapshots') {
        const dir = snapshotsDir(env)
        const files = existsSync(dir)
          ? readdirSync(dir)
              .filter((f) => f.endsWith('.json'))
              .map((name) => {
                const st = statSync(join(dir, name))
                return { name, size: st.size, mtimeMs: st.mtimeMs }
              })
              .sort((a, b) => b.mtimeMs - a.mtimeMs)
              .slice(0, MAX_SNAPSHOTS)
          : []
        return sendJson(res, 200, { snapshots: files })
      }
      if (req.method === 'POST' && pathname === '/api/snapshots/restore') {
        const body = await readBody(req)
        const name = String(body.name || '').replace(/[/\\]/g, '')
        if (!name.endsWith('.json')) return sendJson(res, 400, { error: 'invalid snapshot name' })
        const file = join(snapshotsDir(env), name)
        if (!existsSync(file)) return sendJson(res, 404, { error: 'snapshot not found' })
        if (statSync(file).size > MAX_SNAPSHOT_RESTORE_BYTES) {
          return sendJson(res, 413, { error: 'snapshot file exceeds 16 MiB limit' })
        }
        const parsed = safeJsonParse(readFileSync(file, 'utf8'), {})
        const nodes = Array.isArray(parsed.nodes) ? parsed.nodes : []
        const result = await ops.importMemories({ nodes, requireEmpty: body.requireEmpty !== false })
        return sendJson(res, 200, { ok: true, result })
      }
      if (req.method === 'POST' && pathname === '/api/danger/erase') {
        const body = await readBody(req)
        if (body.confirm !== 'ERASE') return sendJson(res, 400, { error: 'confirm ERASE is required' })
        await sidecar.stopAndWait()
        rmSync(dataDir(env), { recursive: true, force: true })
        state.data.forgottenHashes = []
        state.data.projects = {}
        state.data.memoryUsage = { writes: 0, prompt: 0, completion: 0, total: 0 }
        state.data.memoryUsageByDay = {}
        state.flush()
        return sendJson(res, 200, { ok: true, erased: true })
      }
      return sendJson(res, 404, { error: 'not_found', path: pathname })
    } catch (error) {
      const status = error instanceof HttpError
        ? error.status
        : error?.code === 'sidecar_unavailable'
          ? 503
          : error?.code
            ? 400
            : 500
      return sendJson(res, status, { error: String(error?.message ?? error), code: error?.code || 'internal_error' })
    }
  }

  const requestHandler = (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    if (!isAuthorized(req)) {
      return sendJson(res, 401, { error: 'unauthorized' })
    }
    void handleApi(req, res, url.pathname).catch(() => {})
  }

  const server = createServer(requestHandler)
  let boundPort = 0
  const rtPath = runtimePath(env)

  if (listen) {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', resolve)
    })
    boundPort = server.address().port
    mkdirSync(dirname(rtPath), { recursive: true, mode: 0o700 })
    writeFileSync(
      rtPath,
      `${JSON.stringify({ pid: process.pid, port: boundPort, token, version, startedAt: Date.now() }, null, 2)}\n`,
      { encoding: 'utf8', mode: 0o600 },
    )
    try { chmodSync(rtPath, 0o600) } catch {}
  }

  // Prewarm Python sidecar only if venv is already ready and autoStart is enabled
  if (settings.enabled !== false && settings.sidecar?.autoStart !== false && sidecar.status().venvReady) {
    void sidecar.ensureStarted().then(() => {
      void captureEngine.drain()
      if (settings.maintenance?.enabled !== false) {
        void runMaintenance({ ops, state, activity, intervalHours: settings.maintenance?.intervalHours ?? 24 })
      }
    }).catch(() => {})
  }

  // Periodic maintenance scheduler (checks hourly, runs when intervalHours elapsed)
  const maintenanceTimer = listen
    ? setInterval(() => {
        if (settings.enabled === false || settings.maintenance?.enabled === false) return
        if (sidecar.status().state !== 'ready') return
        void runMaintenance({ ops, state, activity, intervalHours: settings.maintenance?.intervalHours ?? 24 }).catch(() => {})
      }, 3_600_000)
    : null
  maintenanceTimer?.unref?.()

  async function close() {
    if (maintenanceTimer) clearInterval(maintenanceTimer)
    captureEngine.dispose()
    await sidecar.stopAndWait()
    state.flush()
    if (listen) {
      try {
        const current = safeJsonParse(readFileSync(rtPath, 'utf8'), {})
        if (current.pid === process.pid) rmSync(rtPath, { force: true })
      } catch {}
      await new Promise((resolve) => server.close(() => resolve()))
    }
  }

  return {
    port: boundPort,
    token,
    server,
    sidecar,
    ops,
    recallEngine,
    captureEngine,
    activity,
    state,
    handleApi,
    requestHandler,
    close,
  }
}

/**
 * Lightweight client for Hooks and MCP server to talk to the running daemon.
 */
export function readRuntimeInfo(env = process.env) {
  try {
    const parsed = JSON.parse(readFileSync(runtimePath(env), 'utf8'))
    if (parsed && Number.isInteger(parsed.port) && parsed.port > 0 && typeof parsed.token === 'string') {
      return parsed
    }
  } catch {}
  return null
}

export async function callDaemon(method, path, body, { env = process.env, timeoutMs = 4000 } = {}) {
  const info = readRuntimeInfo(env)
  if (!info) return { ok: false, error: 'daemon_not_running', status: 0 }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('daemon timeout')), timeoutMs)
  timer.unref?.()
  try {
    const res = await fetch(`http://127.0.0.1:${info.port}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${info.token}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    })
    const contentLength = Number(res.headers?.get?.('content-length') || 0)
    if (contentLength > MAX_DAEMON_CLIENT_RESPONSE_BYTES) {
      return { ok: false, status: 413, error: 'daemon response too large' }
    }
    const text = await res.text()
    if (Buffer.byteLength(text, 'utf8') > MAX_DAEMON_CLIENT_RESPONSE_BYTES) {
      return { ok: false, status: 413, error: 'daemon response too large' }
    }
    const payload = safeJsonParse(text, { raw: text })
    return { ok: res.ok, status: res.status, data: payload }
  } catch (error) {
    return { ok: false, status: 0, error: String(error?.message ?? error) }
  } finally {
    clearTimeout(timer)
  }
}
