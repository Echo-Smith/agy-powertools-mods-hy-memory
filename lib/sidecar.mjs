/**
 * Python Hy-Memory SDK sidecar process & isolated venv manager.
 */
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import { access, appendFile, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { constants as fsConstants, existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dataDir, logPath, pluginDataDir, venvDir, venvMetaPath } from './paths.mjs'
import { buildModelEnv, resolveModelRoute } from './model.mjs'
import { MemoryClient } from './client.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const BRIDGE = join(HERE, '..', 'sidecars', 'memory', 'hy_bridge.py')
export const REQUIREMENTS_LOCK = join(HERE, '..', 'sidecars', 'memory', 'requirements.lock')
export const SDK_PACKAGE = process.env.HY_MEMORY_SDK_PACKAGE || 'hy-memory'
export const SDK_VERSION = process.env.HY_MEMORY_SDK_VERSION || '2.0.17'
export const SDK_COMPAT_CONSTRAINTS = Object.freeze(['tokenizers<1'])
const IS_WINDOWS = process.platform === 'win32'

export function venvPython(env = process.env) {
  return IS_WINDOWS ? join(venvDir(env), 'Scripts', 'python.exe') : join(venvDir(env), 'bin', 'python')
}

function readVenvMetaSync(env = process.env) {
  try {
    return JSON.parse(readFileSync(venvMetaPath(env), 'utf8'))
  } catch {
    return null
  }
}

const MAX_LOG_CHUNK_CHARS = 2048
const MAX_LOG_FILE_BYTES = 5 * 1024 * 1024
const MAX_CAPTURE_BYTES = 256 * 1024
const SUBPROCESS_TIMEOUT_MS = 180_000

export class Sidecar {
  #settings
  #emit
  #env
  #child = null
  #port = 0
  #token = ''
  #client = null
  #clientPort = 0
  #state = 'idle'
  #lastError = ''
  #startedAt = 0
  #startPromise = null
  #idleTimer = null
  #restartTimer = null
  #restartAttempts = 0
  #generation = 0
  #logTail = []
  #sdkVersion = ''
  #upgradeError = ''

  constructor({ settings, emit = () => {}, env = process.env }) {
    this.#settings = settings
    this.#emit = emit
    this.#env = env
  }

  get client() {
    if (!this.#port || !this.#token) return null
    if (!this.#client || this.#clientPort !== this.#port) {
      this.#client = new MemoryClient({ port: this.#port, token: this.#token })
      this.#clientPort = this.#port
    }
    return this.#client
  }

  status() {
    return {
      state: this.#state,
      port: this.#port,
      pid: this.#child?.pid ?? 0,
      startedAt: this.#startedAt,
      lastError: this.#lastError,
      logTail: this.#logTail.slice(-40),
      venvReady: existsSync(venvPython(this.#env)),
      sdkVersion: this.#sdkVersion || readVenvMetaSync(this.#env)?.sdkVersion || '',
      targetSdkVersion: SDK_VERSION,
      upgradeError: this.#upgradeError,
    }
  }

  #set(state, error = '') {
    this.#state = state
    if (error) this.#lastError = error
    this.#emit({ type: 'sidecar', state, error, port: this.#port, at: Date.now() })
  }

  #log(chunk) {
    const raw = String(chunk)
    const bounded = raw.length > MAX_LOG_CHUNK_CHARS ? `${raw.slice(0, MAX_LOG_CHUNK_CHARS)}…\n` : raw
    this.#logTail.push(bounded.trimEnd())
    if (this.#logTail.length > 200) this.#logTail.shift()
    const file = logPath(this.#env)
    stat(file)
      .then((st) => (st.size > MAX_LOG_FILE_BYTES ? rename(file, `${file}.1`).catch(() => {}) : null))
      .catch(() => {})
      .finally(() => {
        appendFile(file, bounded).catch(() => {})
      })
  }

  async ensureVenv({ allowInstall = false } = {}) {
    const configuredPython = String(this.#settings()?.sidecar?.pythonPath || '').trim()
    if (configuredPython && existsSync(configuredPython)) {
      return configuredPython
    }
    const python = venvPython(this.#env)
    const log = (text) => this.#log(`${text}\n`)
    if (existsSync(python)) {
      const result = await ensureVenvSdk({
        python,
        targetVersion: SDK_VERSION,
        packageName: SDK_PACKAGE,
        lockFile: REQUIREMENTS_LOCK,
        allowInstall,
        metaPath: venvMetaPath(this.#env),
        onUpgrading: () => this.#set('installing'),
        onIdle: () => this.#set('idle'),
        log,
      })
      this.#sdkVersion = result.sdkVersion
      this.#upgradeError = result.upgradeError
      return python
    }
    if (!allowInstall) {
      const err = new Error('Hy-Memory Python environment is not initialized yet. Click Start in the Hy-Memory panel to install dependencies.')
      err.code = 'venv_not_initialized'
      throw err
    }
    if (!existsSync(REQUIREMENTS_LOCK)) {
      throw new Error(`Hash-locked dependency file missing at ${REQUIREMENTS_LOCK}`)
    }
    this.#set('installing')
    await mkdir(pluginDataDir(this.#env), { recursive: true })
    const uv = await findUv()
    if (uv) {
      await run(uv, ['venv', '--python', '3.12', venvDir(this.#env)], log)
      await run(uv, ['pip', 'install', '--python', python, '--require-hashes', '--no-deps', '-r', REQUIREMENTS_LOCK], log)
    } else {
      const fallback = await findSystemPython()
      if (!fallback) {
        throw new Error(
          'Hy-Memory requires Python 3.11+ (or uv). Install uv (https://docs.astral.sh/uv/) or Python 3.11+, then click Start.',
        )
      }
      await run(fallback.command, [...fallback.args, '-m', 'venv', venvDir(this.#env)], log)
      await run(python, ['-m', 'pip', 'install', '--require-hashes', '--no-deps', '-r', REQUIREMENTS_LOCK], log)
    }
    await writeFile(
      venvMetaPath(this.#env),
      JSON.stringify({ sdkVersion: SDK_VERSION, installedAt: new Date().toISOString() }, null, 2),
    )
    this.#sdkVersion = SDK_VERSION
    this.#upgradeError = ''
    this.#set('idle')
    return python
  }

  async ensureStarted({ allowInstall = false } = {}) {
    if (this.#state === 'ready' && this.#child && this.#child.exitCode === null) {
      this.#touch()
      return this.client
    }
    if (this.#startPromise) return this.#startPromise
    this.#startPromise = this.#start({ allowInstall }).finally(() => {
      this.#startPromise = null
    })
    return this.#startPromise
  }

  async #start({ allowInstall = false } = {}) {
    const gen = ++this.#generation
    if (this.#restartTimer) {
      clearTimeout(this.#restartTimer)
      this.#restartTimer = null
    }
    try {
      const python = await this.ensureVenv({ allowInstall })
      if (gen !== this.#generation) throw new Error('sidecar start cancelled')
      if (!existsSync(BRIDGE)) throw new Error(`sidecar bridge missing at ${BRIDGE}`)
      this.#port = await freePort()
      this.#token = randomBytes(32).toString('hex')
      const settings = this.#settings()
      const route = resolveModelRoute(settings, this.#env)
      let mode = settings.mode === 'pro' || settings.mode === 'ultra' ? settings.mode : 'lite'
      if (!route && mode !== 'lite') {
        this.#log('[sidecar] no LLM endpoint configured for pro/ultra mode; falling back to lite mode\n')
        mode = 'lite'
      }
      const env = {
        ...process.env,
        PYTHONUNBUFFERED: '1',
        MEMORY_MODE: mode,
        MEMORY_DATA_DIR: dataDir(this.#env),
        MEMORY_LOG_LEVEL: 'WARNING',
        MEMORY_LOG_STREAM: 'stderr',
        MEMORY_EMBEDDER_TIMEOUT: '30',
        HY_MEMORY_THINKING_MODE: settings.llm?.disableReasoning === false ? 'enabled' : 'disabled',
        HY_MEMORY_SERVER_PORT: String(this.#port),
        HY_MEMORY_BRIDGE_TOKEN: this.#token,
        MEMORY_SESSION_EPISODE_ENABLED: settings?.narrative?.enabled === false ? '0' : '1',
        ...buildModelEnv(route, settings, this.#env),
      }
      if (settings.language && settings.language !== 'auto') env.MEMORY_LANGUAGE = settings.language
      await mkdir(dirname(logPath(this.#env)), { recursive: true })
      if (gen !== this.#generation) throw new Error('sidecar start cancelled')
      this.#set('starting')
      const child = spawn(python, [BRIDGE, '--port', String(this.#port)], {
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
      })
      this.#child = child
      child.stdout.on('data', (chunk) => this.#log(chunk))
      child.stderr.on('data', (chunk) => this.#log(chunk))
      child.on('exit', (code, signal) => {
        if (this.#child !== child) return
        this.#onExit(code, signal)
      })
      await this.#waitHealthy(gen)
      if (gen !== this.#generation) {
        await this.stopAndWait()
        throw new Error('sidecar start superseded')
      }
      this.#startedAt = Date.now()
      this.#restartAttempts = 0
      this.#set('ready')
      this.#touch()
      return this.client
    } catch (error) {
      this.#lastError = error?.message ?? String(error)
      if (gen === this.#generation) {
        if (error?.code === 'venv_not_initialized') {
          this.#set('idle')
        } else {
          this.#set('failed', this.#lastError)
          this.stop()
        }
      }
      throw error
    }
  }

  async #waitHealthy(gen) {
    const deadline = Date.now() + 240_000
    const client = new MemoryClient({ port: this.#port, token: this.#token })
    while (Date.now() < deadline) {
      if (gen !== this.#generation) throw new Error('sidecar start cancelled')
      if (this.#child?.exitCode !== null) {
        throw new Error(`sidecar exited during startup (code ${this.#child?.exitCode}); see ${logPath(this.#env)}`)
      }
      try {
        await client.healthz()
        return
      } catch {
        await sleep(400)
      }
    }
    throw new Error(`sidecar did not become healthy within 240s; see ${logPath(this.#env)}`)
  }

  #onExit(code, signal) {
    if (this.#state === 'stopping' || this.#state === 'idle') return
    this.#lastError = `sidecar exited (code ${code ?? 'null'} signal ${signal ?? 'none'})`
    this.#set('failed', this.#lastError)
    this.#child = null
    this.#port = 0
    this.#client = null
    this.#clientPort = 0
    // Bounded automatic restart with backoff when enabled
    const cfg = this.#settings()
    if (cfg?.enabled !== false && cfg?.sidecar?.autoStart !== false && this.#restartAttempts < 3) {
      this.#restartAttempts += 1
      const delayMs = Math.min(30_000, 3000 * 2 ** (this.#restartAttempts - 1))
      this.#restartTimer = setTimeout(() => {
        this.#restartTimer = null
        void this.ensureStarted().catch(() => {})
      }, delayMs)
      this.#restartTimer.unref?.()
    }
  }

  #touch() {
    if (this.#idleTimer) clearTimeout(this.#idleTimer)
    const idleMs = Number(this.#settings()?.sidecar?.idleStopMs ?? 0)
    if (!idleMs || idleMs < 60_000) return
    this.#idleTimer = setTimeout(() => this.stop(), idleMs)
    this.#idleTimer.unref?.()
  }

  stop() {
    this.#generation += 1
    if (this.#idleTimer) {
      clearTimeout(this.#idleTimer)
      this.#idleTimer = null
    }
    if (this.#restartTimer) {
      clearTimeout(this.#restartTimer)
      this.#restartTimer = null
    }
    this.#state = 'stopping'
    const child = this.#child
    this.#child = null
    this.#port = 0
    this.#client = null
    this.#clientPort = 0
    if (child && child.exitCode === null) {
      try { child.kill('SIGTERM') } catch {}
      setTimeout(() => {
        try {
          if (child.exitCode === null) child.kill('SIGKILL')
        } catch {}
      }, 5000).unref?.()
    }
    this.#set('idle')
  }

  /** Gracefully stop the Python child and wait for it to actually exit (prevents SQLite/Chroma lock races). */
  async stopAndWait(timeoutMs = 5000) {
    this.#generation += 1
    if (this.#idleTimer) {
      clearTimeout(this.#idleTimer)
      this.#idleTimer = null
    }
    if (this.#restartTimer) {
      clearTimeout(this.#restartTimer)
      this.#restartTimer = null
    }
    this.#state = 'stopping'
    const child = this.#child
    this.#child = null
    this.#port = 0
    this.#client = null
    this.#clientPort = 0
    if (child && child.exitCode === null) {
      await new Promise((resolve) => {
        let settled = false
        const done = () => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolve()
        }
        child.once('exit', done)
        child.once('close', done)
        try { child.kill('SIGTERM') } catch { done() }
        const timer = setTimeout(() => {
          try { if (child.exitCode === null) child.kill('SIGKILL') } catch {}
          done()
        }, Math.max(500, timeoutMs))
        timer.unref?.()
      })
    }
    this.#set('idle')
  }
}

async function probeInstalledSdkVersion(python) {
  try {
    const out = await runCapture(python, ['-c', 'import hy_memory; print(getattr(hy_memory, "__version__", ""))'])
    return out.trim()
  } catch {
    return ''
  }
}

export async function ensureVenvSdk({
  python = venvPython(),
  targetVersion = SDK_VERSION,
  packageName = SDK_PACKAGE,
  lockFile = REQUIREMENTS_LOCK,
  allowInstall = false,
  skipUpgrade = process.env.HY_MEMORY_SKIP_SDK_UPGRADE === '1',
  metaPath = venvMetaPath(),
  probeVersion = probeInstalledSdkVersion,
  findUvFn = findUv,
  runFn = run,
  onUpgrading = () => {},
  onIdle = () => {},
  log = () => {},
} = {}) {
  let meta = null
  try {
    meta = JSON.parse(await readFile(metaPath, 'utf8'))
  } catch {}
  let installed = typeof meta?.sdkVersion === 'string' ? meta.sdkVersion.trim() : ''
  if (!installed) {
    installed = await probeVersion(python)
    if (installed && installed === targetVersion) {
      await mkdir(dirname(metaPath), { recursive: true }).catch(() => {})
      await writeFile(metaPath, JSON.stringify({ sdkVersion: installed, installedAt: new Date().toISOString() }, null, 2)).catch(() => {})
    }
  }
  if (installed === targetVersion || (skipUpgrade && installed) || (!allowInstall && installed)) {
    return { sdkVersion: installed, upgraded: false, upgradeError: '' }
  }
  if (!allowInstall) {
    return { sdkVersion: installed, upgraded: false, upgradeError: '' }
  }
  onUpgrading()
  log(`[sidecar] installing hash-locked ${packageName}==${targetVersion}`)
  try {
    const uv = await findUvFn()
    if (uv) {
      await runFn(uv, ['pip', 'install', '--python', python, '--require-hashes', '--no-deps', '-r', lockFile], log)
    } else {
      await runFn(python, ['-m', 'pip', 'install', '--require-hashes', '--no-deps', '-r', lockFile], log)
    }
    const verified = (await probeVersion(python)) || targetVersion
    await mkdir(dirname(metaPath), { recursive: true }).catch(() => {})
    await writeFile(
      metaPath,
      JSON.stringify(
        {
          sdkVersion: verified,
          previousSdkVersion: installed || undefined,
          installedAt: meta?.installedAt || new Date().toISOString(),
          upgradedAt: new Date().toISOString(),
        },
        null,
        2,
      ),
    )
    onIdle()
    return { sdkVersion: verified, upgraded: true, upgradeError: '' }
  } catch (error) {
    const message = String(error?.message ?? error)
    const fallback = installed || (await probeVersion(python))
    if (fallback) {
      log(`[sidecar] SDK upgrade failed (${message}); continuing with ${fallback}`)
      onIdle()
      return { sdkVersion: fallback, upgraded: false, upgradeError: message }
    }
    throw error
  }
}

async function findUv() {
  const candidates = [
    process.env.UV,
    join(homedir(), '.local', 'bin', 'uv'),
    '/opt/homebrew/bin/uv',
    '/usr/local/bin/uv',
    join(homedir(), '.cargo', 'bin', 'uv'),
  ]
  for (const candidate of candidates) {
    if (!candidate) continue
    try {
      await access(candidate, fsConstants.X_OK)
      return candidate
    } catch {}
  }
  try {
    await run('uv', ['--version'], () => {})
    return 'uv'
  } catch {
    return null
  }
}

export function systemPythonCandidates(platform = process.platform) {
  if (platform === 'win32') {
    return [
      { command: 'py', args: ['-3.12'] },
      { command: 'py', args: ['-3.13'] },
      { command: 'py', args: ['-3.11'] },
      { command: 'py', args: ['-3'] },
      { command: 'python', args: [] },
      { command: 'python3', args: [] },
    ]
  }
  return [
    { command: 'python3.12', args: [] },
    { command: 'python3.13', args: [] },
    { command: 'python3.11', args: [] },
    { command: 'python3', args: [] },
    { command: 'python', args: [] },
  ]
}

async function findSystemPython(platform = process.platform) {
  for (const candidate of systemPythonCandidates(platform)) {
    try {
      const output = await runCapture(candidate.command, [
        ...candidate.args,
        '-c',
        'import sys; print("%d.%d" % sys.version_info[:2])',
      ])
      const [major, minor] = output.trim().split('.').map(Number)
      if (major === 3 && minor >= 11) return candidate
    } catch {}
  }
  return null
}

function run(command, args, onLine, timeoutMs = SUBPROCESS_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: process.env, stdio: ['ignore', 'pipe', 'pipe'], shell: false })
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch {}
      reject(new Error(`${command} timed out after ${timeoutMs}ms`))
    }, timeoutMs)
    timer.unref?.()
    child.stdout.on('data', (chunk) => onLine(chunk))
    child.stderr.on('data', (chunk) => onLine(chunk))
    child.on('error', (err) => { clearTimeout(timer); reject(err) })
    child.on('exit', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve()
      else reject(new Error(`${command} ${args.join(' ')} exited with ${code}`))
    })
  })
}

function runCapture(command, args, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: process.env, stdio: ['ignore', 'pipe', 'pipe'], shell: false })
    let out = ''
    let err = ''
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch {}
      reject(new Error(`${command} timed out after ${timeoutMs}ms`))
    }, timeoutMs)
    timer.unref?.()
    child.stdout.on('data', (chunk) => {
      if (out.length < MAX_CAPTURE_BYTES) out += String(chunk).slice(0, MAX_CAPTURE_BYTES - out.length)
    })
    child.stderr.on('data', (chunk) => {
      if (err.length < MAX_CAPTURE_BYTES) err += String(chunk).slice(0, MAX_CAPTURE_BYTES - err.length)
    })
    child.on('error', (errObj) => { clearTimeout(timer); reject(errObj) })
    child.on('exit', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve(out)
      else reject(new Error(err || `${command} exited with ${code}`))
    })
  })
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => (port ? resolve(port) : reject(new Error('could not allocate a port'))))
    })
  })
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
