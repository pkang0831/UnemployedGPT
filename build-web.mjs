import { cpSync, readFileSync, writeFileSync } from 'node:fs'

// Only the static client goes into the public output. Leave Railway's dist intact.
cpSync('dist', 'web-dist', { recursive: true })
const file = 'web-dist/index.html'
const html = readFileSync(file, 'utf8')
const entry = '<script type="module" src="main.js"></script>'
if (!html.includes(entry)) throw Error('Unexpected app entry')
writeFileSync(file, html.replace(entry, `<script type="module">
try {
  const response = await fetch('/api/status', { cache: 'no-store' })
  if (response.status === 401) location.replace('/api/invite')
  else if (response.ok && (await response.json()).claude) await import('/main.js')
  else throw Error()
} catch {
  document.body.textContent = 'Connection failed. Reload to retry. 연결에 실패했어요. 새로고침해 주세요.'
}
</script>`))
