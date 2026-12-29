/**
 * Isolated filesystem paths for agy-powertools-mods-hy-memory.
 *
 * Strictly stores all persistent state under:
 *   ~/.gemini/antigravity/plugin_data/agy-powertools-mods-hy-memory/
 * (or PLUGIN_DATA / AGY_HY_MEMORY_DATA_DIR when overridden).
 *
 * Never writes to agy-powertools/, Antigravity's built-in knowledge/memory
 * directories, or ~/.gemini/config/config.json.
 */
import { homedir } from 'node:os'
import { join } from 'node:path'

export const PLUGIN_ID = 'agy-powertools-mods-hy-memory'

export function appDataDir(env = process.env) {
  const fromEnv = (env.ANTIGRAVITY_APP_DATA_DIR || '').trim()
  if (fromEnv) return fromEnv
  return join(homedir(), '.gemini', 'antigravity')
}

export function pluginDataDir(env = process.env) {
  const override = (env.AGY_HY_MEMORY_DATA_DIR || env.PLUGIN_DATA || '').trim()
  if (override) return override
  return join(appDataDir(env), 'plugin_data', PLUGIN_ID)
}

/** Read-only path to Agy Powertools non-secret provider metadata (per COMPANION_PLUGINS.md). */
export function powertoolsProvidersPath(env = process.env) {
  return join(appDataDir(env), 'plugin_data', 'agy-powertools', 'ai-providers.json')
}

export function settingsPath(env = process.env) {
  return join(pluginDataDir(env), 'settings.json')
}

export function statePath(env = process.env) {
  return join(pluginDataDir(env), 'state.json')
}

export function runtimePath(env = process.env) {
  return join(pluginDataDir(env), 'runtime.json')
}

export function projectsPath(env = process.env) {
  return join(pluginDataDir(env), 'projects.json')
}

export function captureQueuePath(env = process.env) {
  return join(pluginDataDir(env), 'capture-queue.json')
}

export function dataDir(env = process.env) {
  return join(pluginDataDir(env), 'data')
}

export function venvDir(env = process.env) {
  return join(pluginDataDir(env), 'venv')
}

export function venvMetaPath(env = process.env) {
  return join(pluginDataDir(env), 'venv.json')
}

export function logPath(env = process.env) {
  return join(pluginDataDir(env), 'sidecar.log')
}

export function snapshotsDir(env = process.env) {
  return join(pluginDataDir(env), 'snapshots')
}

export function archiveDir(env = process.env) {
  return join(pluginDataDir(env), 'archive')
}
