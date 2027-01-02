import { endpoint } from '../../server/web-proxy.js'

// The owner dashboard's three paths share one function: the Vercel Hobby plan
// allows at most 12 functions per deployment.
const handlers = {
  dashboard: endpoint('ownerDashboard'),
  claude: endpoint('ownerClaude'),
  expenses: endpoint('ownerExpenses')
}

// The action is the last path segment.
export default function owner(req, res) {
  const action = new URL(req.url, 'https://unemployedgpt.invalid').pathname
    .split('/')
    .pop()
  const handler = Object.hasOwn(handlers, action) ? handlers[action] : null
  if (!handler) return res.writeHead(404).end()
  return handler(req, res)
}
