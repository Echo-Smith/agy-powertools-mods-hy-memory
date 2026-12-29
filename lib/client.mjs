/** HTTP client for the Python hy_bridge.py sidecar (loopback only). */
export class MemoryApiError extends Error {
  constructor(message, { status = 0, path = '', body = null } = {}) {
    super(message)
    this.name = 'MemoryApiError'
    this.status = status
    this.path = path
    this.body = body
  }

  get retryable() {
    return this.status === 0 || this.status === 429 || this.status >= 500
  }
}

const DEFAULT_MAX_RESPONSE_BYTES = 8 * 1024 * 1024

export class MemoryClient {
  #base
  #token
  #timeoutMs
  #maxResponseBytes

  constructor({ port, token = '', timeoutMs = 120_000, maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES }) {
    this.#base = `http://127.0.0.1:${port}`
    this.#token = String(token || '').trim()
    this.#timeoutMs = timeoutMs
    this.#maxResponseBytes = maxResponseBytes
  }

  get baseURL() {
    return this.#base
  }

  async #readBoundedText(response, maxBytes) {
    const contentLength = Number(response.headers?.get?.('content-length') || 0)
    if (contentLength > maxBytes) {
      try { await response.body?.cancel?.() } catch {}
      throw new MemoryApiError(`response exceeds max size (${maxBytes} bytes)`, { status: 413 })
    }
    if (!response.body || typeof response.body.getReader !== 'function') {
      const text = await response.text()
      if (Buffer.byteLength(text, 'utf8') > maxBytes) {
        throw new MemoryApiError(`response exceeds max size (${maxBytes} bytes)`, { status: 413 })
      }
      return text
    }
    const reader = response.body.getReader()
    const chunks = []
    let total = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        try { await reader.cancel() } catch {}
        throw new MemoryApiError(`response exceeds max size (${maxBytes} bytes)`, { status: 413 })
      }
      chunks.push(Buffer.from(value))
    }
    return Buffer.concat(chunks, total).toString('utf8')
  }

  async #request(method, path, body, { timeoutMs = this.#timeoutMs, signal, maxResponseBytes = this.#maxResponseBytes } = {}) {
    if (signal?.aborted) {
      throw new MemoryApiError(`${method} ${path} aborted`, { path })
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error(`timeout after ${timeoutMs}ms`)), timeoutMs)
    const onAbort = () => controller.abort(signal.reason)
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const headers = {}
      if (this.#token) headers.Authorization = `Bearer ${this.#token}`
      if (body !== undefined) headers['content-type'] = 'application/json'
      const response = await fetch(`${this.#base}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      })
      const text = await this.#readBoundedText(response, maxResponseBytes)
      const payload = text ? safeJson(text) : null
      if (!response.ok) {
        const safeBody = payload ?? (text.length > 1024 ? `${text.slice(0, 1024)}…` : text)
        throw new MemoryApiError(`${method} ${path} failed with ${response.status}`, {
          status: response.status,
          path,
          body: safeBody,
        })
      }
      return payload
    } catch (error) {
      if (error instanceof MemoryApiError) throw error
      throw new MemoryApiError(`${method} ${path} failed: ${error?.message ?? error}`, { path })
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }

  healthz(signal) {
    return this.#request('GET', '/healthz', undefined, { timeoutMs: 4000, signal })
  }

  info(signal) {
    return this.#request('GET', '/info', undefined, { timeoutMs: 4000, signal })
  }

  status(signal) {
    return this.#request('GET', '/api/v1/status', undefined, { timeoutMs: 90_000, signal })
  }

  add(payload, options) {
    return this.#request('POST', '/api/v1/add', payload, options)
  }

  search(payload, options) {
    return this.#request('POST', '/api/v1/search', payload, options)
  }

  list(payload, options) {
    return this.#request('POST', '/api/v1/list', payload, options)
  }

  get(memoryId, scope, options) {
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(scope ?? {})) {
      if (value === undefined || value === null || value === '') continue
      if (Array.isArray(value)) for (const item of value) query.append(key, String(item))
      else query.append(key, String(value))
    }
    const suffix = query.size ? `?${query.toString()}` : ''
    return this.#request('GET', `/api/v1/memories/${encodeURIComponent(memoryId)}${suffix}`, undefined, options)
  }

  update(memoryId, payload, options) {
    return this.#request('PUT', `/api/v1/memories/${encodeURIComponent(memoryId)}`, payload, options)
  }

  remove(memoryId, scope, options) {
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(scope ?? {})) {
      if (value === undefined || value === null || value === '') continue
      query.append(key, String(value))
    }
    const suffix = query.size ? `?${query.toString()}` : ''
    return this.#request('DELETE', `/api/v1/memories/${encodeURIComponent(memoryId)}${suffix}`, undefined, options)
  }

  bridgeList(payload, options) {
    return this.#request('POST', '/bridge/v1/list', payload, options)
  }

  bridgeSearch(payload, options) {
    return this.#request('POST', '/bridge/v1/search', payload, options)
  }

  bridgeStats(payload, options) {
    return this.#request('POST', '/bridge/v1/stats', payload, options)
  }

  bridgeAddLite(payload, options) {
    return this.#request('POST', '/bridge/v1/add_lite', payload, options)
  }

  bridgeAddScene(payload, options) {
    return this.#request('POST', '/bridge/v1/add_scene', payload, options)
  }

  bridgeUpdate(payload, options) {
    return this.#request('POST', '/bridge/v1/update', payload, options)
  }

  bridgeHistory(payload, options) {
    return this.#request('POST', '/bridge/v1/history', payload, options)
  }

  bridgeStatsOverview(payload, options) {
    return this.#request('POST', '/bridge/v1/stats_overview', payload, options)
  }

  bridgeMetrics(payload, options) {
    return this.#request('POST', '/bridge/v1/metrics', payload, options)
  }

  bridgeRecentHistory(payload, options) {
    return this.#request('POST', '/bridge/v1/recent_history', payload, options)
  }

  bridgeProfile(payload, options) {
    return this.#request('POST', '/bridge/v1/profile', payload, options)
  }

  bridgeProfileUpsert(payload, options) {
    return this.#request('POST', '/bridge/v1/profile_upsert', payload, options)
  }

  bridgeFinalize(payload, options) {
    return this.#request('POST', '/bridge/v1/finalize', payload, options)
  }

  bridgeComplete(payload, options) {
    return this.#request('POST', '/bridge/v1/complete', payload, options)
  }

  bridgeDelete(payload, options) {
    return this.#request('POST', '/bridge/v1/delete', payload, options)
  }

  bridgeExportMemories(payload, options) {
    return this.#request('POST', '/bridge/v1/export_memories', payload, options)
  }

  bridgeImportMemories(payload, options) {
    return this.#request('POST', '/bridge/v1/import_memories', payload, options)
  }

  bridgeEvolve(payload, options) {
    return this.#request('POST', '/bridge/v1/evolve', payload, options)
  }
}

function safeJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
