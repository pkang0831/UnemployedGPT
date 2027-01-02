import { createBeta } from './server/beta.js'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { createChatApi } from './server/chat-api.js'
import { createAuth } from './server/auth.js'
import { createSupabaseClient, readSupabaseConfig } from './server/supabase.js'
import { createQuota, readBudgets, readFreeReplyLimits } from './server/quota.js'
import { createBilling } from './server/billing.js'
import { createHistory } from './server/history.js'
import { createAnalytics, readOwnerUserIds } from './server/analytics.js'
import { createOwner } from './server/owner.js'
import { createShares } from './server/shares.js'
import { createStripeClient, readStripeConfig } from './server/stripe.js'
import {
  readCredentials, requestClaudeReply, resolveClaudeModel
} from './server/anthropic.js'

// Only these files are served. Add new modules here and to the modulepreload
// links in index.html.
const javascriptModules = [
  'main.js', 'app.js', 'content.js', 'behavior.js', 'safety.js', 'humor.js',
  'model.js', 'storage.js', 'events.js', 'text.js', 'icons.js', 'art.js',
  'share-card.js', 'context.js', 'chat-client.js', 'account-client.js',
  'analytics-schema.js', 'analytics.js', 'analytics-client.js', 'version.js',
  'share-client.js', 'share-keys.js',
  // Scripts of other pages: the owner dashboard and a shared conversation.
  'owner.js', 'share-page.js'
]
// Static marketing pages without scripts (docs/blog.md): dist/blog/<slug>.html.
const blogPosts = [
  'unlock-all-16', 'field-guide-useless-ai', 'how-we-built-a-useless-ai',
  'ai-took-your-job'
]
const types = new Map([
  ['/index.html', 'text/html'],
  ['/privacy.html', 'text/html'],
  ['/owner.html', 'text/html'],
  // The image link previews show for a shared conversation and the blog.
  ['/og.png', 'image/png'],
  ['/style.css', 'text/css'],
  ['/useless-ai.html', 'text/html'],
  ['/blog/index.html', 'text/html'],
  ...blogPosts.map(slug => [`/blog/${slug}.html`, 'text/html']),
  ['/robots.txt', 'text/plain'],
  ['/sitemap.xml', 'application/xml'],
  ...javascriptModules.map(name => ['/' + name, 'text/javascript'])
])
// Pages served at an address without .html. vercel.json has the same rewrites.
const pageFiles = new Map([
  ['/', '/index.html'], ['/privacy', '/privacy.html'], ['/owner', '/owner.html'],
  ['/useless-ai', '/useless-ai.html'],
  ['/blog', '/blog/index.html'], ['/blog/', '/blog/index.html'],
  ...blogPosts.map(slug => [`/blog/${slug}`, `/blog/${slug}.html`]),
  ...blogPosts.map(slug => [`/blog/${slug}/`, `/blog/${slug}.html`])
])
const port = Number(process.env.PORT || 4173)
// The Claude chat, for local testing. The key and the model come from the
// environment only; a model that is not allowed stops the server here.
const credentials = readCredentials(process.env)
let claudeModel
try {
  claudeModel = resolveClaudeModel(process.env)
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
const beta = process.argv.includes('--beta') ? createBeta(process.env) : null
if (beta && !credentials?.apiKey) throw Error('Beta requires ANTHROPIC_API_KEY')
// Login exists only on the hosted app, behind beta.guard. Without the
// SUPABASE_* settings /api/me says there is no login.
const supabaseConfig = beta ? readSupabaseConfig(process.env) : null
const supabase = supabaseConfig && createSupabaseClient(supabaseConfig)
// Buying credits needs login too. Without the STRIPE_* settings it is hidden.
const stripeConfig = supabase ? readStripeConfig(process.env) : null
const auth = createAuth({
  supabase,
  siteOrigin: supabaseConfig?.siteOrigin,
  now: () => Date.now(),
  creditsForSale: Boolean(stripeConfig),
  log: line => console.log(line)
})
// With login set up, free replies, credits and the USD budgets replace the
// beta's daily call budget. A wrong budget or free reply setting stops the
// server here.
let budgets = null
let freeLimits = null
try {
  budgets = readBudgets(process.env)
  freeLimits = readFreeReplyLimits(process.env)
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
const quota = supabase && createQuota({
  supabase,
  auth,
  freeLimits,
  addressKey: process.env.PROXY_SECRET || null,
  budgets
})
if (quota) {
  console.log(budgetSummary(budgets))
  console.log(freeReplySummary(freeLimits))
}
const billing = stripeConfig && createBilling({
  stripe: createStripeClient(stripeConfig),
  webhookSecret: stripeConfig.webhookSecret,
  supabase,
  auth,
  siteOrigin: supabaseConfig.siteOrigin,
  now: () => Date.now(),
  log: line => console.log(line)
})
if (stripeConfig) console.log(`Buying credits: Stripe ${stripeConfig.mode} mode`)
const history = supabase && createHistory({
  supabase,
  auth,
  log: line => console.log(line)
})
// Usage stats from the page, only where login is set up (the hosted app).
let ownerUserIds = []
try {
  ownerUserIds = readOwnerUserIds(process.env)
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
const analytics = supabase && createAnalytics({
  supabase,
  auth,
  ownerUserIds,
  now: () => Date.now(),
  log: line => console.log(line)
})
// Share links, only where login is set up (the hosted app).
const shares = supabase && createShares({
  supabase,
  auth,
  siteOrigin: supabaseConfig.siteOrigin,
  now: () => Date.now(),
  log: line => console.log(line)
})
// The owner dashboard's API, only where login is set up.
const owner = supabase && createOwner({
  supabase,
  auth,
  ownerUserIds,
  budgets,
  now: () => Date.now(),
  log: line => console.log(line)
})
const chatApi = createChatApi({
  beta,
  quota,
  port,
  credentials,
  model: claudeModel,
  requestReply: requestClaudeReply,
  now: () => Date.now(),
  log: line => console.log(line)
})

createServer(async (request, response) => {
  if (beta) {
    try {
      if (!await beta.guard(request, response)) return
    } catch {
      response.writeHead(400).end()
      return
    }
  }
  const path = request.url.split('?')[0]
  if (chatApi.handles(path)) return chatApi.handle(request, response, path)
  if (auth.handles(path)) return auth.handle(request, response, path)
  if (billing?.handles(path)) return billing.handle(request, response, path)
  if (history?.handles(path)) return history.handle(request, response, path)
  if (analytics?.handles(path)) return analytics.handle(request, response, path)
  if (owner?.handles(path)) return owner.handle(request, response, path)
  if (shares?.handles(path)) return shares.handle(request, response, path)
  const key = pageFiles.get(path) ?? path
  if (!types.has(key)) return response.writeHead(404).end()
  try {
    const body = await readFile(new URL('./dist' + key, import.meta.url))
    response.writeHead(200, {
      // Text files say their character set; the PNG has none.
      'Content-Type': types.get(key).startsWith('image/')
        ? types.get(key)
        : types.get(key) + '; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    })
    response.end(body)
  } catch {
    response.writeHead(500).end('Could not read asset')
  }
}).listen(port, beta ? '0.0.0.0' : '127.0.0.1', () => {
  const claudeState = credentials
    ? `ready (${claudeModel})`
    : `off (no ANTHROPIC_API_KEY; model would be ${claudeModel})`
  console.log((beta?.origin ?? 'http://127.0.0.1:' + port) + '  Claude chat: ' + claudeState)
})

// "Free replies per UTC day: 20 per account, 20 per browser, 60 per address,
// 500 in all"
function freeReplySummary({ perAccount, perBrowser, perAddress, total }) {
  return `Free replies per UTC day: ${perAccount} per account, ` +
    `${perBrowser} per browser, ${perAddress} per address, ${total} in all`
}

// "Budgets (alert only): free 5 USD/day, total 20 USD/day, 300 USD/month"
function budgetSummary(budgets) {
  const { freeDayNanoUsd, totalDayNanoUsd, totalMonthNanoUsd, enforce } = budgets
  // For reading only; the budgets themselves stay whole nano-dollars.
  const usd = nanoUsd => (nanoUsd === null ? 'none' : nanoUsd / 1e9 + ' USD')
  return `Budgets (${enforce ? 'enforced' : 'alert only'}): ` +
    `free ${usd(freeDayNanoUsd)}/day, total ${usd(totalDayNanoUsd)}/day, ` +
    `${usd(totalMonthNanoUsd)}/month`
}
