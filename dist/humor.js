// Scripted humor in two steps: generate every candidate line for the current
// topic, mood and persona, then rank them. Generation does not decide which line
// wins; ranking holds that policy, so a future ranker can replace it.

import { MOODS, TOPICS, TEMPLATES, SPECIAL_LINES } from './content.js'
import { LONG_PROMPT_LENGTH, PUNCTUATION_PILE_PATTERN } from './behavior.js'
import { normalizeForMatching, isSamePrompt } from './text.js'

const KEYWORD_MAX_CHARACTERS = 24

// These names keep the topic line when a topic matches, instead of their own lines.
const TOPIC_FIRST_MOOD_IDS = ['not-my-job', 'whatever', 'nope', 'cant']

export function findTopic(prompt) {
  const text = normalizeForMatching(prompt)
  return TOPICS.find(topic => topic.pattern.test(text)) ?? null
}

// The longest word of the prompt, used to fill "@" in templates.
export function extractKeyword(prompt) {
  const words = prompt.replace(/[!?.,]+$/, '').split(/\s+/)
  const longestFirst = [...words].sort((first, second) => second.length - first.length)
  return longestFirst[0] || prompt
}

// Each candidate records the dimensions it depends on, so topic, mood and
// persona stay independent inputs.
export function generateCandidates({
  prompt,
  moodId,
  personaId,
  language,
  earlierPrompts
}) {
  const candidates = []

  const specialLine = findSpecialLine({ prompt, moodId, earlierPrompts })
  if (specialLine) {
    candidates.push({
      jokeId: specialLine.id,
      text: specialLine[language],
      source: 'special',
      moodId
    })
  }

  const mood = MOODS.find(candidateMood => candidateMood.id === moodId)
  for (const line of mood.lines) {
    candidates.push({ jokeId: line.id, text: line[language], source: 'mood', moodId })
  }

  const topic = findTopic(prompt)
  if (topic) {
    candidates.push({
      jokeId: `${topic.id}.${personaId}`,
      text: topic.lines[personaId][language],
      source: 'topic',
      topicId: topic.id,
      personaId
    })
  }

  const keywordCharacters = Array.from(extractKeyword(prompt))
  const keyword = keywordCharacters.slice(0, KEYWORD_MAX_CHARACTERS).join('')
  for (const template of TEMPLATES) {
    const templateText = template.lines[personaId][language]
    candidates.push({
      jokeId: `${template.id}.${personaId}`,
      text: templateText.replace('@', () => keyword),
      source: 'template',
      personaId
    })
  }

  return candidates
}

// Repeats are compared like the mood rules compare them: normalized, any case.
function findSpecialLine({ prompt, moodId, earlierPrompts }) {
  const text = normalizeForMatching(prompt)
  const earlierRepeats = earlierPrompts.filter(earlier => isSamePrompt(earlier, prompt))
  const timesAskedBefore = earlierRepeats.length

  const isPunctuationPile =
    text.length <= LONG_PROMPT_LENGTH && PUNCTUATION_PILE_PATTERN.test(text)
  if (moodId === 'wtf' && timesAskedBefore === 0 && isPunctuationPile) {
    return SPECIAL_LINES.punctuationPile
  }
  if (moodId === 'gtfo' && timesAskedBefore === 1) return SPECIAL_LINES.exactRepeat

  return null
}

// Current policy, unchanged from the original app:
// 1. a special line, when one applies;
// 2. the mood's own lines not used in the recent chat, unless the mood has no
//    voice of its own here (the plain name, or a topic-first name with a topic);
// 3. the topic line and templates, preferring ones the persona has not used
//    recently, then the one used longest ago.
export function rankCandidates(
  candidates,
  { moodId, recentChatReplies, recentPersonaReplies }
) {
  const specialLines = candidates.filter(candidate => candidate.source === 'special')
  const moodLines = candidates.filter(candidate => candidate.source === 'mood')
  const scriptLines = candidates.filter(
    candidate => candidate.source === 'topic' || candidate.source === 'template'
  )

  const hasTopic = candidates.some(candidate => candidate.source === 'topic')
  const moodHasVoice =
    moodId !== 'unemployed' && !(TOPIC_FIRST_MOOD_IDS.includes(moodId) && hasTopic)

  const isFreshInChat = candidate => !recentChatReplies.includes(candidate.text)
  const freshMoodLines = moodHasVoice ? moodLines.filter(isFreshInChat) : []
  const remainingMoodLines = moodLines.filter(line => !freshMoodLines.includes(line))

  return [
    ...specialLines,
    ...freshMoodLines,
    ...rankScriptLines(scriptLines, recentPersonaReplies),
    ...remainingMoodLines
  ]
}

function rankScriptLines(scriptLines, recentPersonaReplies) {
  const isFresh = candidate => !recentPersonaReplies.includes(candidate.text)
  const freshLines = scriptLines.filter(isFresh)
  // recentPersonaReplies is newest first, so a higher index means used longer ago.
  const usageAge = candidate => recentPersonaReplies.indexOf(candidate.text)
  const usedLongestAgoFirst = scriptLines
    .filter(candidate => !isFresh(candidate))
    .sort((first, second) => usageAge(second) - usageAge(first))
  return [...freshLines, ...usedLongestAgoFirst]
}

export function pickScriptedReply(context) {
  const candidates = generateCandidates(context)
  return rankCandidates(candidates, context)[0]
}
