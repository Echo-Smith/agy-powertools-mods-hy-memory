/**
 * Persistent plugin settings stored under plugin_data/agy-powertools-mods-hy-memory/settings.json.
 * Written atomically with mode 0600 to protect any user-configured API key.
 */
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, open, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { pluginDataDir, settingsPath } from './paths.mjs'

export const DEFAULT_SETTINGS = Object.freeze({
  version: 1,
  enabled: true,
  user: 'agy',
  /** 'lite' (zero-LLM vector/lexical memory, works out of the box), 'pro' (LLM extraction), or 'ultra'. */
  mode: 'lite',
  language: 'auto',
  tiers: {
    personal: true,
    project: true,
    session: true,
  },
  recall: {
    enabled: true,
    /** 'progressive' injects compact 1-line index + IDs for on-demand expansion; 'full' injects full truncated entries. */
    disclosure: 'progressive',
    briefChars: 96,
    maxItems: 5,
    maxChars: 1200,
    minScore: 0.45,
    personalWrites: true,
    timeoutMs: 1200,
    waitForStartMs: 2500,
    halfLifeDays: 30,
  },
  capture: {
    enabled: true,
    windowTurns: 3,
    idleFlushMs: 180_000,
    includeToolCalls: true,
    toolResultChars: 1200,
    productivity: false,
    concurrency: 2,
    maxPerDrain: 8,
    maxAttempts: 12,
  },
  promotion: {
    enabled: true,
    everyTurns: 8,
    onSessionEnd: true,
  },
  narrative: {
    enabled: true,
  },
  maintenance: {
    enabled: true,
    intervalHours: 24,
  },
  llm: {
    provider: '',
    model: '',
    baseURL: '',
    apiKey: '',
    apiKeyEnv: '',
    maxTokens: 4096,
    agentMaxTokens: 4096,
    outputTokenParameter: 'max_tokens',
    timeoutMs: 180_000,
    disableReasoning: true,
  },
  embedding: {
    mode: 'local',
    baseURL: '',
    model: '',
    apiKey: '',
    apiKeyEnv: '',
    dims: 384,
  },
  ui: {
    language: 'zh-CN',
    pageSizes: { personal: 20, project: 20, session: 20 },
  },
  sidecar: {
    pythonPath: '',
    idleStopMs: 0,
    waitForStartMs: 20_000,
    autoStart: true,
  },
  lifecycle: {
    maxPerTier: 2000,
    archiveOnCap: false,
  },
  permissions: {
    disabledCaptureProjects: [],
  },
})

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export function mergeSettings(base, patch) {
  if (!isObject(patch)) return base
  const out = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    if (FORBIDDEN_KEYS.has(key) || value === undefined) continue
    out[key] = isObject(value) && isObject(base[key]) ? mergeSettings(base[key], value) : value
  }
  return out
}

export function ensureDefaults(settings) {
  return mergeSettings(structuredClone(DEFAULT_SETTINGS), settings)
}

/** Redact secrets before returning settings to UI or diagnostics. */
export function sanitizeSettingsForView(settings) {
  const copy = structuredClone(ensureDefaults(settings))
  const hasLlmKey = Boolean(copy.llm?.apiKey)
  const hasEmbedKey = Boolean(copy.embedding?.apiKey)
  copy.llm.apiKey = ''
  copy.llm.hasApiKey = hasLlmKey
  copy.embedding.apiKey = ''
  copy.embedding.hasApiKey = hasEmbedKey
  return copy
}

export async function loadSettings(env = process.env) {
  try {
    const raw = await readFile(settingsPath(env), 'utf8')
    return mergeSettings(structuredClone(DEFAULT_SETTINGS), JSON.parse(raw))
  } catch (error) {
    if (error?.code === 'ENOENT') return structuredClone(DEFAULT_SETTINGS)
    return structuredClone(DEFAULT_SETTINGS)
  }
}

export async function saveSettings(settings, env = process.env) {
  const dir = pluginDataDir(env)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const target = settingsPath(env)
  const temp = `${target}.${process.pid}.${randomUUID()}.tmp`
  const body = `${JSON.stringify(settings, null, 2)}\n`
  await writeFile(temp, body, { encoding: 'utf8', mode: 0o600 })
  try {
    const handle = await open(temp, 'r+')
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
  } catch {}
  await rename(temp, target)
  try {
    await chmod(target, 0o600)
  } catch {}
  return settings
}

export { dirname }
