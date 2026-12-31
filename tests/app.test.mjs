import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createContext, runInContext } from 'node:vm'

const read = name => readFileSync(new URL('../dist/' + name, import.meta.url), 'utf8')
const html = read('index.html')
const scripts = [html.match(/<script>([\s\S]*?)<\/script>/)[1],read('jokes.js'),read('app.js')]

// Lightweight browser stand-ins for state tests. No rendering, model or network.
function boot(db = new Map()) {
  function element() {
    return {
      value: '', style: {}, dataset: {}, scrollHeight: 0,
      classList: { toggle(){}, remove(){}, add(){} },
      getContext: () => ({ fillRect(){}, clearRect(){} }),
      querySelector: element, get lastChild(){ return element() },
      setAttribute(){}, append(){}, replaceChildren(){}, focus(){}
    }
  }
  const elements = new Map()
  const context = createContext({
    document: {
      documentElement: element(), body: element(), createElement: element,
      querySelector(key) {
        if (!elements.has(key)) elements.set(key,element())
        return elements.get(key)
      },
      addEventListener(){}
    },
    window: {}, matchMedia: () => ({matches:false,addEventListener(){}}),
    localStorage: {getItem:k=>db.get(k),setItem:(k,v)=>db.set(k,v)},
    setTimeout(callback, delay){ if (delay === 470) queueMicrotask(callback) },
    clearTimeout(){}
  })
  const run = code => runInContext(code,context)
  scripts.forEach(run)
  return run
}

test('startup and all 16 automatic names', () => {
  const run = boot()
  assert.equal(run('document.title'),'UnemployedGPT')
  assert.equal(run('new Set(moods.map(r=>r[0])).size'),16)
})
test('retry, punctuation, repetition and rapid questions', () => {
  const run = boot()
  assert.equal(run('moods[decide("why???")][0]'),'ChatWTF')
  assert.equal(run('moods[decide("why",true)][0]'),'ChatPTSD')
  run('chat=[{q:"Same"}]')
  assert.equal(run('moods[decide("same")][0]'),'ChatGTFO')
  assert.equal(run('moods[decide("third")][0]'),'ChatGTFO')
  assert.equal(run('moods[decide("fourth")][0]'),'ShutUpGPT')
})
test('manual pin takes precedence', () => {
  const run = boot()
  assert.equal(run('pinned=2;change(4);document.title'),'ChatBRB')
})
test('scripted coverage across 16 names, 4 personas and both languages', () => {
  const run = boot()
  for(let n=0;n<16;n++) for(let m=0;m<4;m++) for(const ko of [true,false]){
    const args = JSON.stringify({n,m,q:ko?'코드 고쳐줘':'Fix my code'})
    const reply = run('joke('+args+','+ko+')')
    assert.ok(reply?.trim())
    assert.equal(/[가-힣]/.test(reply),ko)
  }
})
test('theme persists across restart', () => {
  const db = new Map()
  boot(db)('chooseAppearance("dark")')
  assert.equal(boot(db)('document.documentElement.dataset.theme'),'dark')
})
test('script fallback, history and temporary chat isolation',async()=>{
  const db = new Map()
  const run = boot(db)
  await run('submit("코드 고쳐줘",2)')
  assert.equal(run('list[0].ai'),false)
  assert.match(run('list[0].a'),/테스트/)
  await run('fresh(true);submit("temporary message",0)')
  assert.equal(boot(db)('list.length'),1)
  assert.ok(!db.get('lazy1').includes('temporary message'))
})
test('a recognized urgent phrase bypasses jokes',async()=>{
  const run = boot()
  await run('submit("emergency",0)')
  assert.equal(run('chat[0].safe'),true)
})
