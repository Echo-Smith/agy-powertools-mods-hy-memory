/**
 * Three-tier namespace mapping between Antigravity workspaces/conversations
 * and Tencent Hy-Memory scopes (personal / project / session).
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { basename, join } from 'node:path'

export const DEFAULT_USER = 'agy'
export const PERSONAL_AGENT = 'personal'
export const PROJECT_SESSION = 'project'
export const TIERS = Object.freeze(['personal', 'project', 'session'])

const FILE_EDIT_TOOLS = new Set([
  'edit', 'write', 'str_replace', 'apply_patch', 'multi_edit', 'notebook_edit',
  'write_file', 'edit_file', 'create_file', 'delete_file', 'move_file',
  'replace_file_content', 'multi_replace_file_content', 'write_to_file',
])

const SHELL_TOOLS = new Set(['bash', 'shell', 'exec', 'terminal', 'run_command', 'shell_command', 'powershell'])

const CODING_COMMAND = new RegExp(
  '(?:^|[\\s;&|(`])(?:git|gh|cargo|rustc|pnpm|npm|npx|yarn|bun|node|deno|python3?|pip|uv|pytest|vitest|jest|mocha'
  + '|make|cmake|go|docker|kubectl|terraform|tsc|eslint|biome|vite|webpack|rollup|gradle|mvn|dotnet|swift|xcodebuild'
  + '|test|build|lint|typecheck)(?=$|[\\s;&|)`])',
  'i',
)

export function projectKey(cwd) {
  const value = typeof cwd === 'string' ? cwd.trim() : ''
  if (!value) return ''
  return createHash('sha1').update(value).digest('hex').slice(0, 12)
}

export function projectAgentId(key) {
  return typeof key === 'string' && key ? `project:${key}` : ''
}

export function projectTitleForPath(path) {
  if (typeof path !== 'string' || !path) return ''
  const name = basename(path)
  return name || path
}

export function resolveUser(settings) {
  const configured = settings?.user
  return typeof configured === 'string' && configured.trim() ? configured.trim() : DEFAULT_USER
}

export function isTier(value) {
  return TIERS.includes(value)
}

function requireProjectKey(scope) {
  if (!scope.projectKey) throw new Error('project tier needs a project key')
  return scope.projectKey
}

export function tierScope(tier, scope = {}) {
  const user = resolveUser(scope.settings)
  const key = scope.projectKey
  switch (tier) {
    case 'personal':
      return { user_ids: [user], agent_ids: [PERSONAL_AGENT] }
    case 'project':
      return { user_ids: [user], agent_ids: [projectAgentId(key), key].filter(Boolean), session_ids: [PROJECT_SESSION] }
    case 'session':
      return { user_ids: [user], agent_ids: [projectAgentId(key)].filter(Boolean), session_ids: [scope.sessionId].filter(Boolean) }
    default:
      throw new Error(`unknown memory tier ${JSON.stringify(tier)}`)
  }
}

export function writeScope(tier, scope = {}) {
  const user = resolveUser(scope.settings)
  switch (tier) {
    case 'personal':
      return { user_id: user, agent_id: PERSONAL_AGENT, session_id: PERSONAL_AGENT }
    case 'project':
      return { user_id: user, agent_id: projectAgentId(requireProjectKey(scope)), session_id: PROJECT_SESSION }
    case 'session':
      return {
        user_id: user,
        agent_id: projectAgentId(requireProjectKey(scope)),
        session_id: scope.sessionId || '',
      }
    default:
      throw new Error(`unknown memory tier ${JSON.stringify(tier)}`)
  }
}

export function recallPlan(scope = {}) {
  const user = resolveUser(scope.settings)
  const key = scope.projectKey
  const sessionId = typeof scope.sessionId === 'string' ? scope.sessionId.trim() : ''
  const plan = [
    { tier: 'personal', params: { user_ids: [user], agent_ids: [PERSONAL_AGENT] } },
  ]
  if (key) {
    // hy-memory==2.0.17 chat search returns zero hits when `session_ids` is passed,
    // so query by project agent and narrow to project/session host-side.
    plan.push({
      tier: 'project',
      params: { user_ids: [user], agent_ids: [projectAgentId(key), key] },
    })
    if (sessionId) {
      plan.push({
        tier: 'session',
        params: { user_ids: [user], agent_ids: [projectAgentId(key)] },
      })
    }
  }
  const enabled = scope.tiers ?? scope.settings?.tiers ?? {}
  return plan.filter((entry) => enabled[entry.tier] !== false)
}

export function classifyTool(name, args) {
  if (typeof name !== 'string' || !name) return null
  if (FILE_EDIT_TOOLS.has(name)) return 'coding'
  if (SHELL_TOOLS.has(name)) {
    const command = typeof args === 'string'
      ? args
      : typeof args?.CommandLine === 'string'
        ? args.CommandLine
        : typeof args?.command === 'string'
          ? args.command
          : typeof args?.cmd === 'string'
            ? args.cmd
            : ''
    return CODING_COMMAND.test(command) ? 'coding' : 'working'
  }
  return 'working'
}

export function pickScene(tools = []) {
  let seen = false
  let coding = false
  for (const tool of tools) {
    const kind = classifyTool(tool?.name, tool?.args)
    if (kind === null) continue
    seen = true
    if (kind === 'coding') {
      coding = true
      break
    }
  }
  if (coding) return 'coding'
  return seen ? 'working' : 'chat'
}

function toMillis(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value < 1e12 ? Math.round(value * 1000) : Math.round(value)
  }
  if (typeof value === 'string' && value) {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
    const numeric = Number(value)
    if (Number.isFinite(numeric) && numeric > 0) return toMillis(numeric)
  }
  return 0
}

function scoreOf(raw) {
  const value = raw?.score ?? raw?.lane_score
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function parseTags(raw) {
  if (Array.isArray(raw)) return raw.map((tag) => String(tag ?? '').trim()).filter(Boolean)
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed)
        if (Array.isArray(parsed)) return parsed.map((tag) => String(tag ?? '').trim()).filter(Boolean)
      } catch {}
    }
    if (trimmed) return trimmed.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean)
  }
  return []
}

export function normalizeItem(raw, context = {}) {
  const tier = context.tier ?? 'personal'
  const id = String(raw?.memory_id ?? raw?.id ?? raw?.node_id ?? '')
  const score = scoreOf(raw)
  const item = {
    id,
    content: String(raw?.content ?? raw?.text ?? ''),
    tier,
    layer: String(raw?.layer ?? ''),
    status: String(raw?.status ?? 'active'),
    tags: parseTags(raw?.tags),
    createdAt: toMillis(raw?.gmt_created ?? raw?.created_at ?? raw?.memory_at ?? raw?.createdAt),
    updatedAt: toMillis(raw?.gmt_modified ?? raw?.updated_at ?? raw?.gmt_created ?? raw?.created_at ?? raw?.updatedAt ?? raw?.createdAt),
  }
  if (score !== undefined) item.score = score
  if (tier !== 'personal' && context.projectKey) item.projectKey = context.projectKey
  const ownSession = String(raw?.session_id ?? '')
  if (tier === 'session') {
    const sessionId = ownSession || context.sessionId || ''
    if (sessionId) item.sessionId = sessionId
  }
  return item
}

export function normalizeItems(raws, context = {}) {
  const list = Array.isArray(raws) ? raws : []
  const out = []
  const seenIds = new Set()
  const seenContent = new Set()
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue
    const item = normalizeItem(raw, context)
    const contentKey = item.content.trim().toLowerCase()
    if (!item.id && !contentKey) continue
    if (item.id && seenIds.has(item.id)) continue
    if (contentKey && seenContent.has(contentKey)) continue
    if (item.id) seenIds.add(item.id)
    if (contentKey) seenContent.add(contentKey)
    out.push(item)
  }
  return out
}

export function tierOfItem(raw, context = {}) {
  const agent = String(raw?.agent_id ?? '')
  const session = String(raw?.session_id ?? '')
  if (agent === PERSONAL_AGENT) return 'personal'
  if (context.projectKey) {
    const expected = projectAgentId(context.projectKey)
    if (agent === expected) return session && session !== PROJECT_SESSION ? 'session' : 'project'
  }
  return null
}

export function workspaceIdFor(cwd) {
  if (typeof cwd !== 'string' || !cwd) return ''
  try {
    const config = readFileSync(join(cwd, '.git', 'config'), 'utf8')
    const match = /\[remote "origin"\][^[]*?url\s*=\s*(.+)/.exec(config)
    if (match && match[1]) return match[1].trim()
  } catch {}
  return `path:${cwd}`
}

const PERSONAL_SIGNALS = /(?:我|本人|自己).{0,6}(?:喜欢|偏好|习惯|希望|要求|讨厌|不喜欢|想要|常用)|\b(?:my|I)\b.{0,12}(?:prefer|like|always|never|hate)|偏好|习惯上|个人口味/i
const PROJECT_SIGNALS = /(?:仓库|项目|目录|路径|文件|模块|接口|端口|配置|依赖|版本|脚本|命令|构建|测试|部署|约定|规范|流程|数据库|服务)|\b(?:repo|repository|project|package|build|test|deploy|config|port|endpoint|schema|migration)\b|(?:^|\s)(?:pnpm|npm|yarn|bun|git|docker|kubectl|cargo|pytest|vitest|jest)\b|`[^`]+`|\/[\w.-]+\/|\.[a-z]{2,4}\b/i

export function inferTier(content) {
  const text = typeof content === 'string' ? content : ''
  if (!text.trim()) return 'personal'
  const personal = PERSONAL_SIGNALS.test(text)
  const project = PROJECT_SIGNALS.test(text)
  if (personal && !project) return 'personal'
  if (project && !personal) return 'project'
  return project ? 'project' : 'personal'
}

export function contentHash(content) {
  return createHash('sha256').update(String(content ?? '').replace(/\s+/g, ' ').trim().toLowerCase()).digest('hex')
}

export function projectKeysFromRows(rows) {
  const keys = new Set()
  for (const row of Array.isArray(rows) ? rows : []) {
    const agent = String(row?.agent_id ?? '')
    if (agent.startsWith('project:') && agent.length > 'project:'.length) keys.add(agent.slice('project:'.length))
  }
  return [...keys]
}
