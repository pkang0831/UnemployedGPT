import test from 'node:test'
import assert from 'node:assert/strict'
import {buildSystemPrompt, PROMPT_VERSION} from '../server/claude-prompt.js'
import {MOODS, PERSONAS} from '../dist/content.js'

test('cloud v2 keeps safety and language for every stage name and voice',()=>{
  assert.equal(PROMPT_VERSION,'unemployed-chat-v2')
  for(const {id:personaId} of PERSONAS) for(const {id:moodId} of MOODS){
    for(const languageHint of ['en','ko']){
      const prompt=buildSystemPrompt({personaId,moodId,languageHint})
      assert.match(prompt,/output exactly PASS/)
      assert.doesNotMatch(prompt,/sleepy lazy computer|undefined/)
      assert.ok(prompt.includes('Language hint: '+(languageHint==='ko'?'Korean':'English')))
    }
  }
})
