#!/usr/bin/env node
/**
 * Zero-dependency stdio MCP server for agy-powertools-mods-hy-memory.
 *
 * Exposes 8 prefixed tools (`hy_memory_*`) that delegate to the shared local
 * Hy-Memory sidecar daemon. Prefixed naming guarantees zero conflict with
 * Antigravity's built-in memory / Knowledge Items system.
 */
import { createInterface } from 'node:readline'
import { callDaemon } from '../lib/daemon.mjs'

const SERVER_INFO = {
  name: 'agy-powertools-mods-hy-memory',
  version: '0.1.0',
}

export const TOOLS = [
  {
    name: 'hy_memory_search',
    description:
      'Search external three-tier Hy-Memory (personal, current project, current session). '
      + 'Complements Antigravity built-in memory for cross-session preferences, conventions, and decisions.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Natural-language search query.' },
        tiers: {
          type: 'array',
          items: { type: 'string', enum: ['personal', 'project', 'session'] },
          description: 'Tiers to search; defaults to all three.',
        },
        cwd: { type: 'string', description: 'Optional workspace root path to scope project tier.' },
        sessionId: { type: 'string', description: 'Optional conversation/session ID to scope session tier.' },
        allProjects: { type: 'boolean', description: 'Search across all known projects instead of only the current one.' },
        brief: { type: 'boolean', description: 'Progressive disclosure mode: return compact 1-line summaries with IDs for on-demand expansion via hy_memory_get.' },
        limit: { type: 'integer', description: 'Max hits per tier (1-30, default 10).' },
      },
      required: ['query'],
    },
  },
  {
    name: 'hy_memory_add',
    description:
      'Store a durable memory in external Hy-Memory. Tier is auto-inferred from content '
      + '(user preferences -> personal; repo paths/commands/conventions -> project) unless specified.',
    inputSchema: {
      type: 'object',
      properties: {
        content: { type: 'string', description: 'Self-contained statement to remember.' },
        tier: { type: 'string', enum: ['personal', 'project', 'session'], description: 'Optional explicit tier override.' },
        cwd: { type: 'string', description: 'Workspace root path (required for project/session tiers).' },
        sessionId: { type: 'string', description: 'Conversation/session ID (required for session tier).' },
      },
      required: ['content'],
    },
  },
  {
    name: 'hy_memory_list',
    description: 'List memories stored in one Hy-Memory tier (personal, project, or session), newest first.',
    inputSchema: {
      type: 'object',
      properties: {
        tier: { type: 'string', enum: ['personal', 'project', 'session'], description: 'Defaults to personal.' },
        query: { type: 'string', description: 'Optional semantic search filter.' },
        tag: { type: 'string', description: 'Optional tag filter.' },
        cwd: { type: 'string', description: 'Workspace root path for project/session tiers.' },
        sessionId: { type: 'string', description: 'Optional session ID filter.' },
        brief: { type: 'boolean', description: 'Progressive disclosure mode: return compact 1-line summaries with IDs.' },
        limit: { type: 'integer', description: 'Page size (1-200, default 20).' },
        offset: { type: 'integer', description: 'Page offset (default 0).' },
      },
    },
  },
  {
    name: 'hy_memory_get',
    description: 'Read a single Hy-Memory record by its ID.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Memory ID returned by hy_memory_search or hy_memory_list.' },
        cwd: { type: 'string', description: 'Optional workspace root path for tier attribution.' },
        sessionId: { type: 'string', description: 'Optional session ID for tier attribution.' },
      },
      required: ['id'],
    },
  },
  {
    name: 'hy_memory_update',
    description: 'Edit a personal Hy-Memory record in place (preserves ID and change history).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'ID of the personal memory to update.' },
        content: { type: 'string', description: 'Complete replacement text.' },
      },
      required: ['id', 'content'],
    },
  },
  {
    name: 'hy_memory_delete',
    description: 'Delete a project or session memory from Hy-Memory.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Memory ID to delete.' },
        tier: { type: 'string', enum: ['project', 'session'], description: 'Tier the memory belongs to.' },
        cwd: { type: 'string', description: 'Workspace root path for the project/session memory.' },
      },
      required: ['id', 'tier'],
    },
  },
  {
    name: 'hy_memory_forget',
    description:
      'Permanently delete a Hy-Memory record and record its SHA-256 content hash so future automatic capture cannot reintroduce it.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Memory ID to forget permanently.' },
        cwd: { type: 'string', description: 'Optional workspace root path.' },
        sessionId: { type: 'string', description: 'Optional session ID.' },
      },
      required: ['id'],
    },
  },
  {
    name: 'hy_memory_stats',
    description: 'Inspect Hy-Memory engine status, 3-tier memory counts, and 7-day recall/write usage.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string', description: 'Optional workspace root path for project counts.' },
        sessionId: { type: 'string', description: 'Optional session ID for session counts.' },
      },
    },
  },
  {
    name: 'hy_memory_profile',
    description: 'Read the assembled user profile (L0 basic facts + identity layer) from external Hy-Memory.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
]

function formatItems(items, { brief = false } = {}) {
  return items
    .map((item, i) => {
      const raw = String(item.content ?? '').replace(/\s+/g, ' ').trim()
      const text = brief && raw.length > 96 ? `${raw.slice(0, 95)}…` : raw
      return `${i + 1}. [${item.tier}${item.id ? ` #${item.id}` : ''}] ${text}`
    })
    .join('\n')
}

export async function executeToolCall(name, args = {}, { callDaemonFn = callDaemon } = {}) {
  const cwd = typeof args.cwd === 'string' && args.cwd.trim() ? args.cwd.trim() : process.cwd()
  const scope = { ...args, cwd }

  const requireOk = (res) => {
    if (!res.ok) {
      if (res.error === 'daemon_not_running' || res.status === 0) {
        throw new Error(
          'Hy-Memory sidecar daemon is not running. Enable the "Hy-Memory for Antigravity" plugin and open its Hy-Memory side pane to start the engine.',
        )
      }
      throw new Error(res.data?.error || res.error || `daemon request failed (${res.status})`)
    }
    return res.data
  }

  switch (name) {
    case 'hy_memory_search': {
      const data = requireOk(await callDaemonFn('POST', '/api/memory/search', scope, { timeoutMs: 45_000 }))
      const groups = data.groups ?? {}
      const brief = args.brief === true
      const sections = []
      for (const tier of ['personal', 'project', 'session']) {
        const items = groups[tier] ?? []
        if (items.length > 0) sections.push(`## ${tier}\n${formatItems(items, { brief })}`)
      }
      if (sections.length === 0) return 'No Hy-Memory entries matched that query.'
      const hint = brief ? '\n\n(Brief mode: call hy_memory_get({ id }) to inspect full content.)' : ''
      return `${sections.join('\n\n')}${hint}`
    }
    case 'hy_memory_add': {
      const data = requireOk(await callDaemonFn('POST', '/api/memory/add', scope, { timeoutMs: 60_000 }))
      return `Stored in Hy-Memory (${data.tier} tier${data.id ? `, id: ${data.id}` : ''}).`
    }
    case 'hy_memory_list': {
      const data = requireOk(await callDaemonFn('POST', '/api/memory/list', scope, { timeoutMs: 30_000 }))
      const items = data.items ?? []
      const brief = args.brief === true
      if (items.length === 0) return `No ${args.tier ?? 'personal'} memories in Hy-Memory.`
      return `${data.total ?? items.length} ${args.tier ?? 'personal'} memories (offset ${data.offset ?? 0}, showing ${items.length}):\n${formatItems(items, { brief })}`
    }
    case 'hy_memory_get': {
      const data = requireOk(await callDaemonFn('POST', '/api/memory/get', scope, { timeoutMs: 20_000 }))
      const item = data.item
      if (!item) return `No Hy-Memory entry with id ${args.id}.`
      return `id: ${item.id}\ntier: ${item.tier}\nlayer: ${item.layer}\nstatus: ${item.status}\n\n${item.content}`
    }
    case 'hy_memory_update': {
      requireOk(await callDaemonFn('POST', '/api/memory/update', scope, { timeoutMs: 30_000 }))
      return `Updated personal Hy-Memory entry ${args.id}.`
    }
    case 'hy_memory_delete': {
      requireOk(await callDaemonFn('POST', '/api/memory/delete', scope, { timeoutMs: 20_000 }))
      return `Deleted ${args.tier} Hy-Memory entry ${args.id}.`
    }
    case 'hy_memory_forget': {
      const data = requireOk(await callDaemonFn('POST', '/api/memory/forget', scope, { timeoutMs: 30_000 }))
      return `Permanently forgotten from Hy-Memory: ${data.content || args.id}`
    }
    case 'hy_memory_stats': {
      const status = requireOk(await callDaemonFn('GET', '/api/status', undefined, { timeoutMs: 10_000 }))
      let counts = { personal: 0, project: 0, session: 0 }
      try {
        const c = await callDaemonFn('POST', '/api/memory/counts', scope, { timeoutMs: 10_000 })
        if (c.ok && c.data?.counts) counts = c.data.counts
      } catch {}
      return [
        `Hy-Memory Status: ${status.sidecar?.state || 'idle'} (enabled: ${status.enabled})`,
        `Mode: ${status.model?.mode || 'lite'} | Model: ${status.model?.model || 'none'}`,
        `Counts — personal: ${counts.personal}, project: ${counts.project}, session: ${counts.session}`,
        `Recalls: ${status.usage?.recall?.turns ?? 0} turns (${status.usage?.recall?.items ?? 0} items, ~${status.usage?.recall?.tokens ?? 0} tokens)`,
        `Writes: ${status.usage?.write?.writes ?? 0} batches (${status.usage?.write?.total ?? 0} tokens)`,
        `Storage: ${status.storagePath}`,
      ].join('\n')
    }
    case 'hy_memory_profile': {
      const data = requireOk(await callDaemonFn('POST', '/api/memory/profile', scope, { timeoutMs: 20_000 }))
      const profile = data.profile ?? {}
      return typeof profile === 'string' ? profile : JSON.stringify(profile, null, 2)
    }
    default:
      throw new Error(`Unknown tool: ${name}`)
  }
}

export async function handleRpcRequest(msg, { callDaemonFn = callDaemon } = {}) {
  const { id, method, params } = msg
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: params?.protocolVersion || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      },
    }
  }
  if (method === 'notifications/initialized') {
    return null
  }
  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} }
  }
  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: TOOLS } }
  }
  if (method === 'tools/call') {
    const toolName = params?.name
    const toolArgs = params?.arguments ?? {}
    try {
      const text = await executeToolCall(toolName, toolArgs, { callDaemonFn })
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text }],
          isError: false,
        },
      }
    } catch (error) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: String(error?.message ?? error) }],
          isError: true,
        },
      }
    }
  }
  if (id !== undefined) {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    }
  }
  return null
}

function startStdioServer() {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
  let inFlight = 0
  const MAX_IN_FLIGHT = 8
  rl.on('line', (line) => {
    const trimmed = line.trim()
    if (!trimmed) return
    let msg
    try {
      msg = JSON.parse(trimmed)
    } catch {
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`)
      return
    }
    if (inFlight >= MAX_IN_FLIGHT) {
      if (msg?.id !== undefined) {
        process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'Too many concurrent requests' } })}\n`)
      }
      return
    }
    inFlight += 1
    void handleRpcRequest(msg)
      .then((response) => {
        if (response) process.stdout.write(`${JSON.stringify(response)}\n`)
      })
      .finally(() => {
        inFlight -= 1
      })
  })
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())
if (isMain) {
  startStdioServer()
}
