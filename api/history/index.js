import { endpoint } from '../../server/web-proxy.js'

const readHistory = endpoint('historyRead')
const saveHistory = endpoint('historySave')

// GET reads the account's history; POST saves turns to it.
export default function history(req, res) {
  return req.method === 'POST' ? saveHistory(req, res) : readHistory(req, res)
}
