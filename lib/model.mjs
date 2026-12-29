/**
 * Model route resolution and Powertools read-only provider metadata discovery.
 *
 * Strictly complies with COMPANION_PLUGINS.md:
 * - Reads ~/.gemini/antigravity/plugin_data/agy-powertools/ai-providers.json in
 *   read-only mode (non-secret metadata only: id, name, protocol, baseUrl, models).
 * - NEVER reads or touches Powertools' OS keyring entries or Antigravity OAuth tokens.
 * - API keys come solely from this plugin's own isolated settings or user-configured env vars.
 */
import { readFile } from 'node:fs/promises'
import { powertoolsProvidersPath } from './paths.mjs'

/**
 * Read non-secret provider metadata from Agy Powertools if present.
 * Returns a normalized array of { id, name, protocol, baseUrl, models }.
 */
export async function readPowertoolsProviders(env = process.env) {
  try {
    const raw = await readFile(powertoolsProvidersPath(env), 'utf8')
    const parsed = JSON.parse(raw)
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.providers)
        ? parsed.providers
        : []
    const out = []
    for (const item of list) {
      if (!item || typeof item !== 'object') continue
      const id = String(item.id || '').trim()
      const name = String(item.name || id || '').trim()
      const protocol = String(item.protocol || 'openai').trim()
      const baseUrl = String(item.baseUrl || item.baseURL || '').trim()
      const models = Array.isArray(item.models)
        ? item.models
            .map((m) => (typeof m === 'string' ? m : String(m?.id || m?.model || '').trim()))
            .filter(Boolean)
        : []
      if (!id && !baseUrl) continue
      out.push({ id: id || name, name: name || id, protocol, baseUrl, models })
    }
    return out
  } catch {
    return []
  }
}

export function isOfficialOpenAiBaseUrl(baseURL) {
  if (typeof baseURL !== 'string' || !baseURL.trim()) return false
  try {
    const parsed = new URL(baseURL.trim())
    return parsed.protocol === 'https:' && parsed.hostname.toLowerCase() === 'api.openai.com'
  } catch {
    return false
  }
}

/**
 * Resolve the effective LLM route for the Python Hy-Memory SDK.
 * In `lite` mode, no LLM route is required at all.
 *
 * Security: NEVER forward `OPENAI_API_KEY` to a custom non-OpenAI base URL.
 * Only use `OPENAI_API_KEY` when `baseURL` points to official `https://api.openai.com`.
 */
export function resolveModelRoute(settings = {}, env = process.env) {
  const configured = settings?.llm ?? {}
  const baseURL = String(configured.baseURL || env.HY_MEMORY_LLM_BASE_URL || env.OPENAI_BASE_URL || '').trim()
  const model = String(configured.model || env.HY_MEMORY_LLM_MODEL || '').trim()
  const envKeyName = String(configured.apiKeyEnv || '').trim()
  const allowOpenAiEnv = isOfficialOpenAiBaseUrl(baseURL)
  const apiKey = String(
    configured.apiKey
      || (envKeyName ? env[envKeyName] : '')
      || env.HY_MEMORY_LLM_API_KEY
      || (allowOpenAiEnv ? env.OPENAI_API_KEY : '')
      || '',
  ).trim()

  if (!baseURL || !model) {
    return null
  }
  return {
    provider: String(configured.provider || 'custom').trim() || 'custom',
    model,
    baseURL,
    apiKey,
    keySource: configured.apiKey ? 'settings' : envKeyName ? envKeyName : apiKey ? 'env' : 'none',
  }
}

export function buildModelEnv(route, settings = {}, env = process.env) {
  const out = {}
  const configured = settings?.llm ?? {}
  if (route) {
    if (route.baseURL) out.MEMORY_LLM_BASE_URL = route.baseURL
    if (route.apiKey) out.MEMORY_LLM_API_KEY = route.apiKey
    if (route.model) out.MEMORY_LLM_MODEL = route.model
  }
  const maxTokens = Number(configured.maxTokens)
  if (Number.isFinite(maxTokens) && maxTokens > 0) {
    out.MEMORY_LLM_MAX_TOKENS = String(Math.floor(maxTokens))
    out.MEMORY_AGENT_MAX_TOKENS = String(Math.floor(Number(configured.agentMaxTokens) || maxTokens))
  }
  out.MEMORY_LLM_OUTPUT_TOKEN_PARAMETER = configured.outputTokenParameter === 'max_completion_tokens'
    ? 'max_completion_tokens'
    : 'max_tokens'
  const timeoutMs = Number(configured.timeoutMs)
  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    out.MEMORY_LLM_TIMEOUT = String(Math.ceil(timeoutMs / 1000))
  }
  const extraBody = configured.extraBody && typeof configured.extraBody === 'object' && !Array.isArray(configured.extraBody)
    ? { ...configured.extraBody }
    : {}
  if (configured.disableReasoning !== false && extraBody.reasoning_effort === undefined) {
    extraBody.reasoning_effort = 'none'
  }
  if (Object.keys(extraBody).length > 0) {
    out.MEMORY_LLM_EXTRA_BODY = JSON.stringify(extraBody)
  }

  // Embedding configuration
  const emb = settings?.embedding ?? {}
  if (emb.mode === 'remote' && emb.baseURL) {
    out.HY_MEMORY_LOCAL_EMBED = '0'
    out.MEMORY_EMBEDDER_BASE_URL = String(emb.baseURL).trim()
    if (emb.model) out.MEMORY_EMBEDDER_MODEL = String(emb.model).trim()
    const embKeyEnv = String(emb.apiKeyEnv || '').trim()
    const embKey = String(emb.apiKey || (embKeyEnv ? env[embKeyEnv] : '') || env.HY_MEMORY_EMBEDDER_API_KEY || '').trim()
    if (embKey) out.MEMORY_EMBEDDER_API_KEY = embKey
    if (emb.dims) out.MEMORY_EMBEDDING_DIMS = String(emb.dims)
  } else {
    out.HY_MEMORY_LOCAL_EMBED = '1'
    out.MEMORY_EMBEDDING_DIMS = '384'
  }

  return out
}

export function describeModel(route, settings = {}) {
  const mode = settings?.mode || 'lite'
  if (mode === 'lite') {
    return {
      ready: true,
      mode: 'lite',
      provider: 'local',
      model: 'lite (no LLM extraction)',
      baseURL: '',
      keySource: 'none',
    }
  }
  if (!route) {
    return {
      ready: false,
      mode,
      reason: 'configure-llm-or-switch-to-lite',
    }
  }
  return {
    ready: true,
    mode,
    provider: route.provider,
    model: route.model,
    baseURL: route.baseURL,
    keySource: route.keySource,
  }
}
