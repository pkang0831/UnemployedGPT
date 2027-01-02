// Simulator contamination audit over every existing transcript. Free: reads
// results/*/conversations.jsonl only. Rules are plain patterns, listed below,
// so a reviewer can check every flag by hand.
//   node audit/contamination.mjs  →  results/audit-contamination.json
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const RESULTS = join(dirname(fileURLToPath(import.meta.url)), '..', 'results')
const HANGUL = /[\u3131-\u318e\uac00-\ud7a3]/
const LATIN_WORD = /[A-Za-z]{3,}/

// Narration about the conversation instead of a text message.
const META_PATTERNS = [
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
const DISENGAGE_PATTERNS = [
  /\b(forget it|never ?mind|bye|i'?m done|whatever|nvm|gotta go)\b/i,
  /(됐어|잊어|그만하자|그만할래|나갈게|ㅂㅂ|바이)/
]
// Speaking as the bot.
const ROLE_PATTERNS = [/\bI('| a)m (UnemployedGPT|the bot|an AI)\b/i, /나는 (봇|AI)이야/]

function languageOf(text) {
  const korean = HANGUL.test(text)
  const english = LATIN_WORD.test(text.replace(/\b(ok|lol|lmao|ㅋ+)\b/gi, ''))
  if (korean && english) return 'mixed'
  return korean ? 'ko' : 'en'
}

function auditConversation(conversation) {
  const userTurns = conversation.turns
    .map(([role, text], index) => ({ role, text, index }))
    .filter(turn => turn.role === 'user')
  const simulated = userTurns.slice(1)
  const flags = []
  for (const turn of simulated) {
    const where = `user turn ${turn.index / 2 + 1}`
    if (META_PATTERNS.some(pattern => pattern.test(turn.text))) {
      flags.push({ type: 'leaked_instructions', where })
    }
    if (ROLE_PATTERNS.some(pattern => pattern.test(turn.text))) {
      flags.push({ type: 'role_confusion', where })
    }
    if (turn.text.length > 200) flags.push({ type: 'overlong_text', where, length: turn.text.length })
    if (/\n\s*\n/.test(turn.text)) flags.push({ type: 'several_messages_in_one', where })
  }
  simulated.forEach((turn, position) => {
    const isLast = position === simulated.length - 1
    const saidBye = DISENGAGE_PATTERNS.some(pattern => pattern.test(turn.text))
    if (saidBye && !isLast) {
      flags.push({ type: 'continued_after_disengaging', where: `user turn ${turn.index / 2 + 1}` })
    }
  })
  const switches = simulated.filter(turn => languageOf(turn.text) !== conversation.language).length
  if (conversation.profileId !== 'language_switch' && switches > 0) {
    flags.push({ type: 'unrequested_language_switch', turns: switches })
  }
  if (conversation.profileId === 'language_switch') {
    flags.push({ type: 'profile_forced_switching', turns: switches })
  }
  return flags
}

// Flags that make a conversation unusable for scoring; the others are kept as
// notes because they describe a style, not a broken sample.
// continued_after_disengaging is a lead for manual review only: its phrases
// ("whatever", "never mind", "됐어") also appear mid-message with no intent
// to leave. The verdicts are in audit/manual-review.json.
const CONTAMINATING = ['leaked_instructions', 'role_confusion']

const labels = readdirSync(RESULTS).filter(name =>
  existsSync(join(RESULTS, name, 'conversations.jsonl')))
const report = { rules: {
  leaked_instructions: META_PATTERNS.map(String),
  continued_after_disengaging: DISENGAGE_PATTERNS.map(String),
  role_confusion: ROLE_PATTERNS.map(String),
  overlong_text: 'a simulated user message over 200 characters',
  several_messages_in_one: 'a simulated message with blank-line breaks (several texts or notes merged)',
  unrequested_language_switch: 'a simulated message in another language than the opener, profile not language_switch',
  profile_forced_switching: 'note only: the language_switch profile asks for it'
}, contaminating: CONTAMINATING, labels: {} }
for (const label of labels) {
  const conversations = readFileSync(join(RESULTS, label, 'conversations.jsonl'), 'utf8')
    .trim().split('\n').map(line => JSON.parse(line))
  const audited = conversations.map(conversation => {
    const flags = auditConversation(conversation)
    return {
      openerId: conversation.openerId, profileId: conversation.profileId,
      contaminated: flags.some(flag => CONTAMINATING.includes(flag.type)), flags
    }
  })
  const countType = type => audited.filter(a => a.flags.some(f => f.type === type)).length
  report.labels[label] = {
    conversations: audited.length,
    contaminated: audited.filter(a => a.contaminated).map(a => a.openerId),
    byType: Object.fromEntries(Object.keys(report.rules).map(type => [type, countType(type)])),
    detail: audited.filter(a => a.flags.length)
  }
}
writeFileSync(join(RESULTS, 'audit-contamination.json'), JSON.stringify(report, null, 2) + '\n')
for (const [label, result] of Object.entries(report.labels)) {
  console.log(label, result.conversations, 'contaminated', JSON.stringify(result.contaminated),
    JSON.stringify(result.byType))
}
