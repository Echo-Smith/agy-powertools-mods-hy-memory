/**
 * Daily usage rollups for recall and write token accounting.
 */
export function localDayKey(date) {
  const d = date instanceof Date ? date : new Date(Number(date) || Date.now())
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function addToDay(days, delta, at = Date.now(), keep = 30) {
  const next = days && typeof days === 'object' ? { ...days } : {}
  const key = localDayKey(at)
  const day = next[key] && typeof next[key] === 'object' ? { ...next[key] } : null
  const merged = day ? { ...day } : Object.fromEntries(Object.keys(delta).map((k) => [k, 0]))
  for (const [k, v] of Object.entries(delta)) merged[k] = (merged[k] ?? 0) + Number(v || 0)
  next[key] = merged
  const keys = Object.keys(next).sort()
  while (keys.length > keep) delete next[keys.shift()]
  return next
}

export function recentDays(days, count = 7, now = Date.now()) {
  const out = []
  const start = new Date(Number(now) || Date.now())
  start.setHours(0, 0, 0, 0)
  const sampleKey = Object.keys(days ?? {})[0]
  const fields = sampleKey && days[sampleKey] ? Object.keys(days[sampleKey]) : []
  for (let i = count - 1; i >= 0; i -= 1) {
    const d = new Date(start.getTime() - i * 86_400_000)
    const key = localDayKey(d)
    const row = days?.[key] ?? {}
    const zeroed = {}
    for (const field of fields) zeroed[field] = 0
    out.push({ day: key, ...zeroed, ...row })
  }
  return out
}

export function formatTokens(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return '0'
  const abs = Math.abs(n)
  if (abs < 10_000) return Math.round(n).toLocaleString('en-US')
  const units = [
    { limit: 1e9, suffix: 'B' },
    { limit: 1e6, suffix: 'M' },
    { limit: 1e3, suffix: 'K' },
  ]
  const unit = units.find((u) => abs >= u.limit) ?? units.at(-1)
  const scaled = n / unit.limit
  const truncated = Math.trunc(scaled * 10) / 10
  const text = truncated.toFixed(1).replace(/\.0$/, '')
  return `${text}${unit.suffix}`
}
