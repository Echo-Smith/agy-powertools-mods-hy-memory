import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { renderSidecarHtml } from '../sidecars/memory/ui.mjs'

const ROOT = join(fileURLToPath(new URL('..', import.meta.url)))

const ALLOWED_PLUGIN_JSON_KEYS = new Set([
  'name',
  'displayName',
  'version',
  'author',
  'description',
  'homepage',
  'repository',
  'logo',
  'suggestedPrompts',
  'disabled',
])

test('plugin.json complies with Antigravity & Agy Powertools Companion guidelines', () => {
  const path = join(ROOT, 'plugin.json')
  const stat = statSync(path)
  assert.ok(stat.size <= 32 * 1024, 'plugin.json must be <= 32 KiB')
  const manifest = JSON.parse(readFileSync(path, 'utf8'))

  assert.match(
    manifest.name,
    /^agy-powertools-mods-[a-z0-9][a-z0-9-]{0,47}$/,
    'name must follow agy-powertools-mods-<slug> convention',
  )
  for (const key of Object.keys(manifest)) {
    assert.ok(ALLOWED_PLUGIN_JSON_KEYS.has(key), `unexpected top-level field in plugin.json: ${key}`)
  }
  assert.ok(typeof manifest.description === 'string' && manifest.description.length > 20)
  assert.ok(existsSync(join(ROOT, manifest.logo)), 'logo asset must exist')
  assert.ok(Array.isArray(manifest.suggestedPrompts) && manifest.suggestedPrompts.length === 3)
})

test('hooks.json, mcp_config.json, and sidecar.json are valid and properly placed', () => {
  const hooks = JSON.parse(readFileSync(join(ROOT, 'hooks.json'), 'utf8'))
  assert.ok(hooks['hy-memory-lifecycle'])
  assert.ok(Array.isArray(hooks['hy-memory-lifecycle'].PreInvocation))
  assert.ok(Array.isArray(hooks['hy-memory-lifecycle'].Stop))

  const mcp = JSON.parse(readFileSync(join(ROOT, 'mcp_config.json'), 'utf8'))
  assert.ok(mcp.mcpServers['hy-memory'])
  assert.equal(mcp.mcpServers['hy-memory'].command, 'node')

  const sidecar = JSON.parse(readFileSync(join(ROOT, 'sidecars/memory/sidecar.json'), 'utf8'))
  assert.equal(sidecar.has_web_ui, true)
  assert.ok(Array.isArray(sidecar.ui_config?.views) && sidecar.ui_config.views.length === 1)
})

test('sidecar Web UI obeys COMPANION_PLUGINS.md security and DOM isolation rules', () => {
  const html = renderSidecarHtml({ version: '0.1.0', token: 'test-token' })
  assert.ok(html.includes('data-agy-ext-root="agy-powertools-mods-hy-memory"'))
  assert.ok(html.includes('.ptmod-hy-memory-root'))
  assert.ok(html.includes('var(--background'))
  assert.ok(!/\binnerHTML\b|\bouterHTML\b|\binsertAdjacentHTML\b|\beval\s*\(/.test(html), 'must never use innerHTML/outerHTML/insertAdjacentHTML/eval')
})

test('rules/AGENTS.md has no frontmatter and skills/hy-memory/SKILL.md has valid frontmatter', () => {
  const rules = readFileSync(join(ROOT, 'rules/AGENTS.md'), 'utf8')
  assert.ok(!rules.startsWith('---'), 'plugin rules/AGENTS.md must be plain markdown without frontmatter')
  assert.ok(rules.includes('hy_memory_'))

  const skill = readFileSync(join(ROOT, 'skills/hy-memory/SKILL.md'), 'utf8')
  assert.ok(skill.startsWith('---\n'), 'SKILL.md must start with YAML frontmatter')
  assert.ok(skill.includes('name: hy-memory'))
})
