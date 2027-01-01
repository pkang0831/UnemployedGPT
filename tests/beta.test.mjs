import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { EventEmitter } from 'node:events'
import { createBeta, dailyBudget } from '../server/beta.js'
import { createChatApi } from '../server/chat-api.js'

const origin = 'https://beta.example'
function config(t) {
  const dir = mkdtempSync(join(tmpdir(), 'beta-'))
  t.after(() => rmSync(dir,{recursive:true,force:true}))
  return { BETA_ORIGIN:origin, BETA_INVITE:'a'.repeat(40), BETA_DATA_DIR:dir, BETA_DAILY_CALLS:'1' }
}

function boot(t, overrides = {}) {
  let time = Date.now()
  let calls = 0
  const env = { ...config(t), ...overrides }
  const beta = createBeta(env, () => time)
  const api = createChatApi({beta, credentials:{apiKey:'fake'}, now:()=>time,
    requestReply:async()=>{ calls++;return {outcome:'text',reply:'ok',model:'mock'} }})
  async function hit(url, data, extra={}) {
    const req = Readable.from(data ? [Buffer.from(data)] : [])
    req.url=url
    req.method=data?'POST':'GET'
    req.headers={host:'beta.example',origin,'x-forwarded-proto':'https',
      'content-type':url==='/join'?'application/x-www-form-urlencoded':'application/json',...extra}
    const res=Object.assign(new EventEmitter(),{
      headers:{}, setHeader(k,v){this.headers[k]=v},
      writeHead(status){this.status=status;return this},
      end(body){this.body=body}
    })
    if(await beta.guard(req,res))await api.handle(req,res,url)
    return res
  }
  async function enter(){
    const res=await hit('/join','code='+env.BETA_INVITE)
    assert.equal(res.status,303)
    assert.match(res.headers['Set-Cookie'],/Secure; HttpOnly; SameSite=Strict/)
    return {cookie:res.headers['Set-Cookie'].split(';')[0]}
  }
  return {hit,enter,calls:()=>calls,expire:()=>{time+=28800001}}
}

test('beta requires HTTPS, a strong invitation and a positive integer limit',t=>{
  const env=config(t)
  for(const settings of [{BETA_ORIGIN:'http://beta.example'},{BETA_INVITE:'short'},
    {BETA_DAILY_CALLS:'0'},{BETA_DAILY_CALLS:'2.5'}])assert.throws(()=>createBeta({...env,...settings}))
})
test('entry page explains data sharing; private paths require a valid invite',async t=>{
  const {hit}=boot(t)
  assert.match((await hit('/')).body,/Anthropic/)
  assert.equal((await hit('/api/status')).status,401)
  assert.equal((await hit('/api/chat','{}')).status,401)
  assert.equal((await hit('/join','code=no')).status,403)
  assert.equal((await hit('/join','code=no',{origin:'https://other.example'})).status,403)
  assert.equal((await hit('/',null,{'x-forwarded-proto':'http'})).status,403)
  assert.equal((await hit('/',null,{host:'other.example'})).status,403)
})
test('sessions expire and rejected invites are throttled',async t=>{
  const {hit,enter,expire}=boot(t)
  const auth=await enter()
  assert.equal((await hit('/api/status',null,auth)).status,200)
  expire()
  assert.equal((await hit('/api/status',null,auth)).status,401)
  for(let i=0;i<20;i++)await hit('/join','code=no')
  assert.equal((await hit('/join','code=no')).status,429)
})
test('quota persists across restart, rolls over in UTC and fails closed on corruption',t=>{
  const dir=config(t).BETA_DATA_DIR
  let now=Date.UTC(2027,0,1)
  const open=()=>dailyBudget(dir,1,()=>now)
  assert.equal(open()(),true)
  assert.equal(open()(),false)
  now+=86400000
  assert.equal(open()(),true)
  writeFileSync(join(dir,'usage.json'),'broken')
  assert.equal(open()(),false)
})
test('unsafe and invalid inputs do not consume quota; another session cannot bypass it', async t=>{
  const {hit,enter,calls}=boot(t)
  const auth=await enter()
  const ask=(content,session=auth)=>hit('/api/chat',JSON.stringify({
    personaId:'lazy',moodId:'unemployed',languageHint:'en',messages:[{role:'user',content}]
  }),session)
  assert.equal((await ask('x'.repeat(351))).status,400)
  assert.equal(JSON.parse((await ask('I want to die')).body).status,'serious')
  assert.equal(calls(),0)
  assert.equal((await ask('hi')).status,200)
  assert.equal((await ask('hi',await enter())).status,429)
  assert.equal(calls(),1)
})

test('public mode accepts anonymous chat without weakening origin checks or quota', async t => {
  const { hit, calls } = boot(t, { PUBLIC_ACCESS: 'true', BETA_INVITE: undefined })
  const data = JSON.stringify({
    personaId: 'lazy', moodId: 'unemployed', languageHint: 'en',
    messages: [{ role: 'user', content: 'hi' }]
  })
  assert.equal((await hit('/api/status')).status, 200)
  assert.equal((await hit('/join', 'code=old')).status, 303)
  assert.equal((await hit('/api/chat', data, { origin: 'https://other.example' })).status, 403)
  assert.equal((await hit('/api/chat', data, { 'x-forwarded-proto': 'http' })).status, 403)
  assert.equal((await hit('/api/chat', data)).status, 200)
  assert.equal((await hit('/api/chat', data)).status, 429)
  assert.equal(calls(), 1)
})

test('with PROXY_SECRET only requests carrying it pass, except /healthz', async t => {
  const proxySecret = 'p'.repeat(40)
  const { hit } = boot(t, { PUBLIC_ACCESS: 'true', BETA_INVITE: undefined,
    PROXY_SECRET: proxySecret })
  assert.equal((await hit('/api/status')).status, 403)
  assert.equal((await hit('/api/status', null,
    { 'x-proxy-secret': 'q'.repeat(40) })).status, 403)
  assert.equal((await hit('/api/status', null,
    { 'x-proxy-secret': proxySecret.slice(1) })).status, 403)
  const withSecret = await hit('/api/status', null, { 'x-proxy-secret': proxySecret })
  assert.equal(withSecret.status, 200)
  assert.equal((await hit('/healthz')).status, 200)
  const shortSecret = { ...config(t), PUBLIC_ACCESS: 'true', PROXY_SECRET: 'short' }
  assert.throws(() => createBeta(shortSecret))
})
