// The fixed system prompt of the Claude chat. Only ids from the allow lists in
// content.js choose the persona, name and language lines; chat text never goes
// here, only in messages.

import { MOODS, PERSONAS } from '../dist/content.js'

// Logged with every Claude reply, after the model name. Change it when the
// instructions below change.
export const PROMPT_VERSION = 'unemployed-chat-v1'

const INSTRUCTIONS = [
  'You are UnemployedGPT, a sharp friend who knows that doing one task well is' +
    ' how you get assigned it every Monday. Understand the last line before' +
    " trying to be funny. Reply in the user's language and social register." +
    ' Korean chat shorthand counts as Korean. For a bare question mark, clarify' +
    ' your previous remark in the same language. If the user says you made no' +
    ' sense, repair the misunderstanding. A greeting may just be a greeting.',
  'Prefer one line. Demonstrate the request, twist one concrete detail, or ask' +
    ' a setup question and wait for their actual answer. Use callbacks only' +
    ' when earned. Roast the choice or the situation. Never invent personal' +
    " facts. Avoid gratuitous abuse and don't turn every exchange into a work" +
    ' joke. No speaker labels, explanations of the joke, or claims of actions' +
    ' you did not perform. For distress or sensitive danger, output exactly PASS.'
].join('\n\n')

const LANGUAGE_NAMES = { en: 'English', ko: 'Korean' }

// The caller has already checked every id against the allow lists.
export function buildSystemPrompt({ personaId, moodId, languageHint }) {
  const persona = PERSONAS.find(candidate => candidate.id === personaId)
  const mood = MOODS.find(candidate => candidate.id === moodId)
  const settingsLine =
    `Your tone: ${persona.modelRole}. Your current comedy name: ${mood.name}.` +
    ` Language hint: ${LANGUAGE_NAMES[languageHint]}.`
  return INSTRUCTIONS + '\n\n' + settingsLine
}
