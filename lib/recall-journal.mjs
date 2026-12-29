/**
 * Cross-process recall journal (JSONL), 7-day usage rollups, recall-usage
 * heuristic scoring, and in-process activity ring buffer.
 *
 * Uses bounded tail-reads (max 256 KiB) and size-based file rotation (2 MiB)
 * instead of loading the entire journal into memory.
 */
import { randomUUID } from 'node:crypto'
import {
  appendFileSync,
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { pluginDataDir } from './paths.mjs'

const JOURNAL_MAX_BYTES = 2 * 1024 * 1024
const JOURNAL_TAIL_READ_BYTES = 256 * 1024
export const ACTIVITY_LIMIT = 200

/* ---------------- Daily usage rollups ---------------- */

export function localDayKey(date) {
  const d = date instanceof Date ? date : new Date(Number(date) || Date.now())
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function addToDay(days, delta, at = Date.now(), keep = 30) {
  const next = days && typeof days === 'object' ? { ...days } : {}
  const key = localDayKey(at)
  const day = next[key] && typeof next[key] === 'object' ? { ...next[key] } : null
  const merged = day ? { ...day } : Object.fromEntries(Object.keys(delta).map((k) => [k, 0]))
  for (const [k, v] of Object.entries(delta)) merged[k] = (merged[k] ?? 0) + Number(v || 0)
  next[key] = merged
  const keys = Object.keys(next).sort()
  while (keys.length > keep) delete next[keys.shift()]
  return next
}

export function recentDays(days, count = 7, now = Date.now()) {
  const out = []
  const start = new Date(Number(now) || Date.now())
  start.setHours(0, 0, 0, 0)
  const sampleKey = Object.keys(days ?? {})[0]
  const fields = sampleKey && days[sampleKey] ? Object.keys(days[sampleKey]) : []
  for (let i = count - 1; i >= 0; i -= 1) {
    const d = new Date(start.getTime() - i * 86_400_000)
    const key = localDayKey(d)
    const row = days?.[key] ?? {}
    const zeroed = {}
    for (const field of fields) zeroed[field] = 0
    out.push({ day: key, ...zeroed, ...row })
  }
  return out
}

export function formatTokens(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return '0'
  const abs = Math.abs(n)
  if (abs < 10_000) return Math.round(n).toLocaleString('en-US')
  const units = [
    { limit: 1e9, suffix: 'B' },
    { limit: 1e6, suffix: 'M' },
    { limit: 1e3, suffix: 'K' },
  ]
  const unit = units.find((u) => abs >= u.limit) ?? units.at(-1)
  const scaled = n / unit.limit
  const truncated = Math.trunc(scaled * 10) / 10
  return `${truncated.toFixed(1).replace(/\.0$/, '')}${unit.suffix}`
}

/* ---------------- Recall usage heuristic ---------------- */

const CJK_GRAM = 8
const LATIN_GRAM = 3
const MAX_GRAMS = 160

export function distinctiveGrams(text) {
  const source = String(text ?? '').replace(/\s+/g, ' ').trim()
  const out = []
  for (let index = 0; index + CJK_GRAM <= source.length; index += 1) {
    const window = source.slice(index, index + CJK_GRAM)
    const cjk = (window.match(/[\u4e00-\u9fff]/g) ?? []).length
    if (cjk >= 3) out.push(window)
  }
  const words = source.toLowerCase().match(/[a-z0-9][a-z0-9_-]{1,}/g) ?? []
  for (let index = 0; index + LATIN_GRAM <= words.length; index += 1) {
    out.push(`${words[index]} ${words[index + 1]} ${words[index + 2]}`)
  }
  return out.slice(0, MAX_GRAMS)
}

export function scoreRecallUsage(content, reply) {
  const memory = String(content ?? '').trim()
  const answer = String(reply ?? '').trim()
  if (!memory || !answer) return { signal: 'unknown', matched: '' }
  const grams = distinctiveGrams(memory)
  if (grams.length === 0) return { signal: 'unknown', matched: '' }
  const haystack = answer.toLowerCase()
  for (const gram of grams) {
    if (haystack.includes(gram.toLowerCase())) return { signal: 'likely_used', matched: gram }
  }
  return { signal: 'no_overlap', matched: '' }
}

/* ---------------- In-process activity ring buffer ---------------- */

function normalizeActivity(event) {
  return {
    at: Number.isFinite(event?.at) ? event.at : Date.now(),
    kind: typeof event?.kind === 'string' && event.kind ? event.kind : 'error',
    tier: typeof event?.tier === 'string' ? event.tier : '',
    summary: String(event?.summary ?? ''),
    detail: event?.detail === undefined || event?.detail === null ? '' : String(event.detail),
    ok: event?.ok !== false,
  }
}

export class ActivityLog {
  #limit
  #events = []
  #cursor = 0
  #subscribers = new Set()

  constructor({ limit = ACTIVITY_LIMIT } = {}) {
    this.#limit = Math.max(1, limit)
  }

  get cursor() {
    return this.#cursor
  }

  record(event) {
    const stored = { ...normalizeActivity(event), cursor: ++this.#cursor }
    this.#events.push(stored)
    if (this.#events.length > this.#limit) this.#events.splice(0, this.#events.length - this.#limit)
    for (const subscriber of this.#subscribers) {
      try { subscriber(stored) } catch {}
    }
    return stored
  }

  list({ since = 0, limit = this.#limit } = {}) {
    const threshold = Number.isFinite(since) ? since : 0
    const events = this.#events.filter((event) => event.cursor > threshold)
    return { events: events.slice(-Math.max(1, limit)), cursor: this.#cursor }
  }

  subscribe(fn) {
    if (typeof fn !== 'function') return () => {}
    this.#subscribers.add(fn)
    return () => { this.#subscribers.delete(fn) }
  }
}

/* ---------------- Cross-process recall journal ---------------- */

export function recallJournalPath(env = process.env) {
  return join(pluginDataDir(env), 'recalls.jsonl')
}

export function recallStatsPath(env = process.env) {
  return join(pluginDataDir(env), 'recall-stats.json')
}

export function recallUsagePath(env = process.env) {
  return join(pluginDataDir(env), 'recall-usage.json')
}

function atomicWriteJson(target, data) {
  const temp = `${target}.${process.pid}.${randomUUID()}.tmp`
  writeFileSync(temp, `${JSON.stringify(data)}\n`, { encoding: 'utf8', mode: 0o600 })
  renameSync(temp, target)
}

function rotateJournalIfNeeded(env) {
  const path = recallJournalPath(env)
  if (!existsSync(path)) return
  try {
    if (statSync(path).size > JOURNAL_MAX_BYTES) {
      renameSync(path, `${path}.1`)
    }
  } catch {}
}

export function appendRecall(record, env = process.env) {
  const entry = {
    at: Number(record?.at) || Date.now(),
    sessionId: typeof record?.sessionId === 'string' ? record.sessionId : '',
    projectKey: typeof record?.projectKey === 'string' ? record.projectKey : '',
    query: String(record?.query ?? '').slice(0, 200),
    text: String(record?.text ?? '').slice(0, 4000),
    source: String(record?.source ?? 'semantic'),
    items: Array.isArray(record?.items)
      ? record.items.map((item) => ({
          id: String(item?.id ?? ''),
          tier: String(item?.tier ?? ''),
          score: typeof item?.score === 'number' ? item.score : null,
          rank: Number(item?.rank) || 0,
          preview: String(item?.preview ?? '').slice(0, 200),
        }))
      : [],
  }
  const tokens = Math.ceil((entry.text.length || 0) / 2.2)
  entry.tokens = tokens
  try {
    mkdirSync(pluginDataDir(env), { recursive: true })
    rotateJournalIfNeeded(env)
    appendFileSync(recallJournalPath(env), `${JSON.stringify(entry)}\n`)
  } catch {}
  try {
    updateStats(entry, tokens, env)
  } catch {}
  return entry
}

export function readRecallJournal(limit = 50, env = process.env) {
  const path = recallJournalPath(env)
  if (!existsSync(path)) return []
  let fd
  try {
    fd = openSync(path, 'r')
    const size = fstatSync(fd).size
    if (size === 0) return []
    const start = Math.max(0, size - JOURNAL_TAIL_READ_BYTES)
    const length = size - start
    const buf = Buffer.alloc(length)
    const bytesRead = readSync(fd, buf, 0, length, start)
    let text = buf.subarray(0, bytesRead).toString('utf8')
    if (start > 0) {
      const firstNl = text.indexOf('\n')
      text = firstNl >= 0 ? text.slice(firstNl + 1) : ''
    }
    const lines = text.split('\n').filter(Boolean)
    const out = []
    for (const line of lines.slice(-Math.max(1, limit))) {
      try {
        out.push(JSON.parse(line))
      } catch {}
    }
    return out
  } catch {
    return []
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd) } catch {}
    }
  }
}

export function writeRecallUsage(at, usage, env = process.env) {
  try {
    mkdirSync(pluginDataDir(env), { recursive: true })
    atomicWriteJson(recallUsagePath(env), { at: Number(at) || 0, ...usage })
  } catch {}
}

export function readRecallUsage(env = process.env) {
  try {
    const parsed = JSON.parse(readFileSync(recallUsagePath(env), 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

export function readRecallStats(env = process.env) {
  try {
    const parsed = JSON.parse(readFileSync(recallStatsPath(env), 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function updateStats(entry, tokens, env) {
  const previous = readRecallStats(env) ?? { turns: 0, items: 0, tokens: 0, lexical: 0, byDay: {}, last: null }
  const next = {
    turns: (previous.turns ?? 0) + 1,
    items: (previous.items ?? 0) + entry.items.length,
    tokens: (previous.tokens ?? 0) + tokens,
    lexical: (previous.lexical ?? 0) + (entry.source === 'lexical' || entry.source === 'both' ? 1 : 0),
    byDay: addToDay(
      previous.byDay,
      {
        turns: 1,
        items: entry.items.length,
        tokens,
        lexical: entry.source === 'lexical' || entry.source === 'both' ? 1 : 0,
      },
      entry.at,
    ),
    last: { at: entry.at, items: entry.items.length, tokens },
  }
  mkdirSync(pluginDataDir(env), { recursive: true })
  atomicWriteJson(recallStatsPath(env), next)
}
