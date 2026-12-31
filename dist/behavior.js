// Chooses the automatic name (mood) for the next reply from what the user did.
// Pure: the caller keeps the state and passes it in.

export const RAPID_WINDOW_MS = 15_000
export const LONG_PROMPT_LENGTH = 100
export const PUNCTUATION_PILE_PATTERN = /[!?？！]{3,}/

const SHORT_PROMPT_LENGTH = 3
const RAPID_SENDS_FOR_GTFO = 3
const RAPID_SENDS_FOR_SHUT_UP = 4

// Triggered by idle time, a downvote, a tab switch or an erased draft. Once shown,
// these names keep answering until a higher rule wins (known bug 1).
const STICKY_MOOD_IDS = ['brb', 'chat404', 'afk', 'ghost']

const POLITE_PATTERN = /please|부탁|주세요|주시겠|could you/i
const INDIFFERENT_PATTERN = /don't care|whatever|상관없|관심 없/i
const DELEGATION_PATTERN = /write|email|report|summari|보고서|메일|작성|요약/i
const YES_NO_PATTERN = /^(can |is |do (you |we |i |they )|are |should |will )|할까|되나요|맞아\?/i
const HELP_PATTERN = /help|도와/i

export function decideMood({
  prompt,
  isRetry,
  now,
  recentSendTimes,
  earlierPrompts,
  currentMoodId
}) {
  // A retry is not a new send, so it does not count toward rapid sending.
  if (isRetry) return { moodId: 'ptsd', recentSendTimes }

  const sendTimesInWindow = recentSendTimes.filter(time => now - time < RAPID_WINDOW_MS)
  const updatedSendTimes = [...sendTimesInWindow, now]
  const lowerPrompt = prompt.toLowerCase()
  const isRepeat = earlierPrompts.some(earlier => earlier.toLowerCase() === lowerPrompt)

  const moodId = chooseMoodId({
    prompt,
    rapidSendCount: updatedSendTimes.length,
    isRepeat,
    currentMoodId
  })
  return { moodId, recentSendTimes: updatedSendTimes }
}

// Rules in priority order. The first match wins.
function chooseMoodId({ prompt, rapidSendCount, isRepeat, currentMoodId }) {
  const isLong = prompt.length > LONG_PROMPT_LENGTH
  const isRant = isLong || PUNCTUATION_PILE_PATTERN.test(prompt)
  if (rapidSendCount >= RAPID_SENDS_FOR_SHUT_UP) return 'shut-up'
  if (rapidSendCount >= RAPID_SENDS_FOR_GTFO || isRepeat) return 'gtfo'
  if (isRant) return 'wtf'
  if (STICKY_MOOD_IDS.includes(currentMoodId)) return currentMoodId
  if (POLITE_PATTERN.test(prompt)) return 'wont'
  if (INDIFFERENT_PATTERN.test(prompt)) return 'idgaf'
  if (DELEGATION_PATTERN.test(prompt)) return 'not-my-job'
  if (prompt.length < SHORT_PROMPT_LENGTH) return 'whatever'
  if (YES_NO_PATTERN.test(prompt)) return 'nope'
  if (HELP_PATTERN.test(prompt)) return 'cant'
  return 'unemployed'
}
