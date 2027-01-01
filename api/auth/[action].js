import { endpoint } from '../../server/web-proxy.js'

// The four login paths share one function: the Vercel Hobby plan allows at
// most 12 functions per deployment. vercel.json rewrites /auth/google and
// /auth/callback to /api/auth/google and /api/auth/callback.
const handlers = {
  google: endpoint('google'),
  callback: endpoint('callback'),
  email: endpoint('email'),
  logout: endpoint('logout')
}

// The action is the last path segment, in the original or rewritten address.
export default function auth(req, res) {
  const action = new URL(req.url, 'https://unemployedgpt.invalid').pathname
    .split('/')
    .pop()
  const handler = Object.hasOwn(handlers, action) ? handlers[action] : null
  if (!handler) return res.writeHead(404).end()
  return handler(req, res)
}
