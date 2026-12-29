/**
 * Asynchronous conversation capture queue, credential scrubber, retry/backoff,
 * lite fallback, write token accounting, and one-way 3-tier automatic promotion
 * (session -> project -> personal + L3 session episode narrative).
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { captureQueuePath } from './paths.mjs'
import { truncateChars } from './recall.mjs'
import {
  PERSONAL_AGENT,
  PROJECT_SESSION,
  contentHash,
  inferTier,
  pickScene,
  projectAgentId,
  projectKey,
  projectTitleForPath,
  resolveUser,
  workspaceIdFor,
  writeScope,
} from './tiers.mjs'
import { addToDay } from './recall-journal.mjs'

export const MAX_QUEUE_JOBS = 60
export const MAX_QUEUE_BYTES = 2 * 1024 * 1024
export const MAX_JOB_MESSAGES = 40
export const MAX_TRACKED_PROJECTS = 100
export const BACKOFF_BASE_MS = 1000
export const BACKOFF_CAP_MS = 600_000

const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{16,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bBearer\s+[A-Za-z0-9._-]{20,}/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bpassword\s*[:=]\s*\S{6,}/i,
]

const TRIVIAL_USER_TEXT = /^(?:ok|okay|yes|no|yep|nope|thanks?|thx|continue|go|继续|好的?|好|可以|嗯+|收到|行|谢谢|多谢|辛苦了)[\s。.!！?？]*$/iu

export function looksSensitive(text) {
  const value = String(text ?? '')
  return SECRET_PATTERNS.some((pattern) => pattern.test(value))
}

export function isTrivialUserText(text) {
  const value = String(text ?? '').trim()
  if (!value) return true
  return TRIVIAL_USER_TEXT.test(value)
}

export function nextBackoff(attempt, base = BACKOFF_BASE_MS, cap = BACKOFF_CAP_MS) {
  const exponent = Math.max(0, Math.min(10, (Number(attempt) || 1) - 1))
  return Math.min(cap, base * 2 ** exponent)
}

export function promotionLines(text) {
  const value = typeof text === 'string' ? text : ''
  return value
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim())
    .filter((line) => line.length >= 8 && !/^none\.?$/i.test(line) && !/^```/.test(line))
    .map((line) => truncateChars(line, 400))
    .slice(0, 6)
}

export function sessionToProjectPrompt(items) {
  const material = items.map((item, i) => `${i + 1}. ${item}`).join('\n')
  return [
    'You maintain a project-level memory for a coding assistant.',
    'Below are memories recorded during one work session in this project.',
    'Extract only durable, project-scoped knowledge that will help in future sessions:',
    'architecture decisions, conventions, build/test commands, non-obvious constraints, unresolved risks.',
    'Exclude personal preferences, secrets, one-off debugging details, and anything obvious from the code.',
    'Return at most 5 lines, one self-contained statement per line, no numbering, no preamble.',
    'Return exactly NONE when nothing is durable.',
    '',
    'SESSION MEMORIES:',
    material,
  ].join('\n')
}

export function projectToPersonalPrompt(items) {
  const material = items.map((item, i) => `${i + 1}. ${item}`).join('\n')
  return [
    'You maintain a long-term user profile for a coding assistant.',
    'Below are project-level memories recorded across this user’s projects.',
    'Extract only stable facts about the user: preferred languages, tools, style, workflow, standing constraints.',
    'Exclude project-specific details, secrets, and transient task state.',
    'Return at most 5 lines, one self-contained statement per line, no numbering, no preamble.',
    'Return exactly NONE when nothing is stable.',
    '',
    'PROJECT MEMORIES:',
    material,
  ].join('\n')
}

export function buildCaptureBatch(items, { settings = {}, forgottenHashes = [] } = {}) {
  const includeTools = settings.capture?.includeToolCalls !== false
  const resultChars = Number.isFinite(settings.capture?.toolResultChars) ? settings.capture.toolResultChars : 1200
  const forgotten = new Set(Array.isArray(forgottenHashes) ? forgottenHashes : [])
  const messages = []
  const tools = []
  for (const item of Array.isArray(items) ? items : []) {
    if (messages.length >= MAX_JOB_MESSAGES) break
    if (!item || typeof item !== 'object') continue
    const content = typeof item.content === 'string' ? item.content.trim() : ''
    if (!content) continue
    if (looksSensitive(content)) continue
    if (forgotten.has(contentHash(content))) continue
    if (item.role === 'user') {
      if (isTrivialUserText(content)) continue
      messages.push({ role: 'user', content: truncateChars(content, 2400) })
    } else if (item.role === 'assistant') {
      messages.push({ role: 'assistant', content: truncateChars(content, 2400) })
    } else if (item.role === 'tool') {
      if (item.name) tools.push({ name: item.name, args: item.args })
      if (!includeTools) continue
      const msg = { role: 'tool', content: truncateChars(content, resultChars) }
      if (item.name) msg.tool_name = item.name
      messages.push(msg)
    }
  }
  let scene = includeTools ? pickScene(tools) : 'chat'
  if (scene !== 'chat' && !messages.some((m) => m.role === 'tool')) scene = 'chat'
  if (!messages.some((m) => m.role === 'user' || m.role === 'assistant')) {
    return { messages: [], scene: 'chat' }
  }
  return { messages, scene }
}

function readQueue(path) {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    if (Array.isArray(parsed)) return parsed.filter((job) => job && typeof job === 'object' && job.payload)
  } catch {}
  return []
}

function writeQueue(jobs, path) {
  try {
    mkdirSync(dirname(path), { recursive: true })
    const temp = `${path}.${process.pid}.${randomUUID()}.tmp`
    writeFileSync(temp, `${JSON.stringify(jobs)}\n`, { encoding: 'utf8', mode: 0o600 })
    renameSync(temp, path)
  } catch {}
}

function pruneProjectsLru(projects, max = MAX_TRACKED_PROJECTS) {
  const entries = Object.entries(projects)
  if (entries.length <= max) return
  entries.sort((a, b) => (Number(a[1]?.lastSeenAt) || 0) - (Number(b[1]?.lastSeenAt) || 0))
  for (const [staleKey] of entries.slice(0, entries.length - max)) {
    delete projects[staleKey]
  }
}

export function createCaptureEngine({ settings, state, activity, getClient, onAssistantText = () => {}, log = () => {}, env = process.env }) {
  const queuePath = captureQueuePath(env)
  let queue = readQueue(queuePath)
  let draining = false
  let retryTimer = null
  let missingClientStreak = 0
  let disposed = false
  const sessionTurns = new Map()
  const promoting = new Set()

  function enforceQueueBounds() {
    let evicted = 0
    while (queue.length > MAX_QUEUE_JOBS) {
      queue.shift()
      evicted += 1
    }
    let bytes = Buffer.byteLength(JSON.stringify(queue), 'utf8')
    while (bytes > MAX_QUEUE_BYTES && queue.length > 1) {
      queue.shift()
      evicted += 1
      bytes = Buffer.byteLength(JSON.stringify(queue), 'utf8')
    }
    if (evicted > 0) {
      activity?.record({ kind: 'error', summary: `evicted ${evicted} oldest capture job(s) (queue cap)`, ok: false })
    }
  }

  function persistQueue() {
    enforceQueueBounds()
    writeQueue(queue, queuePath)
    // Never duplicate full queue payloads into state.json; keep only lightweight count.
    if (state?.data) {
      if (!state.data.capture || typeof state.data.capture !== 'object') state.data.capture = { sessions: {} }
      state.data.capture.queuedCount = queue.length
      delete state.data.capture.queue
    }
  }

  function scheduleRetry(delayMs) {
    if (disposed || retryTimer) return
    retryTimer = setTimeout(() => {
      retryTimer = null
      void drain().catch(() => {})
    }, Math.max(500, delayMs))
    retryTimer.unref?.()
  }

  function ingest({ sessionId = '', cwd = '', messages = [], turnEnded = false }) {
    if (disposed) return { queued: false, reason: 'disposed' }
    const config = settings()
    if (config?.enabled === false || config?.capture?.enabled === false) {
      return { queued: false, reason: 'disabled' }
    }
    const key = projectKey(cwd)
    if (!key) return { queued: false, reason: 'no_project' }
    const disabledProjects = Array.isArray(config.permissions?.disabledCaptureProjects)
      ? config.permissions.disabledCaptureProjects
      : []
    if (disabledProjects.includes(key)) {
      activity?.record({ kind: 'capture', tier: 'session', summary: 'capture skipped for excluded project', detail: key, ok: true })
      return { queued: false, reason: 'project_excluded' }
    }

    const lastAssistant = [...(Array.isArray(messages) ? messages : [])]
      .reverse()
      .find((m) => m?.role === 'assistant' && typeof m.content === 'string' && m.content.trim())
    if (lastAssistant) {
      try {
        onAssistantText(lastAssistant.content)
      } catch {}
    }

    const batch = buildCaptureBatch(messages, {
      settings: config,
      forgottenHashes: state?.data?.forgottenHashes ?? [],
    })
    if (batch.messages.length === 0) {
      return { queued: false, reason: 'empty_batch' }
    }

    if (state?.data) {
      if (!state.data.projects) state.data.projects = {}
      state.data.projects[key] = {
        path: cwd,
        title: projectTitleForPath(cwd),
        lastSeenAt: Date.now(),
      }
      pruneProjectsLru(state.data.projects)
      state.data.lastProject = key
      if (sessionId) state.data.lastSession = sessionId
      state.save()
    }

    const productivity = config.capture?.productivity === true
    const effectiveSessionId = sessionId || 'default'
    const job = {
      id: randomUUID(),
      sessionId: effectiveSessionId,
      projectKey: key,
      scene: batch.scene,
      attempts: 0,
      createdAt: Date.now(),
      payload: {
        data: productivity ? batch.messages : batch.messages.filter((m) => m.role !== 'tool'),
        scene: productivity ? batch.scene : 'chat',
        ...(productivity && batch.scene !== 'chat' ? { workspace_id: workspaceIdFor(cwd) } : {}),
        ...writeScope('session', { settings: config, projectKey: key, sessionId: effectiveSessionId }),
      },
    }
    queue.push(job)
    persistQueue()
    activity?.record({
      kind: 'capture',
      tier: 'session',
      summary: `queued ${job.payload.data.length} messages (${batch.scene})`,
      detail: projectTitleForPath(cwd),
      ok: true,
    })

    if (turnEnded) {
      const prevTurns = sessionTurns.get(effectiveSessionId) ?? 0
      const nextTurns = prevTurns + 1
      sessionTurns.set(effectiveSessionId, nextTurns)
      if (sessionTurns.size > 200) sessionTurns.delete(sessionTurns.keys().next().value)
      const everyTurns = Math.max(1, Number(config.promotion?.everyTurns) || 8)
      if (config.promotion?.enabled !== false && nextTurns % everyTurns === 0) {
        void promoteSession({ sessionId: effectiveSessionId, projectKey: key }).catch(() => {})
      }
    }

    void drain().catch(() => {})
    return { queued: true, jobId: job.id, count: job.payload.data.length }
  }

  function recordWriteUsage(result) {
    const usage = result?.usage
    if (!usage || typeof usage !== 'object' || !state?.data) return
    const prev = state.data.memoryUsage ?? { writes: 0, prompt: 0, completion: 0, total: 0 }
    state.data.memoryUsage = {
      writes: (prev.writes ?? 0) + 1,
      prompt: (prev.prompt ?? 0) + Number(usage.prompt || 0),
      completion: (prev.completion ?? 0) + Number(usage.completion || 0),
      total: (prev.total ?? 0) + Number(usage.total || 0),
      lastAt: Date.now(),
    }
    state.data.memoryUsageByDay = addToDay(state.data.memoryUsageByDay, {
      writes: 1,
      prompt: Number(usage.prompt || 0),
      completion: Number(usage.completion || 0),
      total: Number(usage.total || 0),
    })
    state.save()
  }

  async function fallbackToLite(client, job) {
    if (!client || typeof client.bridgeAddLite !== 'function') return false
    try {
      await client.bridgeAddLite(job.payload, { timeoutMs: 30_000 })
      return true
    } catch {
      return false
    }
  }

  async function sendJob(job) {
    const client = getClient()
    if (!client) return 'no_client'
    // Re-check forgotten hashes right before writing (guards against forget-during-queue race)
    const forgotten = new Set(state?.data?.forgottenHashes ?? [])
    if (forgotten.size > 0 && Array.isArray(job.payload?.data)) {
      job.payload.data = job.payload.data.filter((m) => !forgotten.has(contentHash(m?.content)))
      if (job.payload.data.length === 0) return 'drop'
    }
    const maxAttempts = Math.min(50, Math.max(1, Number(settings()?.capture?.maxAttempts) || 12))
    try {
      const result = await client.bridgeAddScene({ ...job.payload, with_usage: true }, { timeoutMs: 180_000 })
      if (result?.success === false) {
        job.attempts = (job.attempts ?? 0) + 1
        if (job.attempts < maxAttempts) return 'retry'
        const kept = await fallbackToLite(client, job)
        activity?.record({
          kind: 'error',
          summary: kept ? 'capture reconcile failed; raw text kept in lite store' : 'capture write rejected',
          detail: String(result?.error_code || result?.agent_error_code || 'unknown'),
          ok: false,
        })
        return 'drop'
      }
      recordWriteUsage(result)
      activity?.record({
        kind: 'capture',
        tier: 'session',
        summary: `wrote ${job.payload.data.length} messages to session memory`,
        detail: job.scene,
        ok: true,
      })
      return 'ok'
    } catch (error) {
      job.attempts = (job.attempts ?? 0) + 1
      const retryable = error?.retryable !== false
      if (retryable && job.attempts < maxAttempts) return 'retry'
      const kept = await fallbackToLite(client, job)
      log('capture write dropped', error)
      activity?.record({
        kind: 'error',
        summary: kept ? 'capture write failed; raw text kept' : 'capture write dropped after retries',
        detail: String(error?.message ?? error),
        ok: false,
      })
      return 'drop'
    }
  }

  /**
   * One-way promotion: session -> project -> personal + optional L3 session episode narrative.
   * Works in both `pro`/`ultra` (LLM distillation via bridgeComplete) and `lite` (heuristic distillation).
   */
  async function promoteSession({ sessionId, projectKey: key, force = false } = {}) {
    if (disposed || !sessionId || !key) return { promotedProject: 0, promotedPersonal: 0 }
    const config = settings()
    if (!force && (config?.enabled === false || config?.promotion?.enabled === false)) {
      return { promotedProject: 0, promotedPersonal: 0 }
    }
    const client = getClient()
    if (!client) return { promotedProject: 0, promotedPersonal: 0, skipped: 'sidecar_unavailable' }
    if (promoting.has(sessionId)) return { promotedProject: 0, promotedPersonal: 0, skipped: 'in_flight' }

    promoting.add(sessionId)
    try {
      const user = resolveUser(config)
      const forgotten = new Set(state?.data?.forgottenHashes ?? [])
      const agentId = projectAgentId(key)

      // 1. Read recent session memories
      const sessPage = await client.bridgeList(
        { user_ids: [user], agent_ids: [agentId], session_ids: [sessionId], scene: 'all', limit: 60, offset: 0, order: 'desc' },
        { timeoutMs: 15_000 },
      )
      const sessRows = (Array.isArray(sessPage?.memories) ? sessPage.memories : [])
        .map((r) => String(r?.content ?? '').trim())
        .filter((t) => t.length >= 12 && !looksSensitive(t) && !forgotten.has(contentHash(t)))

      let promotedProject = 0
      if (sessRows.length > 0) {
        // Fetch existing project hashes for deduplication
        const projPage = await client.bridgeList(
          { user_ids: [user], agent_ids: [agentId], session_ids: [PROJECT_SESSION], scene: 'chat', limit: 200, offset: 0, order: 'desc' },
          { timeoutMs: 15_000 },
        )
        const existingProjectHashes = new Set(
          (Array.isArray(projPage?.memories) ? projPage.memories : []).map((r) => contentHash(r?.content)),
        )

        let candidates = []
        if (config.mode !== 'lite' && typeof client.bridgeComplete === 'function') {
          try {
            const comp = await client.bridgeComplete({ prompt: sessionToProjectPrompt(sessRows.slice(0, 30)), maxTokens: 500 }, { timeoutMs: 60_000 })
            candidates = promotionLines(comp?.text)
          } catch {}
        }
        if (candidates.length === 0) {
          // Deterministic heuristic fallback for lite mode: keep durable project-shaped facts
          candidates = sessRows.filter((line) => inferTier(line) === 'project').slice(0, 5)
        }

        const freshProject = candidates.filter((line) => {
          const h = contentHash(line)
          if (forgotten.has(h) || existingProjectHashes.has(h) || looksSensitive(line)) return false
          existingProjectHashes.add(h)
          return true
        })

        for (const line of freshProject) {
          await client.bridgeAddLite(
            { data: line, ...writeScope('project', { settings: config, projectKey: key }), source: 'promotion:session' },
            { timeoutMs: 30_000 },
          )
          promotedProject += 1
        }
        if (promotedProject > 0) {
          activity?.record({
            kind: 'promotion',
            tier: 'project',
            summary: `promoted ${promotedProject} session memories to project tier`,
            detail: key,
            ok: true,
          })
        }
      }

      // 2. Optional L3 session episode narrative
      if (config.narrative?.enabled !== false && typeof client.bridgeFinalize === 'function' && sessRows.length >= 3) {
        try {
          await client.bridgeFinalize(
            {
              user_id: user,
              session_id: sessionId,
              agent_id: agentId,
              ...(config.language && config.language !== 'auto' ? { language: config.language } : {}),
            },
            { timeoutMs: 60_000 },
          )
        } catch {}
      }

      // 3. One-way Project -> Personal promotion
      let promotedPersonal = 0
      const projPageAfter = await client.bridgeList(
        { user_ids: [user], agent_ids: [agentId], session_ids: [PROJECT_SESSION], scene: 'chat', limit: 60, offset: 0, order: 'desc' },
        { timeoutMs: 15_000 },
      )
      const projRows = (Array.isArray(projPageAfter?.memories) ? projPageAfter.memories : [])
        .map((r) => String(r?.content ?? '').trim())
        .filter((t) => t.length >= 12 && !looksSensitive(t) && !forgotten.has(contentHash(t)))

      if (projRows.length > 0) {
        const personalPage = await client.bridgeList(
          { user_ids: [user], agent_ids: [PERSONAL_AGENT], scene: 'chat', limit: 200, offset: 0, order: 'desc' },
          { timeoutMs: 15_000 },
        )
        const existingPersonalHashes = new Set(
          (Array.isArray(personalPage?.memories) ? personalPage.memories : []).map((r) => contentHash(r?.content)),
        )

        let personalCandidates = []
        if (config.mode !== 'lite' && typeof client.bridgeComplete === 'function' && projRows.length >= 3) {
          try {
            const comp = await client.bridgeComplete({ prompt: projectToPersonalPrompt(projRows.slice(0, 30)), maxTokens: 400 }, { timeoutMs: 60_000 })
            personalCandidates = promotionLines(comp?.text)
          } catch {}
        }
        if (personalCandidates.length === 0) {
          personalCandidates = [...sessRows, ...projRows].filter((line) => inferTier(line) === 'personal').slice(0, 3)
        }

        const freshPersonal = personalCandidates.filter((line) => {
          const h = contentHash(line)
          if (forgotten.has(h) || existingPersonalHashes.has(h) || looksSensitive(line)) return false
          existingPersonalHashes.add(h)
          return true
        })

        for (const line of freshPersonal) {
          await client.bridgeAddLite(
            { data: line, ...writeScope('personal', { settings: config }), source: 'promotion:project' },
            { timeoutMs: 30_000 },
          )
          promotedPersonal += 1
        }
        if (promotedPersonal > 0) {
          activity?.record({
            kind: 'promotion',
            tier: 'personal',
            summary: `promoted ${promotedPersonal} durable preferences to personal tier`,
            detail: key,
            ok: true,
          })
        }
      }

      return { promotedProject, promotedPersonal }
    } finally {
      promoting.delete(sessionId)
    }
  }

  async function drain() {
    if (disposed || draining || queue.length === 0) return
    draining = true
    try {
      const config = settings()?.capture ?? {}
      const concurrency = Math.min(4, Math.max(1, Math.floor(Number(config.concurrency) || 2)))
      const maxPerDrain = Math.min(50, Math.max(1, Math.floor(Number(config.maxPerDrain) || 8)))
      let handled = 0
      while (queue.length > 0 && !disposed && handled < maxPerDrain) {
        const batch = queue.slice(0, Math.min(concurrency, maxPerDrain - handled))
        const outcomes = await Promise.all(batch.map((job) => sendJob(job)))
        handled += batch.length

        if (outcomes.every((o) => o === 'no_client')) {
          missingClientStreak += 1
          scheduleRetry(Math.min(60_000, 3000 * 2 ** Math.min(4, missingClientStreak - 1)))
          break
        }
        missingClientStreak = 0

        const done = new Set()
        batch.forEach((job, idx) => {
          if (outcomes[idx] !== 'retry' && outcomes[idx] !== 'no_client') done.add(job)
        })
        if (done.size > 0) {
          queue = queue.filter((job) => !done.has(job))
          persistQueue()
        }
        const retried = batch.find((job, idx) => outcomes[idx] === 'retry')
        if (retried) {
          scheduleRetry(nextBackoff(retried.attempts))
          break
        }
      }
      if (queue.length > 0 && !retryTimer) scheduleRetry(15_000)
    } catch (error) {
      log('capture drain failed', error)
    } finally {
      draining = false
    }
  }

  function status() {
    return { queued: queue.length, draining, promoting: promoting.size }
  }

  function dispose() {
    disposed = true
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  return { ingest, drain, promoteSession, status, dispose }
}
