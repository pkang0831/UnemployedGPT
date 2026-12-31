import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'

// Only these files are served. Add new modules here and to the modulepreload
// links in index.html.
const javascriptModules = [
  'main.js', 'app.js', 'content.js', 'behavior.js', 'safety.js', 'humor.js',
  'model.js', 'storage.js', 'events.js', 'text.js', 'icons.js', 'art.js',
  'share-card.js'
]
const types = new Map([
  ['/index.html', 'text/html'],
  ['/style.css', 'text/css'],
  ...javascriptModules.map(name => ['/' + name, 'text/javascript'])
])
const port = Number(process.env.PORT || 4173)
createServer(async (request, response) => {
  const path = request.url.split('?')[0]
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
}).listen(port, '127.0.0.1', () => console.log('http://127.0.0.1:' + port))
