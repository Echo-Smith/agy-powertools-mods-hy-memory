import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createDaemon } from '../lib/daemon.mjs'
import { extractTranscriptMessages, handleHook } from '../scripts/hook-runner.mjs'
import { TOOLS, handleRpcRequest } from '../scripts/mcp-server.mjs'

test('hooks: PreInvocation debounces on invocationNum === 0 and emits valid protojson', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-hook-'))
  try {
    let calls = 0
    const mockDaemon = async () => {
      calls += 1
      return { ok: true, data: { text: '[External Hy-Memory Recall — Background Reference Only]\n1. [personal] Prefer concise Chinese.' } }
    }

    // invocationNum === 1 must not trigger recall
    const skipped = await handleHook(
      'PreInvocation',
      { conversationId: 'c1', invocationNum: 1, initialNumSteps: 2, lastUserInput: 'Fix bug', cwd: '/repo', artifactDirectoryPath: dir },
      { callDaemonFn: mockDaemon },
    )
    assert.deepEqual(skipped, {})
    assert.equal(calls, 0)

    // invocationNum === 0 triggers recall once
    const first = await handleHook(
      'PreInvocation',
      { conversationId: 'c1', invocationNum: 0, initialNumSteps: 0, lastUserInput: 'Fix bug', cwd: '/repo', artifactDirectoryPath: dir },
      { callDaemonFn: mockDaemon },
    )
    assert.equal(calls, 1)
    assert.ok(Array.isArray(first.injectSteps))
    assert.ok(first.injectSteps[0].systemMessage.systemMessage.includes('[External Hy-Memory Recall'))

    // Same turn (same initialNumSteps) is debounced
    const dup = await handleHook(
      'PreInvocation',
      { conversationId: 'c1', invocationNum: 0, initialNumSteps: 0, lastUserInput: 'Fix bug', cwd: '/repo', artifactDirectoryPath: dir },
      { callDaemonFn: mockDaemon },
    )
    assert.deepEqual(dup, {})
    assert.equal(calls, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('hooks: Stop reads transcript incrementally by byte offset and only commits cursor on daemon ok', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-stop-'))
  try {
    const transcript = join(dir, 'transcript.jsonl')
    writeFileSync(
      transcript,
      [
        JSON.stringify({ role: 'user', content: '[External Hy-Memory Recall — Background Reference Only]\n1. old' }),
        JSON.stringify({ role: 'user', content: 'Please use pnpm in this project' }),
        JSON.stringify({ role: 'assistant', content: 'Got it, I will use pnpm.' }),
      ].join('\n') + '\n',
    )
    const { messages, nextOffset } = extractTranscriptMessages(transcript, 0)
    assert.ok(nextOffset > 0)
    assert.equal(messages.length, 2)
    assert.equal(messages[0].role, 'user')
    assert.equal(messages[1].role, 'assistant')

    // 1. When daemon fails, cursor MUST NOT advance (zero data loss)
    await handleHook(
      'Stop',
      { conversationId: 'c2', cwd: '/repo', transcriptPath: transcript, artifactDirectoryPath: dir, terminationReason: 'NO_TOOL_CALL' },
      { callDaemonFn: async () => ({ ok: false, status: 0, error: 'daemon_not_running' }) },
    )

    // 2. Next call still sees the same 2 messages and commits cursor once daemon succeeds
    let captured = null
    const res = await handleHook(
      'Stop',
      { conversationId: 'c2', cwd: '/repo', transcriptPath: transcript, artifactDirectoryPath: dir, terminationReason: 'NO_TOOL_CALL' },
      {
        callDaemonFn: async (_m, path, body) => {
          captured = { path, body }
          return { ok: true, data: { queued: true } }
        },
      },
    )
    assert.deepEqual(res, {})
    assert.equal(captured.path, '/api/capture')
    assert.equal(captured.body.messages.length, 2)
    assert.equal(captured.body.turnEnded, true)

    // 3. Third call with no new lines sends nothing
    let thirdCalled = false
    await handleHook(
      'Stop',
      { conversationId: 'c2', cwd: '/repo', transcriptPath: transcript, artifactDirectoryPath: dir, terminationReason: 'NO_TOOL_CALL' },
      {
        callDaemonFn: async () => {
          thirdCalled = true
          return { ok: true }
        },
      },
    )
    assert.equal(thirdCalled, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('MCP server: all tools use hy_memory_ prefix and handle JSON-RPC lifecycle', async () => {
  assert.equal(TOOLS.length, 9)
  for (const t of TOOLS) {
    assert.ok(t.name.startsWith('hy_memory_'), `tool must be prefixed with hy_memory_: ${t.name}`)
  }

  const init = await handleRpcRequest({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
  assert.equal(init.result.serverInfo.name, 'agy-powertools-mods-hy-memory')

  const listed = await handleRpcRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
  assert.equal(listed.result.tools.length, 9)

  const called = await handleRpcRequest(
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'hy_memory_add', arguments: { content: 'Prefer TypeScript', tier: 'personal' } } },
    { callDaemonFn: async () => ({ ok: true, data: { added: true, tier: 'personal', id: 'mem-1' } }) },
  )
  assert.equal(called.result.isError, false)
  assert.ok(called.result.content[0].text.includes('personal tier'))

  const briefSearch = await handleRpcRequest(
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'hy_memory_search', arguments: { query: 'test', brief: true } } },
    { callDaemonFn: async () => ({ ok: true, data: { groups: { personal: [{ id: 'm1', tier: 'personal', content: 'A'.repeat(150) }], project: [], session: [] } } }) },
  )
  assert.equal(briefSearch.result.isError, false)
  assert.ok(briefSearch.result.content[0].text.includes('Brief mode: call hy_memory_get'))
})

function invokeHandler(handler, { method = 'GET', url = '/api/health', headers = {}, body } = {}) {
  return new Promise((resolve) => {
    const req = new EventEmitter()
    req.method = method
    req.url = url
    req.headers = headers
    req.destroy = () => {}
    let statusCode = 200
    const res = {
      writeHead(code) { statusCode = code },
      end(chunk = '') {
        let data = null
        try { data = JSON.parse(String(chunk)) } catch { data = String(chunk) }
        resolve({ status: statusCode, data })
      },
    }
    handler(req, res)
    if (body !== undefined) req.emit('data', JSON.stringify(body))
    req.emit('end')
  })
}

test('daemon: enforces bearer auth, serves status, and redacts saved API keys', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-daemon-'))
  const env = { ...process.env, AGY_HY_MEMORY_DATA_DIR: dir }
  const daemon = await createDaemon({ env, version: '0.1.0', listen: false })
  try {
    // Unauthorized request must fail with 401
    const unauth = await invokeHandler(daemon.requestHandler, { method: 'GET', url: '/api/health' })
    assert.equal(unauth.status, 401)

    // Authorized request succeeds
    const authHeaders = { authorization: `Bearer ${daemon.token}` }
    const health = await invokeHandler(daemon.requestHandler, { method: 'GET', url: '/api/health', headers: authHeaders })
    assert.equal(health.status, 200)
    assert.equal(health.data.version, '0.1.0')

    // Saving an API key redacts it from responses while setting hasApiKey: true
    const saved = await invokeHandler(daemon.requestHandler, {
      method: 'POST',
      url: '/api/settings',
      headers: authHeaders,
      body: { mode: 'pro', llm: { baseURL: 'https://example.com/v1', model: 'm1', apiKey: 'sk-secret-value' } },
    })
    assert.equal(saved.status, 200)
    assert.equal(saved.data.settings.llm.apiKey, '')
    assert.equal(saved.data.settings.llm.hasApiKey, true)
  } finally {
    await daemon.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
