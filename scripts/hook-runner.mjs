#!/usr/bin/env node
/**
 * Antigravity lifecycle hook runner for agy-powertools-mods-hy-memory.
 *
 * Strictly follows Antigravity's protojson hook contract:
 * - Reads bounded camelCase JSON payload from stdin (max 512 KiB).
 * - Outputs strictly valid protojson to stdout (no unknown keys).
 * - Always fails open (`{}`) on timeout, missing daemon, or parse error.
 * - PreInvocation debounces strictly on invocationNum === 0 per turn.
 * - Stop reads transcript.jsonl incrementally by byte offset (max 256 KiB/chunk)
 *   and commits the cursor ONLY after /api/capture confirms receipt (zero data loss).
 */
import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { callDaemon } from '../lib/daemon.mjs'
import { projectKey } from '../lib/tiers.mjs'

const MAX_STDIN_BYTES = 512 * 1024
const MAX_TRANSCRIPT_CHUNK_BYTES = 256 * 1024

async function readStdinJson() {
  let raw = ''
  let bytes = 0
  for await (const chunk of process.stdin) {
    const str = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    bytes += Buffer.byteLength(str, 'utf8')
    if (bytes > MAX_STDIN_BYTES) return {}
    raw += str
  }
  if (!raw.trim()) return {}
  try {
    return JSON.parse(raw)
  } catch {
    return {}
  }
}

function writeOut(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`)
}

function hookStatePath(payload) {
  const dir = typeof payload.artifactDirectoryPath === 'string' && payload.artifactDirectoryPath
    ? join(payload.artifactDirectoryPath, 'scratch')
    : ''
  return dir ? join(dir, '.hy_memory_hook_state.json') : ''
}

function loadHookState(file) {
  if (!file || !existsSync(file)) return {}
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function saveHookState(file, state) {
  if (!file) return
  try {
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`
    writeFileSync(tmp, `${JSON.stringify(state)}\n`, 'utf8')
    renameSync(tmp, file)
  } catch {}
}

function resolveWorkspaceCwd(payload) {
  if (typeof payload.cwd === 'string' && payload.cwd.trim()) return payload.cwd.trim()
  if (Array.isArray(payload.workspacePaths) && typeof payload.workspacePaths[0] === 'string') {
    return payload.workspacePaths[0].trim()
  }
  return ''
}

/**
 * Incrementally read new complete JSONL lines from `transcriptPath` starting at
 * byte offset `fromOffset`, reading at most MAX_TRANSCRIPT_CHUNK_BYTES per call.
 * Never loads the entire transcript into memory.
 */
export function extractTranscriptMessages(transcriptPath, fromOffset = 0) {
  if (!transcriptPath || !existsSync(transcriptPath)) {
    return { messages: [], nextOffset: fromOffset }
  }
  let fd
  try {
    fd = openSync(transcriptPath, 'r')
    const size = fstatSync(fd).size
    const start = Number.isFinite(fromOffset) && fromOffset >= 0 && fromOffset <= size ? fromOffset : 0
    if (start >= size) return { messages: [], nextOffset: start }
    const toRead = Math.min(MAX_TRANSCRIPT_CHUNK_BYTES, size - start)
    const buf = Buffer.alloc(toRead)
    const bytesRead = readSync(fd, buf, 0, toRead, start)
    if (bytesRead <= 0) return { messages: [], nextOffset: start }

    const slice = buf.subarray(0, bytesRead)
    // Only consume up to the last complete newline (unless we hit EOF)
    let consumedBytes = bytesRead
    if (start + bytesRead < size) {
      const lastNl = slice.lastIndexOf(0x0a)
      if (lastNl >= 0) consumedBytes = lastNl + 1
    }
    const text = slice.subarray(0, consumedBytes).toString('utf8')
    const lines = text.split('\n').filter(Boolean)
    const messages = []
    for (const line of lines) {
      let entry
      try {
        entry = JSON.parse(line)
      } catch {
        continue
      }
      if (!entry || typeof entry !== 'object') continue
      const role = String(entry.role || entry.type || '').toLowerCase()
      const content = extractText(entry.content ?? entry.text ?? entry.message ?? entry.userInput ?? entry.response)
      if (!content) continue
      // Skip our own injected system recall blocks (only at start of message)
      if (content.startsWith('[External Hy-Memory Recall')) continue
      if (role === 'user' || role === 'user_input') {
        messages.push({ role: 'user', content })
      } else if (role === 'assistant' || role === 'model' || role === 'planner_response') {
        messages.push({ role: 'assistant', content })
      } else if (role === 'tool' || role === 'tool_result') {
        messages.push({
          role: 'tool',
          name: String(entry.toolName || entry.name || ''),
          content,
        })
      }
    }
    return { messages, nextOffset: start + consumedBytes }
  } catch {
    return { messages: [], nextOffset: fromOffset }
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd) } catch {}
    }
  }
}

function extractText(value) {
  if (typeof value === 'string') return value.trim()
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === 'string') return part
        if (part && typeof part.text === 'string') return part.text
        if (part && typeof part.content === 'string') return part.content
        return ''
      })
      .filter(Boolean)
      .join('\n')
      .trim()
  }
  if (value && typeof value === 'object') {
    if (typeof value.text === 'string') return value.text.trim()
    if (typeof value.content === 'string') return value.content.trim()
    if (typeof value.response === 'string') return value.response.trim()
  }
  return ''
}

export async function handleHook(eventName, payload, { callDaemonFn = callDaemon } = {}) {
  const event = eventName || payload.hookEventName || ''
  const conversationId = String(payload.conversationId || '')
  const cwd = resolveWorkspaceCwd(payload)
  const key = projectKey(cwd)

  if (event === 'SessionStart') {
    return {}
  }

  if (event === 'PreInvocation') {
    const invocationNum = Number(payload.invocationNum ?? 0)
    if (invocationNum !== 0) return {}
    const query = String(payload.lastUserInput || '').trim()
    if (query.length < 2) return {}

    const stateFile = hookStatePath(payload)
    const hookState = loadHookState(stateFile)
    const turnKey = `${conversationId || 'anon'}:${payload.initialNumSteps ?? 0}:${query.slice(0, 40)}`
    if (hookState.lastRecallTurn === turnKey) return {}

    const res = await callDaemonFn(
      'POST',
      '/api/recall',
      { query, projectKey: key, projectPath: cwd, sessionId: conversationId },
      { timeoutMs: 2200 },
    )
    if (!res.ok || !res.data?.text) return {}

    hookState.lastRecallTurn = turnKey
    saveHookState(stateFile, hookState)

    return {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: String(res.data.text),
          },
        },
      ],
    }
  }

  if (event === 'Stop') {
    if (payload.continuationActive === true) return {}
    if (payload.terminationReason === 'USER_CANCELED') return {}
    if (!cwd) return {}

    const stateFile = hookStatePath(payload)
    const hookState = loadHookState(stateFile)
    const prevOffset = Number(hookState.transcriptOffset ?? 0)
    const { messages, nextOffset } = extractTranscriptMessages(payload.transcriptPath, prevOffset)

    let usedFallback = false
    if (messages.length === 0 && typeof payload.lastUserInput === 'string' && payload.lastUserInput.trim()) {
      messages.push({ role: 'user', content: payload.lastUserInput.trim() })
      usedFallback = true
    }
    if (messages.length > 0) {
      const turnEnded = payload.terminationReason === 'NO_TOOL_CALL' || !payload.terminationReason
      const res = await callDaemonFn(
        'POST',
        '/api/capture',
        { sessionId: conversationId, cwd, messages, turnEnded },
        { timeoutMs: 3500 },
      )
      // Commit byte offset ONLY after daemon acknowledges capture (prevents silent data loss).
      if (res.ok && !usedFallback) {
        hookState.transcriptOffset = nextOffset
        saveHookState(stateFile, hookState)
      }
    }
    return {}
  }

  return {}
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())
if (isMain) {
  const eventArg = process.argv[2] || ''
  readStdinJson()
    .then((payload) => handleHook(eventArg, payload))
    .then((result) => writeOut(result || {}))
    .catch(() => writeOut({}))
}
