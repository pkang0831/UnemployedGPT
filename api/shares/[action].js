import { endpoint } from '../../server/web-proxy.js'

// Share links share one function: the Vercel Hobby plan allows at most 12
// functions per deployment. vercel.json rewrites /s/<id> to /api/shares/page.
const handlers = {
  create: endpoint('shareCreate'),
  delete: endpoint('shareDelete'),
  page: endpoint('sharePage')
}

// The action is the last path segment of the rewritten address.
export default function shares(req, res) {
  const action = new URL(req.url, 'https://unemployedgpt.invalid').pathname
    .split('/')
    .pop()
  const handler = Object.hasOwn(handlers, action) ? handlers[action] : null
  if (!handler) return res.writeHead(404).end()
  return handler(req, res)
}
