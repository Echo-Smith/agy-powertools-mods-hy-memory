/**
 * Cross-process recall journal (JSONL) + 7-day stats rollup.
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
import { addToDay, localDayKey } from './usage.mjs'

const JOURNAL_MAX_BYTES = 2 * 1024 * 1024
const JOURNAL_TAIL_READ_BYTES = 256 * 1024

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

/** Tail-read up to the last 256 KiB of recalls.jsonl and return at most `limit` entries. */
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

export { localDayKey }
