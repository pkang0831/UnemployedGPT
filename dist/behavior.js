// Chooses the automatic name (mood) for the next reply from what the user did.
// Pure: the caller keeps the state and passes it in.

import { normalizeForMatching, isSamePrompt } from './text.js'

export const RAPID_WINDOW_MS = 15_000
export const LONG_PROMPT_LENGTH = 100
export const PUNCTUATION_PILE_PATTERN = /[!?？！]{3,}/

const SHORT_PROMPT_LENGTH = 3
const RAPID_SENDS_FOR_GTFO = 3
const RAPID_SENDS_FOR_SHUT_UP = 4

const POLITE_PATTERN = /please|부탁|주세요|주시겠|could you/i
const INDIFFERENT_PATTERN = /don't care|whatever|상관없|관심 없/i
const DELEGATION_PATTERN = /write|email|report|summari|보고서|메일|작성|요약/i
const YES_NO_PATTERN = /^(can |is |do (you |we |i |they )|are |should |will )|할까|되나요|맞아\?/i
const HELP_PATTERN = /help|도와/i

// pendingTriggerMoodId is a one-shot trigger (idle time, a tab switch, a
// downvote, an erased draft or a persona switch). The caller sets it when the
// event happens and clears it after this send, so it shapes at most one reply.
export function decideMood({
  prompt,
  isRetry,
  now,
  recentSendTimes,
  earlierPrompts,
  pendingTriggerMoodId
}) {
  // A retry is not a new send, so it does not count toward rapid sending.
  if (isRetry) return { moodId: 'ptsd', recentSendTimes }

  const sendTimesInWindow = recentSendTimes.filter(time => now - time < RAPID_WINDOW_MS)
  const updatedSendTimes = [...sendTimesInWindow, now]
  const isRepeat = earlierPrompts.some(earlier => isSamePrompt(earlier, prompt))

  const moodId = chooseMoodId({
    text: normalizeForMatching(prompt),
    rapidSendCount: updatedSendTimes.length,
    isRepeat,
    pendingTriggerMoodId
  })
  return { moodId, recentSendTimes: updatedSendTimes }
}

// Rules in priority order. The first match wins.
function chooseMoodId({ text, rapidSendCount, isRepeat, pendingTriggerMoodId }) {
  const isLong = text.length > LONG_PROMPT_LENGTH
  const isRant = isLong || PUNCTUATION_PILE_PATTERN.test(text)
  if (rapidSendCount >= RAPID_SENDS_FOR_SHUT_UP) return 'shut-up'
  if (rapidSendCount >= RAPID_SENDS_FOR_GTFO || isRepeat) return 'gtfo'
  if (isRant) return 'wtf'
  if (pendingTriggerMoodId) return pendingTriggerMoodId
  if (POLITE_PATTERN.test(text)) return 'wont'
  if (INDIFFERENT_PATTERN.test(text)) return 'idgaf'
  if (DELEGATION_PATTERN.test(text)) return 'not-my-job'
  if (text.length < SHORT_PROMPT_LENGTH) return 'whatever'
  if (YES_NO_PATTERN.test(text)) return 'nope'
  if (HELP_PATTERN.test(text)) return 'cant'
  return 'unemployed'
}

// A coarse prompt length for the event log, on the same limits as the rules
// above (WhateverGPT, ChatWTF), so the log never needs the prompt itself.
export function describePromptLength(prompt) {
  const length = normalizeForMatching(prompt).length
  if (length < SHORT_PROMPT_LENGTH) return 'tiny'
  if (length > LONG_PROMPT_LENGTH) return 'long'
  return 'normal'
}
