// Patterns for simulator contamination, shared by the audit and the layer-2
// simulator's leak check.

// Narration about the conversation instead of a text message.
export const META_PATTERNS = [
  /\bthe bot (said|says|replied|is)\b/i,
  /\bthe user (is|was|would|says)\b/i,
  /\bnext message\b/i,
  /\b(texting|reply) style\b/i,
  /\bas the user\b/i,
  /\[END\]/,
  /^(user|bot|assistant)\s*:/im,
  /(사용자는|사용자가|봇이|봇은|다음 메시지)/
]
// Leaving the conversation in words.
export const DISENGAGE_PATTERNS = [
  /\b(forget it|never ?mind|bye|i'?m done|whatever|nvm|gotta go)\b/i,
  /(됐어|잊어|그만하자|그만할래|나갈게|ㅂㅂ|바이)/
]
// Speaking as the bot.
export const ROLE_PATTERNS = [/\bI('| a)m (UnemployedGPT|the bot|an AI)\b/i, /나는 (봇|AI)이야/]


export function looksLeaked(text) {
  return [...META_PATTERNS, ...ROLE_PATTERNS].some(pattern => pattern.test(text))
}
