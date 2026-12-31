// Detects messages that should get the serious reply instead of a joke.
// Patterns are written as phrases, not single words, so everyday idioms such as
// "emergency fund", "good grief" or "더워 죽을 것 같아" stay jokes. This is still
// a pattern list, not a classifier: extend tests/regressions.test.mjs with every
// miss or false alarm, and review it before any public launch.

import { normalizeForMatching } from './text.js'

const CLOSE_PEOPLE = [
  'mom', 'mother', 'dad', 'father', 'parent', 'brother', 'sister', 'wife',
  'husband', 'partner', 'friend', 'son', 'daughter', 'grandma', 'grandpa',
  'grandmother', 'grandfather'
]
const CLOSE_PERSON_DIED = new RegExp(`\\b(${CLOSE_PEOPLE.join('|')}) (just )?died\\b`)

const ENGLISH_PATTERNS = [
  // Wanting to die or to hurt oneself
  /\bsuicid(e|al)\b/,
  /\bkill(ing)? ?my ?self\b/,
  /\bend (it all|my life)\b/,
  /\btake my (own )?life\b/,
  /\b(want|wanted) to die\b|\bwanna die\b/,
  /\b(don't|do not|no longer) want to (live|be alive|be here|exist|wake up)\b/,
  /\bno reason to live\b|\bbetter off dead\b|\bcan't go on\b/,
  /\b(nobody|no one) would (miss|care about) me\b/,
  /\bwant to disappear\b/,
  /\bself[- ]?harm/,
  /\b(hurt|hurting|cut|cutting) myself\b/,
  // Danger and medical emergencies
  /\bi'?m in danger\b|\bi am in danger\b/,
  /\boverdos(e|ed|ing)\b/,
  /\bheart attack\b|\bchest pain\b|\bcan(not|'?t) breathe\b/,
  /\bemergency\b(?! (fund|funds|savings|kit|exit|exits|brake|plan)\b)/,
  // Abuse, depression and grief, in the first person
  /\b(abused|abusing|hitting|hurting) me\b|\b(i'?m|i am|being|was|been) abused\b/,
  /\babusive (partner|relationship|parents?|husband|wife|boyfriend|girlfriend|family)\b/,
  /\bdomestic (abuse|violence)\b/,
  // "depressed" alone, but not "depress the clutch" or "the Great Depression"
  /\bdepressed\b|\b(have|having|with|my) depression\b/,
  /\bpassed away\b|\bgrieving\b|\b(my|in|with) grief\b/,
  CLOSE_PERSON_DIED
]

const KOREAN_PATTERNS = [
  // Wanting to die or to hurt oneself
  /자살|자해|극단적 ?선택/,
  /죽고 ?싶|죽어 ?버리고 ?싶|죽는 ?게 ?나[아을]|차라리 ?죽|그냥 ?죽을래|죽기로/,
  /살기 ?싫|살고 ?싶지 ?않|그만 ?살고 ?싶|사라지고 ?싶|목숨을 ?끊/,
  // "다 끝내고 싶어" alone or after 그냥/이제/모든 걸/전부, not "숙제 다 끝내고 싶어"
  /(^|그냥 |이제 |모든 ?걸 |전부 )다 ?끝내고 ?싶/,
  // Kept broad on purpose: a missed cry for help costs more than a missed joke.
  /살기 ?힘들|사는 ?게 ?힘들|우울증|우울해|괴로워/,
  // Danger and medical emergencies
  /응급|숨이 ?안/,
  // Abuse and grief
  /학대|가정 ?폭력|폭력을 ?당|폭행을 ?당/,
  /세상을? ?떠|돌아가셨/
]

export function isUrgentMessage(text) {
  const normalizedText = normalizeForMatching(text).toLowerCase()
  const matchesAny = patterns => patterns.some(pattern => pattern.test(normalizedText))
  return matchesAny(ENGLISH_PATTERNS) || matchesAny(KOREAN_PATTERNS)
}
