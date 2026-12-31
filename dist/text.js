// Normalizes user text before any pattern matching, so curly quotes from phone
// keyboards, full-width characters and decomposed Hangul match like plain text.
// Display and storage keep the user's original text.

const APOSTROPHE_VARIANTS = /[‘’‛ʼ′]/g
const QUOTE_VARIANTS = /[“”„‟″]/g
const FULL_WIDTH_ASCII = /[\uFF01-\uFF5E]/g
const FULL_WIDTH_OFFSET = 0xFEE0

// NFC, not NFKC: NFKC would also turn standalone jamo such as "ㅋ", "ㅠ" or
// "ㅎㅇ" into different code points, so full-width ASCII is mapped separately.
export function normalizeForMatching(text) {
  return text
    .normalize('NFC')
    .replace(FULL_WIDTH_ASCII, character =>
      String.fromCharCode(character.charCodeAt(0) - FULL_WIDTH_OFFSET))
    .replace(APOSTROPHE_VARIANTS, "'")
    .replace(QUOTE_VARIANTS, '"')
    .replace(/\s+/g, ' ')
    .trim()
}

// Syllables plus standalone consonants and vowels, so "ㅋㅋ" or "ㅠㅠ" count.
const HANGUL_PATTERN = /[가-힣ㄱ-ㅎㅏ-ㅣ]/

export function containsHangul(text) {
  return HANGUL_PATTERN.test(normalizeForMatching(text))
}

// Case-insensitive comparison of two prompts after normalization.
export function isSamePrompt(first, second) {
  const normalizedFirst = normalizeForMatching(first).toLowerCase()
  const normalizedSecond = normalizeForMatching(second).toLowerCase()
  return normalizedFirst === normalizedSecond
}
