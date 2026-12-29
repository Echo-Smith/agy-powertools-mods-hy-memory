/**
 * Heuristic signal indicating whether an assistant reply referenced a recalled memory.
 */
const CJK_GRAM = 8
const LATIN_GRAM = 3
const MAX_GRAMS = 160

export function scoreRecallUsage(content, reply) {
  const memory = String(content ?? '').trim()
  const answer = String(reply ?? '').trim()
  if (!memory || !answer) return { signal: 'unknown', matched: '' }
  const grams = distinctiveGrams(memory)
  if (grams.length === 0) return { signal: 'unknown', matched: '' }
  const haystack = answer.toLowerCase()
  for (const gram of grams) {
    if (haystack.includes(gram.toLowerCase())) return { signal: 'likely_used', matched: gram }
  }
  return { signal: 'no_overlap', matched: '' }
}

export function distinctiveGrams(text) {
  const source = String(text ?? '').replace(/\s+/g, ' ').trim()
  const out = []
  for (let index = 0; index + CJK_GRAM <= source.length; index += 1) {
    const window = source.slice(index, index + CJK_GRAM)
    const cjk = (window.match(/[\u4e00-\u9fff]/g) ?? []).length
    if (cjk >= 3) out.push(window)
  }
  const words = source.toLowerCase().match(/[a-z0-9][a-z0-9_-]{1,}/g) ?? []
  for (let index = 0; index + LATIN_GRAM <= words.length; index += 1) {
    out.push(`${words[index]} ${words[index + 1]} ${words[index + 2]}`)
  }
  return out.slice(0, MAX_GRAMS)
}
