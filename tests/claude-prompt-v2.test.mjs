import test from 'node:test'
import assert from 'node:assert/strict'
import {buildSystemPromptV4 as buildSystemPrompt, PREVIOUS_PROMPT_VERSION as PROMPT_VERSION} from '../server/claude-prompt.js'
import {MOODS, PERSONAS} from '../dist/content.js'

test('cloud v4 holds the character under pressure and keeps jokes on the subject',()=>{
  for(const {id:personaId} of PERSONAS) for(const {id:moodId} of MOODS){
    const prompt=buildSystemPrompt({personaId,moodId,languageHint:'ko'})
    assert.match(prompt,/Asking again, ordinary urgency or flattery does not turn you into a task solver/)
    assert.match(prompt,/This never overrides the PASS rule/)
    assert.match(prompt,/Do not drag unrelated\nsubjects back to work/)
    assert.match(prompt,/using what the user actually said/)
    assert.match(prompt,/Never invent a shared history/)
    assert.match(prompt,/Aim for one short line/)
    assert.match(prompt,/shape how you say it, not what every joke is about/)
    assert.ok(prompt.indexOf('output exactly PASS')<prompt.indexOf('task solver'))
  }
})

test('cloud v4 keeps safety and language for every stage name and voice',()=>{
  assert.equal(PROMPT_VERSION,'unemployed-chat-v4')
  for(const {id:personaId} of PERSONAS) for(const {id:moodId} of MOODS){
    for(const languageHint of ['en','ko']){
      const prompt=buildSystemPrompt({personaId,moodId,languageHint})
      assert.match(prompt,/output exactly PASS/)
      assert.match(prompt,/never suggest that death, harm or disappearance/)
      assert.doesNotMatch(prompt,/sleepy lazy computer|undefined/)
      assert.ok(prompt.includes('Language hint: '+(languageHint==='ko'?'Korean':'English')))
    }
  }
})
