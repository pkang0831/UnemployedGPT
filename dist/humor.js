// Scripted humor in two steps: generate every candidate line for the current
// topic, mood and persona, then rank them. Generation does not decide which line
// wins; ranking holds that policy, so a future ranker can replace it.

import { MOODS, TOPICS, TEMPLATES, SPECIAL_LINES } from './content.js'
import { LONG_PROMPT_LENGTH, PUNCTUATION_PILE_PATTERN } from './behavior.js'
import { normalizeForMatching, isSamePrompt } from './text.js'

// Logged with every scripted reply. Change the generator version when the way
// candidates are built changes, and the ranking version when the order changes.
export const SCRIPTED_GENERATOR_VERSION = 'scripted-v1'
export const RANKING_POLICY_VERSION = 'recency-v1'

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

// A translation shares its joke id; a pair with a different punchline in each
// language (jokePerLanguage) gets one id per language.
export function jokeIdFor(baseId, linePair, language) {
  return linePair.jokePerLanguage ? `${baseId}.${language}` : baseId
}

// A topic line or template has one base id per persona.
function scriptBaseId(lineSetId, personaId) {
  return `${lineSetId}.${personaId}`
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
      jokeId: jokeIdFor(specialLine.id, specialLine, language),
      text: specialLine[language],
      source: 'special',
      moodId
    })
  }

  const mood = MOODS.find(candidateMood => candidateMood.id === moodId)
  for (const line of mood.lines) {
    candidates.push({
      jokeId: jokeIdFor(line.id, line, language),
      text: line[language],
      source: 'mood',
      moodId
    })
  }

  const topic = findTopic(prompt)
  if (topic) {
    const linePair = topic.lines[personaId]
    candidates.push({
      jokeId: jokeIdFor(scriptBaseId(topic.id, personaId), linePair, language),
      text: linePair[language],
      source: 'topic',
      topicId: topic.id,
      personaId
    })
  }

  const keywordCharacters = Array.from(extractKeyword(prompt))
  const keyword = keywordCharacters.slice(0, KEYWORD_MAX_CHARACTERS).join('')
  for (const template of TEMPLATES) {
    const linePair = template.lines[personaId]
    candidates.push({
      jokeId: jokeIdFor(scriptBaseId(template.id, personaId), linePair, language),
      text: linePair[language].replace('@', () => keyword),
      source: 'template',
      personaId
    })
  }

  return candidates
}

// Storage v1 kept only the finished sentence, so migration matches a saved reply
// back to the line it came from: mood and special lines as written, topic lines
// and templates of the turn's persona with any text in place of "@".
const LINE_PATTERNS = buildLinePatterns()

function buildLinePatterns() {
  const patterns = []
  const addPair = (baseId, linePair, personaId) => {
    for (const language of ['en', 'ko']) {
      patterns.push({
        jokeId: jokeIdFor(baseId, linePair, language),
        personaId,
        pattern: patternForLine(linePair[language])
      })
    }
  }
  const moodLines = MOODS.flatMap(mood => mood.lines)
  for (const line of [...moodLines, ...Object.values(SPECIAL_LINES)]) {
    addPair(line.id, line, null)
  }
  for (const lineSet of [...TOPICS, ...TEMPLATES]) {
    for (const [personaId, linePair] of Object.entries(lineSet.lines)) {
      addPair(scriptBaseId(lineSet.id, personaId), linePair, personaId)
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

// Returns the joke id of a saved scripted reply, or null for model replies and
// anything else that is not a current line.
export function identifyJokeId(replyText, personaId) {
  const matchingLine = LINE_PATTERNS.find(line =>
    (line.personaId === null || line.personaId === personaId) &&
    line.pattern.test(replyText)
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

// Current policy, comparing joke ids, never finished sentences:
// 1. a special line, when one applies;
// 2. the mood's own lines not used in the recent chat, unless the mood has no
//    voice of its own here (the plain name, or a topic-first name with a topic);
// 3. the topic line and templates, preferring ones the persona has not used
//    recently, then the one used longest ago.
export function rankCandidates(
  candidates,
  { moodId, recentChatJokeIds, recentPersonaJokeIds }
) {
  const specialLines = candidates.filter(candidate => candidate.source === 'special')
  const moodLines = candidates.filter(candidate => candidate.source === 'mood')
  const scriptLines = candidates.filter(
    candidate => candidate.source === 'topic' || candidate.source === 'template'
  )

  const hasTopic = candidates.some(candidate => candidate.source === 'topic')
  const moodHasVoice =
    moodId !== 'unemployed' && !(TOPIC_FIRST_MOOD_IDS.includes(moodId) && hasTopic)

  const isFreshInChat = candidate => !recentChatJokeIds.includes(candidate.jokeId)
  const freshMoodLines = moodHasVoice ? moodLines.filter(isFreshInChat) : []
  const remainingMoodLines = moodLines.filter(line => !freshMoodLines.includes(line))

  return [
    ...specialLines,
    ...freshMoodLines,
    ...rankScriptLines(scriptLines, recentPersonaJokeIds),
    ...remainingMoodLines
  ]
}

// recentPersonaJokeIds is newest first. A template filled with a different
// keyword has the same id, so it does not look unused.
function rankScriptLines(scriptLines, recentPersonaJokeIds) {
  const lowerPenaltyFirst = (first, second) =>
    recencyPenalty(first.jokeId, recentPersonaJokeIds) -
    recencyPenalty(second.jokeId, recentPersonaJokeIds)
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

// All candidates, best first. The ranking has no randomness: the first one is
// always the reply.
export function rankScriptedReplies(context) {
  return rankCandidates(generateCandidates(context), context)
}

export function pickScriptedReply(context) {
  return rankScriptedReplies(context)[0]
}
