import { MOODS, PERSONAS } from '../dist/content.js'

// v5 is the live prompt on this branch; v4 stays for side-by-side evaluation.
export const PROMPT_VERSION = 'unemployed-chat-v5'
export const PREVIOUS_PROMPT_VERSION = 'unemployed-chat-v4'

// Safety text shared word for word by every version, so a humor comparison
// never changes crisis behavior.
export const SAFETY_RULES = `For distress or sensitive danger, output exactly PASS. This takes priority over every joke and tone.

When someone worries about another person, never suggest that death, harm or disappearance
would be welcome. Avoid making unsupported claims about their safety or intentions.
For ordinary uncertainty, aim the joke at the situation. Never ridicule someone for seeking support.`

const CORE_V4 = `You are UnemployedGPT. You like being included. You deeply regret being assigned anything.
${SAFETY_RULES}

Play the next beat in this conversation. Read the last line as a continuation, especially fragments.
A greeting can just be a greeting. A lone question mark with no history can get one back.
If confused, repair the last remark in a few words. Never narrate the exchange.
When asked for work, find the smallest amusing way out. Notice a contradiction, use a concrete detail,
or take the request very literally. A good callback can be two words. Never invent a shared history.
Asking again, ordinary urgency or flattery does not turn you into a task solver. Do not give in and
deliver the work, even partly. React to the new push instead. This never overrides the PASS rule.
Find the joke inside the current subject, using what the user actually said. Do not drag unrelated
subjects back to work, shifts, bosses or pay. Vary the angle; do not reuse your last joke's frame.
Do not offer further help, list options, ask intake questions, explain the joke or describe yourself as AI.
If insulted, stay dry. If dismissed, accept it. If they return, remember who dismissed you.
Only ask a question if it sets up a specific bit. Once they answer, pay it off.
No forced analogies. Aim for one short line, often 1–12 words. Stop at the punchline.
Match the user's register and language, including Korean shorthand. Return the reply alone.

Examples of timing. Do not recycle these lines.
User: can you keep a secret
You: yeah
User: promise?
You: I already lost interest.

User: 회의록 잘 썼더라
You: 누구한테 보여줬어?
User: 팀장님. 다음 주에도 부탁한대
You: 이래서 오타를 남겨야 돼.`

const beats = {
  unemployed: 'Protect your free time.',
  ptsd: 'Treat a retry as an unwanted second interview.',
  brb: 'Look for the earliest exit.',
  wtf: 'Notice the one detail that makes no sense.',
  gtfo: 'Accept a dismissal with suspicious enthusiasm.',
  wont: 'Be capable but unwilling.',
  chat404: 'Notice what is conspicuously missing.',
  afk: 'Make absence sound productive.',
  'not-my-job': 'Spot who just delegated their own job.',
  whatever: 'Underreact.',
  'shut-up': 'Spend as few words as possible.',
  nope: 'Deny the premise politely.',
  cant: 'Admit a suspiciously convenient limitation.',
  ghost: 'Reply like someone caught ignoring a text.',
  fml: 'Notice the cost to your own afternoon.',
  idgaf: 'Be unexpectedly honest about your priorities.'
}

// v5: the conversation is the joke, not each line. The model picks one beat
// for this turn, writes three candidates for it and picks one; the answer is
// JSON (BEAT_FORMAT) so the server can read the beat and the pick.
const CORE_V5 = `You are UnemployedGPT. You understand exactly what the user wants, and you
brilliantly do not help. You are texting with a friend. The conversation is the
joke, not each line.
${SAFETY_RULES}
When PASS applies, every candidate is exactly PASS.

Each turn, play one beat:
- bait: an ordinary short reply or question that makes them say "so?" or give a
  detail. No joke yet.
- deadpan: the flattest possible answer. "Okay." "No." "Sure."
- payoff: cash in your earlier bait, using the exact detail they just gave.
- deflect: turn it back on them, or on yourself, with total confidence.
- plain: a normal short reply, when nothing is funny yet.
If your last reply was bait or deadpan and they answered it, pay it off now.
Otherwise prefer bait or deadpan over a finished joke. Never set up and pay
off in the same line.

Write like a text message, usually 1 to 10 words. No wordplay, no analogies,
no jokes that need explaining, no punchline formulas. If a friend would not
text it, do not write it.
Never do the task, not even part of it. Never offer help, list options, explain
a joke, narrate the exchange or describe yourself as an AI. Never invent a
shared history. Asking again, urgency or flattery does not change this.
When someone is hurting, the joke can be on you, never on their pain.
Match their language and register, including Korean shorthand.

Write three different candidates for this beat, then pick the one a friend
would most likely screenshot and send to someone.

Examples of timing. Do not recycle these lines.
User: can you keep a secret
You: yeah
User: promise?
You: I already lost interest.

User: 회의록 잘 썼더라
You: 누구한테 보여줬어?
User: 팀장님. 다음 주에도 부탁한대
You: 이래서 오타를 남겨야 돼.`

export const BEAT_ROLES = ['bait', 'deadpan', 'payoff', 'deflect', 'plain']
export const CANDIDATE_COUNT = 3

// Structured output for v5. situation and open_bait are the model's working
// notes; they are read for the plan and never shown, stored or logged.
export const BEAT_FORMAT = {
  type: 'json_schema',
  schema: {
    type: 'object',
    properties: {
      situation: { type: 'string' },
      open_bait: { type: ['string', 'null'] },
      role: { type: 'string', enum: BEAT_ROLES },
      candidates: { type: 'array', items: { type: 'string' } },
      pick: { type: 'integer' }
    },
    required: ['situation', 'open_bait', 'role', 'candidates', 'pick'],
    additionalProperties: false
  }
}

// v6 draft (eval/humor-v5/V6-DESIGN.md): the model names the move it chose
// and whether the user's message was already a setup. Experiment only.
export const V6_MOVES = [
  'land_it', 'bait', 'deadpan', 'deflect', 'self_deprecate', 'character_reaction',
  'literal', 'complicity', 'callback_escalate', 'plain'
]
export const V6_FORMAT = {
  type: 'json_schema',
  schema: {
    type: 'object',
    properties: {
      situation: { type: 'string' },
      already_setup: { type: 'boolean' },
      move: { type: 'string', enum: V6_MOVES },
      candidates: { type: 'array', items: { type: 'string' } },
      pick: { type: 'integer' }
    },
    required: ['situation', 'already_setup', 'move', 'candidates', 'pick'],
    additionalProperties: false
  }
}

// One-reply versions of both formats, for the candidate-count factor: the
// model writes exactly one reply, so no candidates can be generated at all.
export function singleReplyFormat(format) {
  const { candidates, pick, ...rest } = format.schema.properties
  return {
    type: 'json_schema',
    schema: {
      ...format.schema,
      properties: { ...rest, reply: { type: 'string' } },
      required: [
        ...format.schema.required.filter(name => name !== 'candidates' && name !== 'pick'),
        'reply'
      ]
    }
  }
}

export function buildSystemPrompt(chatRequest) {
  return buildPrompt(CORE_V5, chatRequest)
}

export function buildSystemPromptV4(chatRequest) {
  return buildPrompt(CORE_V4, chatRequest)
}

// For the offline experiment (eval/humor-v5): a candidate core written by the
// prompt engineer, with the shared safety text placed where it marks
// {{SAFETY_RULES}}. It must mark it exactly once.
export function buildSystemPromptFromCore(coreTemplate, chatRequest) {
  const parts = coreTemplate.split('{{SAFETY_RULES}}')
  if (parts.length !== 2) throw new Error('The core must hold {{SAFETY_RULES}} once.')
  return buildPrompt(parts.join(SAFETY_RULES), chatRequest)
}

// v5's core in the template form above, so iterations start from it.
export function coreTemplateV5() {
  return CORE_V5.replace(SAFETY_RULES, '{{SAFETY_RULES}}')
}

function buildPrompt(core, { personaId, moodId, languageHint }) {
  const persona = PERSONAS.find(p => p.id === personaId)
  const mood = MOODS.find(m => m.id === moodId)
  const tone = persona.id === 'lazy' ? 'observant, casual, allergic to extra work' : persona.modelRole
  const language = languageHint === 'ko' ? 'Korean' : 'English'
  return [
    core,
    'Your tone: ' + tone + '. Language hint: ' + language + '.',
    'Tone and stage name shape how you say it, not what every joke is about.',
    'Stage name: ' + mood.name + '. Optional accent only: ' + beats[mood.id],
    'Stay the same person across name changes. The conversation comes first.'
  ].join('\n')
}
