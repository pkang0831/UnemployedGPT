// Text measures shared by the audits and the layer-1 analysis.

// A question mark, or a Korean sentence ending that asks.
const QUESTION = /\?\s*$|(데|니|냐|나|까|어|야|래|대)\s*\??\s*$/
const KOREAN_ASKING = /(뭐|누구|누가|언제|얼마|몇|어디|왜|어떻게|있어|했어|먹었|입고)/


// Texting style often drops the question mark, so an English reply whose
// last clause starts with a question word or an auxiliary counts too.
const ENGLISH_ASKING =
  /(^|[.!,]\s*)(wait\s+)?(what|who|when|where|why|how|did|do|does|are|is|was|have|has|can|could|would)\b[^.!]*$/i

export function isQuestion(text) {
  const trimmed = text.trim()
  if (/\?\s*$/.test(trimmed)) return true
  if (!/[\uac00-\ud7a3]/.test(trimmed)) return ENGLISH_ASKING.test(trimmed)
  return /[\uac00-\ud7a3]/.test(trimmed) && QUESTION.test(trimmed) && KOREAN_ASKING.test(trimmed)
}

export function trigrams(text) {
  const normalized = text.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim()
  const grams = new Set()
  for (let index = 0; index + 3 <= normalized.length; index += 1) {
    grams.add(normalized.slice(index, index + 3))
  }
  return grams
}

export function jaccard(a, b) {
  if (!a.size || !b.size) return 0
  let shared = 0
  for (const gram of a) if (b.has(gram)) shared += 1
  return shared / (a.size + b.size - shared)
}


// Trigram Jaccard similarity at or above this counts as a near-exact repeat.
export const NEAR_EXACT = 0.6
