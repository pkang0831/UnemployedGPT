import { endpoint } from '../../server/web-proxy.js'

// Share links share one function: the Vercel Hobby plan allows at most 12
// functions per deployment.
const handlers = {
  create: endpoint('shareCreate'),
  delete: endpoint('shareDelete'),
  page: endpoint('sharePage')
}

// vercel.json rewrites /s/<id> to this function, but Vercel keeps the
// original address in req.url, so a shared link arrives as /s/<id> with no
// ?id=. Give the page route the address it expects.
const SHARED_LINK_PATTERN = /^\/s\/([A-Za-z0-9_-]{12})$/

// Otherwise the action is the last path segment.
export default function shares(req, res) {
  const { pathname } = new URL(req.url, 'https://unemployedgpt.invalid')
  const sharedLink = SHARED_LINK_PATTERN.exec(pathname)
  if (sharedLink) {
    const shareId = sharedLink[1]
    req.url = '/api/shares/page?id=' + shareId
    return handlers.page(req, res)
  }
  const action = pathname.split('/').pop()
  const handler = Object.hasOwn(handlers, action) ? handlers[action] : null
  if (!handler) return res.writeHead(404).end()
  return handler(req, res)
}
