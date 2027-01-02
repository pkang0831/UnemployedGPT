// The server's only requests to Supabase: Auth for logging in and the Data
// API for login sessions, free reply counts, credits and chat history. Both
// keys come from the environment and are sent only to SUPABASE_URL. Like
// anthropic.js, it never reads an error body, which could echo what the user
// typed.

export const SUPABASE_TIMEOUT_MS = 8_000

const SUPABASE_URL_PATTERN = /^https:\/\/[a-z0-9]{20}\.supabase\.co$/
const PUBLISHABLE_KEY_PATTERN = /^sb_publishable_[A-Za-z0-9_-]{10,200}$/
const SECRET_KEY_PATTERN = /^sb_secret_[A-Za-z0-9_-]{10,200}$/
export const CHAT_TURN_COLUMNS = [
  'turn_id', 'chat_id', 'created_at', 'language', 'persona_id', 'mood_id',
  'prompt', 'reply', 'generator', 'joke_id', 'retry_of_turn_id', 'vote'
]

// null when login is not set up. Setting only some of the four values, or a
// value of the wrong form, stops the server at start.
export function readSupabaseConfig(env) {
  const names = [
    'SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_SECRET_KEY', 'SITE_ORIGIN'
  ]
  const setNames = names.filter(name => env[name])
  if (setNames.length === 0) return null
  if (setNames.length !== names.length) {
    throw new Error('Login needs all of ' + names.join(', ') + '.')
  }
  const siteUrl = new URL(env.SITE_ORIGIN)
  const isHttpsOrigin =
    siteUrl.protocol === 'https:' && siteUrl.origin === env.SITE_ORIGIN
  const isValid = SUPABASE_URL_PATTERN.test(env.SUPABASE_URL) &&
    PUBLISHABLE_KEY_PATTERN.test(env.SUPABASE_PUBLISHABLE_KEY) &&
    SECRET_KEY_PATTERN.test(env.SUPABASE_SECRET_KEY) &&
    isHttpsOrigin
  if (!isValid) throw new Error('A login setting has the wrong form.')
  return {
    supabaseUrl: env.SUPABASE_URL,
    publishableKey: env.SUPABASE_PUBLISHABLE_KEY,
    secretKey: env.SUPABASE_SECRET_KEY,
    siteOrigin: env.SITE_ORIGIN
  }
}

export function createSupabaseClient({
  supabaseUrl,
  publishableKey,
  secretKey,
  fetchImpl = fetch
}) {
  // Auth endpoints take the publishable key; the Data API takes the secret
  // key, which bypasses row level security.
  async function send(path, { key, method = 'GET', body, prefer }) {
    const headers = { apikey: key }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    if (prefer) headers.Prefer = prefer
    const endpoint = supabaseUrl + path
    return fetchImpl(endpoint, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(SUPABASE_TIMEOUT_MS)
    })
  }

  // The page the browser is sent to for Google login. No request is made.
  function authorizeUrl({ provider, redirectTo, codeChallenge }) {
    const query = new URLSearchParams({
      provider,
      redirect_to: redirectTo,
      code_challenge: codeChallenge,
      code_challenge_method: 's256'
    })
    return `${supabaseUrl}/auth/v1/authorize?${query}`
  }

  // Asks Supabase to email a login link that ends at redirectTo with a code.
  // A new address gets an account. Resolves with true when it was accepted.
  async function sendEmailLink({ email, redirectTo, codeChallenge }) {
    const query = new URLSearchParams({ redirect_to: redirectTo })
    const response = await send(`/auth/v1/otp?${query}`, {
      key: publishableKey,
      method: 'POST',
      body: {
        email,
        create_user: true,
        code_challenge: codeChallenge,
        code_challenge_method: 's256'
      }
    })
    return response.ok
  }

  // Trades the code from the callback and the PKCE verifier for the user's id.
  // The Supabase tokens in the answer are not kept. null when refused.
  async function exchangeCode({ authCode, codeVerifier }) {
    const response = await send('/auth/v1/token?grant_type=pkce', {
      key: publishableKey,
      method: 'POST',
      body: { auth_code: authCode, code_verifier: codeVerifier }
    })
    if (!response.ok) return null
    const answer = await response.json()
    const userId = answer?.user?.id
    return typeof userId === 'string' ? userId : null
  }

  async function createSession({ tokenHash, userId, expiresAt }) {
    const response = await send('/rest/v1/sessions', {
      key: secretKey,
      method: 'POST',
      body: { token_hash: tokenHash, user_id: userId, expires_at: expiresAt },
      prefer: 'return=minimal'
    })
    return response.ok
  }

  async function deleteExpiredSessions({ userId, before }) {
    const query = new URLSearchParams({
      user_id: 'eq.' + userId,
      expires_at: 'lt.' + before
    })
    const response = await send(`/rest/v1/sessions?${query}`, {
      key: secretKey,
      method: 'DELETE'
    })
    return response.ok
  }

  async function deleteSession(tokenHash) {
    const query = new URLSearchParams({ token_hash: 'eq.' + tokenHash })
    const response = await send(`/rest/v1/sessions?${query}`, {
      key: secretKey,
      method: 'DELETE'
    })
    return response.ok
  }

  // { userId, email } for a live session, null for none. Rejects when
  // Supabase does not answer, so a lookup failure is not mistaken for logout.
  async function findSessionUser(tokenHash) {
    const response = await send('/rest/v1/rpc/find_session_user', {
      key: secretKey,
      method: 'POST',
      body: { p_token_hash: tokenHash }
    })
    if (!response.ok) throw new Error('Session lookup failed')
    const rows = await response.json()
    const row = Array.isArray(rows) ? rows[0] : undefined
    if (!row) return null
    return { userId: row.user_id, email: row.email }
  }

  // Takes one free reply for today from every subject, or none. limits pairs
  // with subjects; 'total' comes first.
  async function takeFreeCall({ subjects, limits }) {
    const response = await send('/rest/v1/rpc/take_free_call', {
      key: secretKey,
      method: 'POST',
      body: { p_subjects: subjects, p_limits: limits }
    })
    if (!response.ok) throw new Error('Free reply count failed')
    return (await response.json()) === true
  }

  // In nano-US-dollars; 0 for a user who never had credits.
  async function findCreditBalance(userId) {
    const query = new URLSearchParams({
      user_id: 'eq.' + userId,
      select: 'balance_nano_usd'
    })
    const response = await send(`/rest/v1/credit_balances?${query}`, { key: secretKey })
    if (!response.ok) throw new Error('Balance lookup failed')
    const rows = await response.json()
    const balance = Array.isArray(rows) ? rows[0]?.balance_nano_usd : undefined
    return Number.isSafeInteger(balance) ? balance : 0
  }

  // Records the cost of one reply; resolves with the new balance.
  async function spendCredits({
    userId, amountNanoUsd, model, inputTokens, outputTokens
  }) {
    const response = await send('/rest/v1/rpc/spend_credits', {
      key: secretKey,
      method: 'POST',
      body: {
        p_user_id: userId,
        p_amount_nano_usd: amountNanoUsd,
        p_model: model,
        p_input_tokens: inputTokens,
        p_output_tokens: outputTokens
      }
    })
    if (!response.ok) throw new Error('Spending credits failed')
    return response.json()
  }

  // Adds a paid Checkout Session's credits. false when that session was
  // already granted (Stripe can send the same event again).
  async function grantPurchaseCredits({ userId, amountNanoUsd, checkoutSessionId }) {
    const response = await send('/rest/v1/rpc/grant_purchase_credits', {
      key: secretKey,
      method: 'POST',
      body: {
        p_user_id: userId,
        p_amount_nano_usd: amountNanoUsd,
        p_checkout_session_id: checkoutSessionId
      }
    })
    if (!response.ok) throw new Error('Granting credits failed')
    return (await response.json()) === true
  }

  // The user's newest saved turns as table rows, newest first.
  async function loadChatTurns({ userId, limit }) {
    const query = new URLSearchParams({
      user_id: 'eq.' + userId,
      select: CHAT_TURN_COLUMNS.join(','),
      order: 'created_at.desc.nullslast,updated_at.desc',
      limit: String(limit)
    })
    const response = await send(`/rest/v1/chat_turns?${query}`, { key: secretKey })
    if (!response.ok) throw new Error('Loading chat turns failed')
    const rows = await response.json()
    return Array.isArray(rows) ? rows : []
  }

  // Adds or updates these rows and keeps only the newest `keep` of the user's.
  async function saveChatTurns({ userId, rows, keep }) {
    const response = await send('/rest/v1/rpc/save_chat_turns', {
      key: secretKey,
      method: 'POST',
      body: { p_user_id: userId, p_turns: rows, p_keep: keep }
    })
    if (!response.ok) throw new Error('Saving chat turns failed')
  }

  async function deleteChatTurns(userId) {
    const query = new URLSearchParams({ user_id: 'eq.' + userId })
    const response = await send(`/rest/v1/chat_turns?${query}`, {
      key: secretKey,
      method: 'DELETE'
    })
    if (!response.ok) throw new Error('Deleting chat turns failed')
  }

  // Usage-stats rows (analytics.js). A row whose event_id is already stored
  // is skipped, so a batch that arrives twice is counted once.
  async function insertAnalyticsEvents(rows) {
    const response = await send('/rest/v1/analytics_events?on_conflict=event_id', {
      key: secretKey,
      method: 'POST',
      body: rows,
      prefer: 'resolution=ignore-duplicates,return=minimal'
    })
    if (!response.ok) throw new Error('Saving usage stats failed')
  }

  // Notes that this browser was used by this account, once per pair.
  async function linkVisitorToUser({ visitorKey, userId }) {
    const path = '/rest/v1/identity_links?on_conflict=visitor_key,user_id'
    const response = await send(path, {
      key: secretKey,
      method: 'POST',
      body: [{ visitor_key: visitorKey, user_id: userId }],
      prefer: 'resolution=ignore-duplicates,return=minimal'
    })
    if (!response.ok) throw new Error('Linking a browser to an account failed')
  }

  // Resolves with how many usage-stats rows older than keepDays were deleted.
  async function deleteOldAnalyticsEvents(keepDays) {
    const response = await send('/rest/v1/rpc/delete_old_analytics_events', {
      key: secretKey,
      method: 'POST',
      body: { p_keep_days: keepDays }
    })
    if (!response.ok) throw new Error('Deleting old usage stats failed')
    const deletedCount = await response.json()
    return Number.isSafeInteger(deletedCount) ? deletedCount : 0
  }

  return {
    authorizeUrl,
    sendEmailLink,
    exchangeCode,
    createSession,
    deleteExpiredSessions,
    deleteSession,
    findSessionUser,
    takeFreeCall,
    findCreditBalance,
    spendCredits,
    grantPurchaseCredits,
    loadChatTurns,
    saveChatTurns,
    deleteChatTurns,
    insertAnalyticsEvents,
    linkVisitorToUser,
    deleteOldAnalyticsEvents
  }
}
