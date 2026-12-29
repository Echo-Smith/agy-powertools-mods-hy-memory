/**
 * Shared three-tier memory operations for both MCP tools and the Sidecar Web UI.
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { archiveDir } from './paths.mjs'
import { collectSearchItems, lexicalScore, lexicalTokens } from './recall.mjs'
import {
  PERSONAL_AGENT,
  PROJECT_SESSION,
  contentHash,
  inferTier,
  isTier,
  normalizeItems,
  projectAgentId,
  projectKey,
  resolveUser,
  tierOfItem,
  writeScope,
} from './tiers.mjs'

const BRIDGE_PAGE = 200
const LIST_SCAN_CAP = 800
const FULL_SCAN_CAP = 5000
const COUNT_SCAN_CAP = 500
const COUNT_CACHE_MS = 5000
const COUNT_CACHE_MAX = 200
const MAX_CROSS_PROJECT_SEARCH = 20
const MAX_CROSS_PROJECT_CONCURRENCY = 4
const DEFAULT_WAIT_FOR_START_MS = 20_000
const LIST_WAIT_FOR_START_MS = 8_000

export class MemoryUnavailableError extends Error {
  constructor(message = 'Hy-Memory sidecar is not running; open the Hy-Memory panel and click Start.') {
    super(message)
    this.name = 'MemoryUnavailableError'
    this.code = 'sidecar_unavailable'
  }
}

export class MemoryRequestError extends Error {
  constructor(message, code = 'bad_request') {
    super(message)
    this.name = 'MemoryRequestError'
    this.code = code
  }
}

function clampInteger(value, fallback, min, max) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(numeric)))
}

function normalizeTierList(tiers, fallback = ['personal', 'project', 'session']) {
  if (!Array.isArray(tiers) || tiers.length === 0) return fallback
  const filtered = tiers.filter(isTier)
  return filtered.length > 0 ? filtered : fallback
}

function optionsOf(scope) {
  return {
    ...(scope?.signal ? { signal: scope.signal } : {}),
    ...(Number.isFinite(scope?.timeoutMs) ? { timeoutMs: scope.timeoutMs } : {}),
  }
}

export function kindOf(item) {
  const kind = item?.kind
  return kind === 'experience' || kind === 'fact' ? kind : 'chat'
}

export function sceneOf(item) {
  const scene = typeof item?.scene === 'string' ? item.scene : ''
  if (scene === 'chat' || scene === 'working' || scene === 'coding') return scene
  if (scene === 'productivity' || kindOf(item) !== 'chat') {
    return String(item?.variant ?? '') === 'coding' ? 'coding' : 'working'
  }
  return 'chat'
}

export function isProductivityScene(scene) {
  return scene === 'working' || scene === 'coding'
}

export function matchesTier(item, tier, context = {}, { strict = true } = {}) {
  if (!item || typeof item !== 'object') return false
  const agent = typeof item.agent_id === 'string' ? item.agent_id : ''
  const session = typeof item.session_id === 'string' ? item.session_id : ''
  if (tier === 'personal') {
    if (!agent) return !strict
    return agent === PERSONAL_AGENT
  }
  if (!context.projectKey) return false
  if (!agent) return !strict
  if (agent !== projectAgentId(context.projectKey)) return false
  if (tier === 'project') return session ? session === PROJECT_SESSION : !strict
  if (!session) return !strict
  if (!context.sessionId) return session !== PROJECT_SESSION
  return session === context.sessionId
}

export function searchScopeFor(tier, context = {}) {
  const base = { user_ids: [context.user] }
  if (tier === 'personal') return { ...base, agent_ids: [PERSONAL_AGENT], scene: 'chat' }
  if (tier === 'project') {
    // hy-memory==2.0.17 returns zero hits when session_ids is passed to chat search;
    // filter project vs session host-side via matchesTier().
    return {
      ...base,
      agent_ids: [projectAgentId(context.projectKey), context.projectKey].filter(Boolean),
      scene: 'chat',
    }
  }
  return {
    ...base,
    agent_ids: [projectAgentId(context.projectKey)].filter(Boolean),
    scene: 'all',
  }
}

export function createMemoryOps(deps) {
  const settings = deps.settings
  const activity = deps.activity
  const getClient = deps.getClient
  const ensureClient = deps.ensureClient ?? deps.getClient
  const sidecarStatus = typeof deps.sidecarStatus === 'function' ? deps.sidecarStatus : () => null
  const projectKeys = typeof deps.projectKeys === 'function' ? deps.projectKeys : () => []
  const env = deps.env ?? process.env
  const countCache = new Map()

  function setCountCache(key, value) {
    const now = Date.now()
    if (countCache.size >= COUNT_CACHE_MAX) {
      for (const [k, v] of countCache) {
        if (now - v.at >= COUNT_CACHE_MS) countCache.delete(k)
      }
      while (countCache.size >= COUNT_CACHE_MAX) {
        countCache.delete(countCache.keys().next().value)
      }
    }
    countCache.set(key, { at: now, value: { ...value } })
  }

  async function mapWithConcurrency(items, concurrency, fn) {
    const results = new Array(items.length)
    let cursor = 0
    const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (cursor < items.length) {
        const idx = cursor++
        results[idx] = await fn(items[idx], idx)
      }
    })
    await Promise.all(workers)
    return results
  }

  async function acquire(scope = {}) {
    const existing = getClient()
    if (existing) return existing
    if (typeof ensureClient !== 'function' || ensureClient === getClient) {
      throw new MemoryUnavailableError()
    }
    const configured = Number(settings()?.sidecar?.waitForStartMs)
    const budget = Number.isFinite(scope.waitMs) && scope.waitMs > 0
      ? scope.waitMs
      : Number.isFinite(configured) && configured >= 0
        ? configured
        : DEFAULT_WAIT_FOR_START_MS
    let timer = null
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), Math.max(0, budget))
      timer.unref?.()
    })
    const attempt = Promise.resolve()
      .then(() => ensureClient())
      .catch((error) => error)
    attempt.catch(() => {})
    try {
      const result = await Promise.race([attempt, timeout])
      if (result && !(result instanceof Error)) return result
      if (result instanceof Error) throw new MemoryUnavailableError(result.message)
      const status = sidecarStatus() ?? {}
      const detail = status.state === 'starting'
        ? 'the Hy-Memory engine is still starting'
        : status.state === 'failed' && status.lastError
          ? String(status.lastError)
          : 'the Hy-Memory engine is not ready'
      throw new MemoryUnavailableError(`${detail}; retry in a moment`)
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  function context(scope = {}) {
    const config = settings()
    const key = scope.projectKey || (scope.cwd ? projectKey(scope.cwd) : '') || ''
    return {
      settings: config,
      user: resolveUser(config),
      projectKey: key,
      sessionId: scope.sessionId || '',
    }
  }

  function assertEnabled() {
    if (settings()?.enabled === false) {
      throw new MemoryRequestError('Hy-Memory is disabled in plugin settings.', 'memory_disabled')
    }
  }

  async function scanUnified(client, ctx, { cap, filter, need, scene = 'all', agentIds, options } = {}) {
    const collected = []
    let offset = 0
    let scanned = 0
    let total = 0
    while (scanned < cap) {
      const limit = Math.min(BRIDGE_PAGE, cap - scanned)
      const response = await client.bridgeList(
        {
          user_ids: [ctx.user],
          ...(Array.isArray(agentIds) && agentIds.length > 0 ? { agent_ids: agentIds } : {}),
          scene,
          limit,
          offset,
          order: 'desc',
        },
        options,
      )
      total = Number(response?.total ?? response?.vdb?.total) || total
      const items = Array.isArray(response?.memories)
        ? response.memories
        : Array.isArray(response?.vdb?.memories)
          ? response.vdb.memories
          : []
      for (const item of items) {
        if (!filter || filter(item)) collected.push(item)
      }
      scanned += items.length
      offset += items.length
      if (items.length < limit) break
      if (need !== undefined && collected.length >= need) break
    }
    return { items: collected, scanned, total }
  }

  async function locate(client, ctx, id, options) {
    try {
      const raw = await client.get(id, {}, options)
      if (raw) return raw
    } catch (error) {
      const status = error?.status
      if (status !== 404 && status !== 409) throw error
    }
    const { items } = await scanUnified(client, ctx, {
      cap: LIST_SCAN_CAP,
      need: 1,
      options,
      filter: (item) => String(item?.memory_id ?? item?.id ?? '') === id,
    })
    return items[0] ?? null
  }

  function normalizeOne(raw, tier, ctx) {
    return normalizeItems([raw], { tier, projectKey: ctx.projectKey, sessionId: ctx.sessionId })[0] ?? null
  }

  function summarizeTags(items, max = 16) {
    const counts = new Map()
    for (const item of items) {
      const seen = new Set()
      for (const rawTag of Array.isArray(item?.tags) ? item.tags : []) {
        const tag = String(rawTag ?? '').trim()
        if (!tag) continue
        const key = tag.toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)
        const existing = counts.get(key)
        if (existing) existing.count += 1
        else counts.set(key, { tag, count: 1 })
      }
    }
    return [...counts.values()]
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
      .slice(0, max)
  }

  async function search(scope = {}) {
    assertEnabled()
    const query = typeof scope.query === 'string' ? scope.query.trim() : ''
    if (!query) throw new MemoryRequestError('query is required', 'query_required')
    const client = await acquire()
    const ctx = context(scope)
    const tiers = normalizeTierList(scope.tiers)
    const limit = clampInteger(scope.limit, 10, 1, 30)
    const options = optionsOf(scope)
    const groups = { personal: [], project: [], session: [] }
    const crossProject = scope.allProjects === true
    const searchable = tiers.filter((tier) => {
      if (crossProject && tier === 'session') return false
      if (tier === 'personal') return true
      if (!ctx.projectKey && !crossProject) return false
      return tier !== 'session' || Boolean(ctx.sessionId)
    })
    await Promise.all(
      searchable.map(async (tier) => {
        if (crossProject && tier === 'project') {
          const keys = [...new Set([ctx.projectKey, ...projectKeys()].filter(Boolean))].slice(0, MAX_CROSS_PROJECT_SEARCH)
          const perProject = await mapWithConcurrency(keys, MAX_CROSS_PROJECT_CONCURRENCY, async (key) => {
            try {
              const response = await client.bridgeSearch(
                { query, limit, ...searchScopeFor('project', { ...ctx, projectKey: key }) },
                options,
              )
              return normalizeItems(
                collectSearchItems(response).filter((item) => matchesTier(item, 'project', { ...ctx, projectKey: key }, { strict: false })),
                { tier: 'project', projectKey: key, sessionId: ctx.sessionId },
              )
            } catch (error) {
              if (error?.status === 0) throw error
              return []
            }
          })
          groups.project = perProject.flat().sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0))
          return
        }
        try {
          const response = await client.bridgeSearch({ query, limit, ...searchScopeFor(tier, ctx) }, options)
          let hits = normalizeItems(
            collectSearchItems(response).filter((item) => matchesTier(item, tier, ctx, { strict: false })),
            { tier, projectKey: ctx.projectKey, sessionId: ctx.sessionId },
          )
          // Lexical fallback when local English ONNX embedder returns 0 hits on CJK/identifier queries
          if (hits.length === 0) {
            const tokens = lexicalTokens(query)
            if (tokens.length > 0) {
              const { items: rawRows } = await scanUnified(client, ctx, {
                cap: 200,
                scene: tier === 'personal' ? 'chat' : 'all',
                agentIds: tier === 'personal' ? [PERSONAL_AGENT] : [projectAgentId(ctx.projectKey)].filter(Boolean),
                options,
                filter: (item) => matchesTier(item, tier, ctx),
              })
              const scored = rawRows
                .map((row) => ({ row, score: lexicalScore(tokens, row?.content ?? row?.task ?? '') }))
                .filter((x) => x.score > 0)
                .sort((a, b) => b.score - a.score)
                .slice(0, limit)
                .map((x) => ({ ...x.row, score: Number((0.4 + Math.min(0.5, x.score)).toFixed(4)) }))
              hits = normalizeItems(scored, { tier, projectKey: ctx.projectKey, sessionId: ctx.sessionId })
            }
          }
          groups[tier] = hits
        } catch (error) {
          groups[tier] = []
          if (error?.status === 0) throw error
        }
      }),
    )
    activity?.record({
      kind: 'recall',
      summary: `manual search across ${tiers.join(', ')}`,
      detail: query.slice(0, 140),
      ok: true,
    })
    return groups
  }

  async function list(scope = {}) {
    assertEnabled()
    const ctx = context(scope)
    let tier = isTier(scope.tier) ? scope.tier : 'personal'
    if (tier === 'project' && !ctx.projectKey) tier = 'personal'
    const limit = clampInteger(scope.limit, 20, 1, 200)
    const offset = clampInteger(scope.offset, 0, 0, 100_000)
    const tagFilter = typeof scope.tag === 'string' ? scope.tag.trim().toLowerCase() : ''
    const matchesTag = (item) => !tagFilter || (Array.isArray(item?.tags) && item.tags.some((t) => String(t).trim().toLowerCase() === tagFilter))

    if (typeof scope.query === 'string' && scope.query.trim()) {
      const groups = await search({ ...scope, tiers: [tier], limit: tagFilter ? Math.max(limit + offset, 100) : limit + offset })
      const all = groups[tier] ?? []
      const tags = tier === 'personal' ? summarizeTags(all) : undefined
      const filtered = tagFilter ? all.filter(matchesTag) : all
      return {
        items: filtered.slice(offset, offset + limit),
        total: filtered.length,
        ...(tier === 'personal' ? { allTotal: all.length, tags } : {}),
        offset,
        limit,
      }
    }
    if (tier !== 'personal' && !ctx.projectKey) {
      return { items: [], total: 0, offset, limit }
    }
    const wantAll = tier === 'personal' || tagFilter !== '' || scope.includeTags === true
    const { items } = await scanUnified(await acquire({ waitMs: LIST_WAIT_FOR_START_MS }), ctx, {
      cap: LIST_SCAN_CAP,
      need: wantAll ? undefined : offset + limit,
      scene: tier === 'personal' ? 'chat' : 'all',
      agentIds: tier === 'personal' ? [PERSONAL_AGENT] : undefined,
      options: optionsOf(scope),
      filter: (item) => matchesTier(item, tier, ctx),
    })
    if (wantAll) {
      const normalized = items.map((raw) => normalizeOne(raw, tier, ctx)).filter(Boolean)
      const tags = summarizeTags(normalized)
      const filtered = tagFilter ? normalized.filter(matchesTag) : normalized
      return {
        items: filtered.slice(offset, offset + limit),
        total: filtered.length,
        allTotal: normalized.length,
        tags,
        offset,
        limit,
      }
    }
    const page = items.slice(offset, offset + limit).map((raw) => normalizeOne(raw, tier, ctx)).filter(Boolean)
    return { items: page, total: items.length, offset, limit }
  }

  async function get(scope = {}) {
    assertEnabled()
    const id = typeof scope.id === 'string' ? scope.id.trim() : ''
    if (!id) throw new MemoryRequestError('id is required', 'id_required')
    const ctx = context(scope)
    const raw = await locate(await acquire(), ctx, id, optionsOf(scope))
    if (!raw) throw new MemoryRequestError('memory not found', 'not_found')
    const tier = scope.tier ?? tierOfItem(raw, { projectKey: ctx.projectKey }) ?? 'personal'
    return { item: normalizeOne(raw, tier, ctx), raw, scene: sceneOf(raw), kind: kindOf(raw) }
  }

  async function add(scope = {}) {
    assertEnabled()
    const content = typeof scope.content === 'string' ? scope.content.trim() : ''
    if (!content) throw new MemoryRequestError('content is required', 'content_required')
    const ctx = context(scope)
    let tier = isTier(scope.tier) ? scope.tier : inferTier(content)
    if (tier === 'project' && !ctx.projectKey) tier = 'personal'
    if (tier !== 'personal' && !ctx.projectKey) throw new MemoryRequestError('project tier needs a project key or cwd', 'project_required')
    if (tier === 'session' && !ctx.sessionId) throw new MemoryRequestError('session tier needs a session id', 'session_required')
    const client = await acquire()
    const result = await client.add(
      { data: [{ role: 'user', content }], ...writeScope(tier, ctx), scene: 'chat' },
      { ...optionsOf(scope), timeoutMs: 240_000 },
    )
    if (result?.success === false) {
      throw new MemoryRequestError(String(result?.agent_error_code ?? result?.error_code ?? 'memory write failed'), 'write_failed')
    }
    countCache.clear()
    activity?.record({ kind: 'capture', tier, summary: `added ${tier} memory`, detail: content.slice(0, 120), ok: true })
    return { added: true, tier, id: String(result?.memory_id ?? '') }
  }

  async function update(scope = {}) {
    assertEnabled()
    const id = typeof scope.id === 'string' ? scope.id.trim() : ''
    const content = typeof scope.content === 'string' ? scope.content.trim() : ''
    if (!id) throw new MemoryRequestError('id is required', 'id_required')
    if (!content) throw new MemoryRequestError('content is required', 'content_required')
    const client = await acquire()
    const ctx = context(scope)
    const raw = await locate(client, ctx, id, optionsOf(scope))
    if (!raw) throw new MemoryRequestError('memory not found', 'not_found')
    const scene = sceneOf(raw)
    if (isProductivityScene(scene) || kindOf(raw) !== 'chat') {
      throw new MemoryRequestError(`only chat memories are editable (got scene '${scene}')`, 'edit_unsupported_for_scene')
    }
    if (!matchesTier(raw, 'personal', ctx)) {
      throw new MemoryRequestError('only personal memories are editable', 'tier_not_editable')
    }
    const result = await client.bridgeUpdate({ memory_id: id, content }, optionsOf(scope))
    countCache.clear()
    activity?.record({ kind: 'update', tier: 'personal', summary: 'updated personal memory', detail: content.slice(0, 120), ok: true })
    return { id, updated: true, result }
  }

  async function remove(scope = {}) {
    assertEnabled()
    const id = typeof scope.id === 'string' ? scope.id.trim() : ''
    const tier = scope.tier
    if (!id) throw new MemoryRequestError('id is required', 'id_required')
    if (!isTier(tier)) throw new MemoryRequestError(`unknown tier ${JSON.stringify(tier)}`, 'unknown_tier')
    const client = await acquire()
    const ctx = context(scope)
    const raw = await locate(client, ctx, id, optionsOf(scope))
    if (!raw) throw new MemoryRequestError('memory not found', 'not_found')
    if (!matchesTier(raw, tier, ctx)) {
      throw new MemoryRequestError('memory does not belong to the requested tier', 'tier_mismatch')
    }
    const scene = sceneOf(raw)
    const payload = { id, kind: kindOf(raw) }
    if (isProductivityScene(scene)) payload.variant = scene
    await client.bridgeDelete(payload, optionsOf(scope))
    countCache.clear()
    activity?.record({ kind: 'delete', tier, summary: `deleted ${tier} memory`, detail: String(raw?.content ?? '').slice(0, 120), ok: true })
    return { deleted: true }
  }

  async function forget(scope = {}) {
    assertEnabled()
    const id = typeof scope.id === 'string' ? scope.id.trim() : ''
    if (!id) throw new MemoryRequestError('id is required', 'id_required')
    const ctx = context(scope)
    const client = await acquire()
    const raw = await locate(client, ctx, id, optionsOf(scope))
    if (!raw) throw new MemoryRequestError('memory not found', 'not_found')
    const scene = sceneOf(raw)
    const payload = { id, kind: kindOf(raw) }
    if (isProductivityScene(scene)) payload.variant = scene
    await client.bridgeDelete(payload, optionsOf(scope))
    countCache.clear()
    const text = String(raw?.content ?? '')
    const store = deps.state?.data
    if (store) {
      if (!Array.isArray(store.forgottenHashes)) store.forgottenHashes = []
      const hash = contentHash(text)
      if (!store.forgottenHashes.includes(hash)) store.forgottenHashes.push(hash)
      if (store.forgottenHashes.length > 1000) store.forgottenHashes.splice(0, store.forgottenHashes.length - 1000)
      deps.state.save?.()
    }
    activity?.record({ kind: 'delete', tier: tierOfItem(raw, ctx) ?? 'session', summary: 'forgot memory permanently', detail: text.slice(0, 120), ok: true })
    return { forgotten: true, content: text.slice(0, 160) }
  }

  async function history(scope = {}) {
    assertEnabled()
    const id = typeof scope.id === 'string' ? scope.id.trim() : ''
    if (!id) throw new MemoryRequestError('id is required', 'id_required')
    const client = await acquire()
    const response = await client.bridgeHistory({ memory_id: id }, optionsOf(scope))
    const events = Array.isArray(response?.events) ? response.events : []
    return {
      id,
      events: events.map((event) => ({
        at: Number(event?.timestamp ?? event?.at ?? 0) || 0,
        kind: String(event?.event ?? event?.kind ?? ''),
        before: String(event?.old_memory ?? '').slice(0, 400),
        after: String(event?.new_memory ?? '').slice(0, 400),
      })),
    }
  }

  async function counts(scope = {}) {
    assertEnabled()
    const ctx = context(scope)
    const cacheKey = `${ctx.user}|${ctx.projectKey}|${ctx.sessionId}`
    const cached = countCache.get(cacheKey)
    if (cached && Date.now() - cached.at < COUNT_CACHE_MS) return { ...cached.value }
    const result = { personal: 0, project: 0, session: 0 }
    try {
      const { items } = await scanUnified(await acquire({ waitMs: LIST_WAIT_FOR_START_MS }), ctx, {
        cap: COUNT_SCAN_CAP,
        options: optionsOf(scope),
      })
      for (const item of items) {
        for (const tier of ['personal', 'project', 'session']) {
          if (matchesTier(item, tier, ctx)) {
            result[tier] += 1
            break
          }
        }
      }
      setCountCache(cacheKey, result)
    } catch {
      return result
    }
    return result
  }

  async function scanAllForTier(client, ctx, tier, options) {
    const { items, scanned } = await scanUnified(client, ctx, {
      cap: FULL_SCAN_CAP,
      scene: tier === 'personal' ? 'chat' : 'all',
      agentIds: tier === 'personal' ? [PERSONAL_AGENT] : undefined,
      options,
      filter: (item) => matchesTier(item, tier, ctx),
    })
    return {
      items: items.map((raw) => normalizeOne(raw, tier, ctx)).filter(Boolean),
      truncated: scanned >= FULL_SCAN_CAP,
    }
  }

  async function duplicates(scope = {}) {
    assertEnabled()
    const ctx = context(scope)
    const client = await acquire()
    const tiers = normalizeTierList(scope.tier ? [scope.tier] : scope.tiers, ['personal', 'project', 'session'])
    const groups = []
    let truncated = false
    for (const tier of tiers) {
      if (tier !== 'personal' && !ctx.projectKey) continue
      if (tier === 'session' && !ctx.sessionId) continue
      let scanned
      try {
        scanned = await scanAllForTier(client, ctx, tier, optionsOf(scope))
      } catch {
        continue
      }
      if (scanned.truncated) truncated = true
      const byHash = new Map()
      for (const item of scanned.items) {
        const hash = contentHash(item.content)
        if (!byHash.has(hash)) byHash.set(hash, [])
        byHash.get(hash).push({ id: item.id, content: String(item.content ?? '').slice(0, 200), createdAt: item.createdAt ?? 0 })
      }
      for (const [hash, items] of byHash) {
        if (items.length < 2) continue
        items.sort((a, b) => b.createdAt - a.createdAt)
        groups.push({ tier, hash, keep: items[0].id, drop: items.slice(1).map((i) => i.id), count: items.length, preview: items[0].content.slice(0, 120) })
      }
    }
    return { groups, total: groups.reduce((sum, g) => sum + g.drop.length, 0), truncated }
  }

  async function merge(scope = {}) {
    assertEnabled()
    const tier = scope.tier
    if (!isTier(tier)) throw new MemoryRequestError('tier is required', 'tier_required')
    const drop = Array.isArray(scope.drop) ? scope.drop.map(String).filter(Boolean) : []
    const keep = typeof scope.keep === 'string' ? scope.keep : ''
    if (drop.length === 0) throw new MemoryRequestError('drop is required', 'drop_required')
    if (keep && drop.includes(keep)) throw new MemoryRequestError('keep cannot be dropped', 'keep_dropped')
    const client = await acquire()
    const ctx = context(scope)
    let merged = 0
    for (const id of drop) {
      const raw = await locate(client, ctx, id, optionsOf(scope))
      if (!raw) continue
      // Enforce strict tier ownership check before deleting
      if (!matchesTier(raw, tier, ctx)) {
        throw new MemoryRequestError(`memory ${id} does not belong to tier ${tier}`, 'tier_mismatch')
      }
      const scene = sceneOf(raw)
      const payload = { id, kind: kindOf(raw) }
      if (isProductivityScene(scene)) payload.variant = scene
      await client.bridgeDelete(payload, optionsOf(scope))
      merged += 1
    }
    countCache.clear()
    activity?.record({ kind: 'delete', tier, summary: `merged ${merged} duplicate memories`, detail: keep ? `kept ${keep}` : '', ok: true })
    return { merged, kept: keep }
  }

  async function purge(scope = {}) {
    assertEnabled()
    if (scope.confirm !== 'PURGE') throw new MemoryRequestError('confirm PURGE is required', 'confirm_required')
    const ctx = context(scope)
    const client = await acquire()
    const rows = []
    for (const tier of ['personal', 'project', 'session']) {
      if (tier !== 'personal' && !ctx.projectKey) continue
      if (tier === 'session' && !ctx.sessionId) continue
      const scanned = await scanAllForTier(client, ctx, tier, optionsOf(scope))
      for (const item of scanned.items) rows.push({ tier, id: item.id, content: item.content })
    }
    if (rows.length === 0) return { purged: 0, archived: 0 }
    const dir = archiveDir(env)
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `purge-${Date.now()}.jsonl`)
    appendFileSync(file, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`)
    let purged = 0
    for (const row of rows) {
      try {
        const raw = await locate(client, ctx, row.id, optionsOf(scope))
        if (!raw) continue
        const payload = { id: row.id, kind: kindOf(raw) }
        const scene = sceneOf(raw)
        if (isProductivityScene(scene)) payload.variant = scene
        await client.bridgeDelete(payload, optionsOf(scope))
        purged += 1
      } catch {}
    }
    countCache.clear()
    activity?.record({ kind: 'delete', tier: 'personal', summary: `purged ${purged} memories`, detail: file, ok: true })
    return { purged, archived: rows.length, archive: file }
  }

  async function profile(scope = {}) {
    assertEnabled()
    const client = await acquire()
    const ctx = context(scope)
    return client.bridgeProfile({ user_id: ctx.user }, optionsOf(scope))
  }

  async function exportMemories(scope = {}) {
    assertEnabled()
    const client = await acquire()
    const ctx = context(scope)
    return client.bridgeExportMemories({ user_id: ctx.user, include_embeddings: scope.includeEmbeddings !== false }, optionsOf(scope))
  }

  async function importMemories(scope = {}) {
    assertEnabled()
    const client = await acquire()
    const ctx = context(scope)
    const nodes = Array.isArray(scope.nodes) ? scope.nodes : []
    const result = await client.bridgeImportMemories(
      { user_id: ctx.user, nodes, require_empty: scope.requireEmpty !== false },
      optionsOf(scope),
    )
    countCache.clear()
    return result
  }

  async function finalizeSession(scope = {}) {
    assertEnabled()
    const client = await acquire()
    const ctx = context(scope)
    if (!ctx.sessionId) throw new MemoryRequestError('sessionId is required', 'session_required')
    return client.bridgeFinalize(
      {
        user_id: ctx.user,
        session_id: ctx.sessionId,
        ...(ctx.projectKey ? { agent_id: projectAgentId(ctx.projectKey) } : {}),
        ...(settings()?.language && settings().language !== 'auto' ? { language: settings().language } : {}),
      },
      optionsOf(scope),
    )
  }

  return {
    search,
    list,
    get,
    add,
    update,
    remove,
    forget,
    history,
    counts,
    duplicates,
    merge,
    purge,
    profile,
    exportMemories,
    importMemories,
    finalizeSession,
    context,
  }
}
