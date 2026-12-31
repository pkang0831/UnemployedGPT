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
      jokeId: scriptJokeId(topic.id, personaId),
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
      jokeId: scriptJokeId(template.id, personaId),
      text: templateText.replace('@', () => keyword),
      source: 'template',
      personaId
    })
  }

  return candidates
}

// A topic line or template has one id per persona, shared by both languages.
function scriptJokeId(lineSetId, personaId) {
  return `${lineSetId}.${personaId}`
}

// Saved turns keep only the finished sentence, so a past reply is matched back
// to the line it came from: topic lines as written, templates with any text in
// place of "@". A template filled with a new keyword is still the same joke.
const SCRIPT_LINE_PATTERNS = buildScriptLinePatterns()

function buildScriptLinePatterns() {
  const patterns = []
  for (const lineSet of [...TOPICS, ...TEMPLATES]) {
    for (const [personaId, linesByLanguage] of Object.entries(lineSet.lines)) {
      for (const lineText of Object.values(linesByLanguage)) {
        patterns.push({
          jokeId: scriptJokeId(lineSet.id, personaId),
          personaId,
          pattern: patternForLine(lineText)
        })
      }
    }
  }
  return patterns
}

function patternForLine(lineText) {
  const escapedText = lineText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const keywordSlot = '.+'
  // The "s" flag lets the keyword slot match any character, line breaks too.
  return new RegExp(`^${escapedText.replace('@', keywordSlot)}$`, 's')
}

// Returns the id of the topic line or template a past reply came from, or null
// for mood lines, model replies and anything else.
export function identifyScriptLine(replyText, personaId) {
  const matchingLine = SCRIPT_LINE_PATTERNS.find(
    line => line.personaId === personaId && line.pattern.test(replyText)
  )
  return matchingLine ? matchingLine.jokeId : null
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

// Current policy:
// 1. a special line, when one applies;
// 2. the mood's own lines not used in the recent chat, unless the mood has no
//    voice of its own here (the plain name, or a topic-first name with a topic);
// 3. the topic line and templates, preferring ones the persona has not used
//    recently, then the one used longest ago.
export function rankCandidates(
  candidates,
  { moodId, personaId, recentChatReplies, recentPersonaReplies }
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
    ...rankScriptLines(scriptLines, recentPersonaReplies, personaId),
    ...remainingMoodLines
  ]
}

// Compared by joke id, not by the finished sentence, so a template filled with
// a different keyword does not look unused.
function rankScriptLines(scriptLines, recentPersonaReplies, personaId) {
  // Newest first, like recentPersonaReplies.
  const recentJokeIds = recentPersonaReplies.map(reply =>
    identifyScriptLine(reply, personaId)
  )
  const lowerPenaltyFirst = (first, second) =>
    recencyPenalty(first.jokeId, recentJokeIds) -
    recencyPenalty(second.jokeId, recentJokeIds)
  // sort is stable, so unused lines keep their generated order.
  return [...scriptLines].sort(lowerPenaltyFirst)
}

// 0 for a line the persona has not used recently. Otherwise, the more recent
// the use, the higher the penalty: the line used last always ranks last, and
// when every line was used, the one used longest ago comes back first.
function recencyPenalty(jokeId, recentJokeIds) {
  const usageIndex = recentJokeIds.indexOf(jokeId)
  if (usageIndex === -1) return 0
  return recentJokeIds.length - usageIndex
}

export function pickScriptedReply(context) {
  const candidates = generateCandidates(context)
  return rankCandidates(candidates, context)[0]
}
