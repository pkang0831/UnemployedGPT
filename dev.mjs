import { createBeta } from './server/beta.js'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { createChatApi } from './server/chat-api.js'
import {
  readCredentials, requestClaudeReply, resolveClaudeModel
} from './server/anthropic.js'

// Only these files are served. Add new modules here and to the modulepreload
// links in index.html.
const javascriptModules = [
  'main.js', 'app.js', 'content.js', 'behavior.js', 'safety.js', 'humor.js',
  'model.js', 'storage.js', 'events.js', 'text.js', 'icons.js', 'art.js',
  'share-card.js', 'context.js', 'chat-client.js'
]
const types = new Map([
  ['/index.html', 'text/html'],
  ['/style.css', 'text/css'],
  ...javascriptModules.map(name => ['/' + name, 'text/javascript'])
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
const chatApi = createChatApi({
  beta,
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
  const key = path === '/' ? '/index.html' : path
  if (!types.has(key)) return response.writeHead(404).end()
  try {
    const body = await readFile(new URL('./dist' + key, import.meta.url))
    response.writeHead(200, {
      'Content-Type': types.get(key) + '; charset=utf-8',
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
