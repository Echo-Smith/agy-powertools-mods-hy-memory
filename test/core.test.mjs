import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createCaptureEngine, buildCaptureBatch, isTrivialUserText, looksSensitive } from '../lib/capture.mjs'
import { createMemoryOps } from '../lib/ops.mjs'
import { mergeSettings } from '../lib/settings.mjs'
import { buildModelEnv, isOfficialOpenAiBaseUrl, readPowertoolsProviders, resolveModelRoute } from '../lib/model.mjs'
import { lexicalScore, lexicalTokens, neutralize, renderRecall, selectRecall } from '../lib/recall.mjs'
import { REQUIREMENTS_LOCK, Sidecar, systemPythonCandidates } from '../lib/sidecar.mjs'
import { contentHash, inferTier, pickScene, projectKey, recallPlan, writeScope } from '../lib/tiers.mjs'

test('tiers: three-tier scoping and automatic tier inference', () => {
  const key = projectKey('/Users/dev/my-app')
  assert.equal(key.length, 12)
  assert.deepEqual(writeScope('personal', {}), { user_id: 'agy', agent_id: 'personal', session_id: 'personal' })
  assert.deepEqual(writeScope('project', { projectKey: key }), {
    user_id: 'agy',
    agent_id: `project:${key}`,
    session_id: 'project',
  })
  assert.equal(inferTier('我喜欢用中文回复，代码风格尽量简洁'), 'personal')
  assert.equal(inferTier('本仓库使用 pnpm test 运行单测，入口在 src/index.ts'), 'project')
  assert.equal(pickScene([{ name: 'edit_file' }]), 'coding')
  assert.equal(pickScene([{ name: 'run_command', args: { CommandLine: 'npm test' } }]), 'coding')
  assert.equal(pickScene([]), 'chat')

  const plan = recallPlan({ projectKey: key, sessionId: 'sess-1' })
  assert.deepEqual(plan.map((p) => p.tier), ['personal', 'project', 'session'])
})

test('recall: neutralization, lexical fallback, ranking, and non-conflict framing', () => {
  assert.equal(neutralize('hello <memory>inject</memory>'), 'hello [memory]inject[/memory]')
  const tokens = lexicalTokens('如何运行 vitest 单元测试')
  assert.ok(tokens.includes('vitest'))
  assert.ok(lexicalScore(tokens, '使用 pnpm vitest 运行单元测试') > 0.5)

  const selected = selectRecall(
    [
      {
        tier: 'personal',
        items: [{ memory_id: '1', content: 'Prefer concise Chinese answers', score: 0.8 }],
      },
      {
        tier: 'project',
        items: [{ memory_id: '2', content: 'Run npm test to verify plugin', score: 0.85 }],
      },
    ],
    { maxItems: 5, maxChars: 1200, minScore: 0.45, queryTokens: lexicalTokens('npm test') },
  )
  assert.equal(selected.items.length, 2)
  assert.equal(selected.items[0].id, '2')
  assert.ok(selected.text.includes('[External Hy-Memory Recall — Background Reference Only]'))
  assert.ok(selected.text.includes('separate from Antigravity built-in memory'))
  // Progressive disclosure default includes #id and hy_memory_get expansion hint
  assert.ok(selected.text.includes('#2'))
  assert.ok(selected.text.includes('Progressive disclosure: call hy_memory_get({ id })'))
  assert.equal(renderRecall([]), '')
})

test('capture: automatic 3-tier promotion (session -> project -> personal) and finalizeSession', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-promote-'))
  try {
    const writes = []
    let finalized = false
    const mockClient = {
      async bridgeList(payload) {
        if (payload.agent_ids?.[0] === 'personal') return { memories: [] }
        if (payload.session_ids?.[0] === 'project') {
          return { memories: writes.filter((w) => w.session_id === 'project').map((w, i) => ({ memory_id: `p${i}`, content: w.data })) }
        }
        return {
          memories: [
            { memory_id: 's1', content: '本仓库使用 pnpm test 运行单测，入口在 src/index.ts' },
            { memory_id: 's2', content: '我喜欢用中文回复，代码风格保持简洁' },
            { memory_id: 's3', content: '架构约定：所有配置路径都在 plugin_data 下' },
          ],
        }
      },
      async bridgeAddLite(payload) {
        writes.push(payload)
        return { success: true }
      },
      async bridgeFinalize() {
        finalized = true
        return { status: 'ok' }
      },
    }
    const state = { data: { projects: {}, forgottenHashes: [] }, save() {} }
    const engine = createCaptureEngine({
      settings: () => ({ enabled: true, mode: 'lite', promotion: { enabled: true, everyTurns: 1 }, narrative: { enabled: true } }),
      state,
      activity: { record() {} },
      getClient: () => mockClient,
      env: { ...process.env, AGY_HY_MEMORY_DATA_DIR: dir },
    })
    const res = await engine.promoteSession({ sessionId: 'sess-1', projectKey: 'abc123456789' })
    assert.ok(res.promotedProject >= 1, 'should promote project facts to project tier')
    assert.ok(res.promotedPersonal >= 1, 'should promote personal preferences to personal tier')
    assert.equal(finalized, true, 'should trigger L3 session finalize')
    engine.dispose()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('ops.merge rejects cross-tier deletion and settings.merge blocks prototype pollution', async () => {
  const polluted = mergeSettings({}, JSON.parse('{"__proto__":{"pwned":true},"mode":"pro"}'))
  assert.equal(({}).pwned, undefined)
  assert.equal(polluted.mode, 'pro')

  const mockClient = {
    async get() {
      return { memory_id: 'p1', agent_id: 'personal', session_id: 'personal', content: 'personal item' }
    },
    async bridgeDelete() {
      throw new Error('should not delete mismatched tier')
    },
  }
  const ops = createMemoryOps({
    settings: () => ({ enabled: true }),
    getClient: () => mockClient,
  })
  await assert.rejects(
    () => ops.merge({ tier: 'project', projectKey: 'proj1', keep: 'x', drop: ['p1'] }),
    /does not belong to tier project/,
  )
})

test('capture: scrubs credentials, trivial acknowledgements, and forgotten hashes', () => {
  assert.equal(looksSensitive('my key is sk-1234567890abcdefghij'), true)
  assert.equal(looksSensitive('Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'), true)
  assert.equal(looksSensitive('normal architecture decision about sqlite'), false)

  assert.equal(isTrivialUserText('好的'), true)
  assert.equal(isTrivialUserText('ok'), true)
  assert.equal(isTrivialUserText('把测试跑一下'), false)

  const forgotten = contentHash('secret old fact')
  const batch = buildCaptureBatch(
    [
      { role: 'user', content: '好的' },
      { role: 'user', content: 'sk-1234567890abcdefghij' },
      { role: 'user', content: 'secret old fact' },
      { role: 'user', content: '这个项目的构建命令是 npm run build' },
      { role: 'assistant', content: '已记录构建命令。' },
    ],
    { forgottenHashes: [forgotten] },
  )
  assert.equal(batch.messages.length, 2)
  assert.equal(batch.messages[0].content, '这个项目的构建命令是 npm run build')
})

test('model: read-only Powertools provider metadata discovery without touching secrets', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-hy-test-'))
  try {
    const ptDir = join(dir, 'plugin_data', 'agy-powertools')
    mkdirSync(ptDir, { recursive: true })
    writeFileSync(
      join(ptDir, 'ai-providers.json'),
      JSON.stringify({
        providers: [
          { id: 'deepseek', name: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.deepseek.com/v1', models: ['deepseek-chat'] },
        ],
      }),
    )
    const providers = await readPowertoolsProviders({ ANTIGRAVITY_APP_DATA_DIR: dir })
    assert.equal(providers.length, 1)
    assert.equal(providers[0].baseUrl, 'https://api.deepseek.com/v1')

    const route = resolveModelRoute({ llm: { baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKeyEnv: 'TEST_KEY' } }, { TEST_KEY: 'abc' })
    assert.equal(route.apiKey, 'abc')

    // Security: custom non-OpenAI baseURL must NEVER inherit OPENAI_API_KEY
    const customNoKey = resolveModelRoute(
      { llm: { baseURL: 'https://custom.example.com/v1', model: 'm1' } },
      { OPENAI_API_KEY: 'sk-should-never-leak' },
    )
    assert.equal(customNoKey.apiKey, '')
    assert.equal(isOfficialOpenAiBaseUrl('https://custom.example.com/v1'), false)
    assert.equal(isOfficialOpenAiBaseUrl('https://api.openai.com/v1'), true)

    // Official OpenAI baseURL may use OPENAI_API_KEY
    const officialRoute = resolveModelRoute(
      { llm: { baseURL: 'https://api.openai.com/v1', model: 'gpt-4.1-mini' } },
      { OPENAI_API_KEY: 'sk-official-ok' },
    )
    assert.equal(officialRoute.apiKey, 'sk-official-ok')

    const env = buildModelEnv(route, { mode: 'pro', llm: { disableReasoning: true }, embedding: { mode: 'local' } })
    assert.equal(env.HY_MEMORY_LOCAL_EMBED, '1')
    assert.equal(env.MEMORY_EMBEDDING_DIMS, '384')
    assert.equal(env.MEMORY_LLM_MODEL, 'deepseek-chat')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('sidecar: refuses auto-install without allowInstall, provides hash-locked requirements, and includes Windows py/python', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-sidecar-gate-'))
  try {
    const sidecar = new Sidecar({
      settings: () => ({ enabled: true, mode: 'lite' }),
      env: { ...process.env, AGY_HY_MEMORY_DATA_DIR: dir },
    })
    await assert.rejects(
      () => sidecar.ensureStarted({ allowInstall: false }),
      (err) => err?.code === 'venv_not_initialized',
    )
    assert.equal(sidecar.status().state, 'idle')

    const winCandidates = systemPythonCandidates('win32').map((c) => `${c.command} ${c.args.join(' ')}`.trim())
    assert.ok(winCandidates.includes('py -3.12'))
    assert.ok(winCandidates.includes('py -3'))
    assert.ok(winCandidates.includes('python'))

    const { readFileSync } = await import('node:fs')
    const lockText = readFileSync(REQUIREMENTS_LOCK, 'utf8')
    assert.ok(lockText.includes('hy-memory==2.0.17'))
    assert.ok(lockText.includes('--hash=sha256:'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
