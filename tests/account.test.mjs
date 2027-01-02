import { describe, test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { bootApp, APP_TIMING } from './harness.mjs'
import { fetchAccount, startCheckout } from '../dist/account-client.js'

// Login in the app. The app server is replaced by a fake account client, and
// the page address by a fake location and history.

const USER_EMAIL = 'pat@example.com'

function fakeAccount({
  email = null, creditsNanoUsd = null, creditsForSale = false, login = true, answer,
  linkResults = [], checkoutResult = { url: 'https://checkout.stripe.com/c/pay/cs_x' },
  accountTurns = [], historySaves = true, historyClears = true
} = {}) {
  const calls = {
    linkRequests: [], logOuts: 0, checkouts: 0, accountChecks: 0,
    savedTurnBatches: [], historyClears: 0
  }
  const current = { email, creditsNanoUsd }
  return {
    calls,
    current,
    fetchHistory: async () => accountTurns,
    saveHistory: async turns => {
      calls.savedTurnBatches.push(structuredClone(turns))
      return historySaves
    },
    clearSavedHistory: async () => {
      calls.historyClears++
      return historyClears
    },
    fetchAccount: async () => {
      calls.accountChecks++
      if (answer !== undefined) return answer
      return { login, email: current.email, creditsNanoUsd: current.creditsNanoUsd,
        creditsForSale }
    },
    startCheckout: async () => {
      calls.checkouts++
      return checkoutResult
    },
    sendLoginLink: async requestedEmail => {
      calls.linkRequests.push(requestedEmail)
      return linkResults.shift() ?? 'sent'
    },
    logOut: async () => {
      calls.logOuts++
      return true
    }
  }
}

function fakeAddress(search = '') {
  const visits = []
  const replacements = []
  return {
    visits,
    replacements,
    location: {
      search,
      pathname: '/',
      assign: path => visits.push(path)
    },
    history: { replaceState: (data, unused, url) => replacements.push(url) }
  }
}

async function bootWithAccount(accountOptions, search) {
  const account = fakeAccount(accountOptions)
  const address = fakeAddress(search)
  const app = bootApp({
    account,
    browserWindow: { location: address.location, history: address.history }
  })
  await app.waitForAccount()
  return { app, account, address }
}

describe('login in the app', () => {
  test('no login entry without an account client or when the server has no login',
    async () => {
      const withoutClient = bootApp()
      assert.ok(!withoutClient.settingsTitles().includes('Log in'))

      for (const answer of [{ login: false, email: null }, null]) {
        const { app } = await bootWithAccount({ answer })
        const titles = app.settingsTitles()
        assert.ok(!titles.includes('Log in') && !titles.includes('Log out'))
        assert.equal(app.avatarLetter(), 'U')
      }
    })

  test('logged out: Settings offers Log in, by Google or an emailed link', async () => {
    const { app, address } = await bootWithAccount()

    assert.ok(app.settingsTitles().includes('Log in'))
    const loginTitles = app.openLoginDialog()

    assert.deepEqual(loginTitles, ['Continue with Google', 'Email me a login link'])
    assert.ok(app.createdTexts().some(text =>
      text.includes('also saved to your account')))
    app.continueWithGoogle()
    assert.deepEqual(address.visits, ['/auth/google'])
  })

  test('a sent link closes the dialog; a refused address keeps it open', async () => {
    const { app, account } = await bootWithAccount({
      linkResults: ['invalid_email', 'sent']
    })
    app.openLoginDialog()

    await app.requestLoginLink('nope')
    assert.equal(app.toast(), "That doesn't look like an email address.")
    assert.equal(app.isDialogOpen(), true)

    await app.requestLoginLink('  ' + USER_EMAIL + ' ')
    assert.equal(app.toast(),
      'Check your inbox. Open the link in this browser within an hour.')
    assert.equal(app.isDialogOpen(), false)
    assert.deepEqual(account.calls.linkRequests, ['nope', USER_EMAIL])
  })

  test('a second click while the link is being sent sends nothing more', async () => {
    const { app, account } = await bootWithAccount()
    app.openLoginDialog()

    const first = app.requestLoginLink(USER_EMAIL)
    const second = app.requestLoginLink(USER_EMAIL)
    await Promise.all([first, second])

    assert.equal(account.calls.linkRequests.length, 1)
  })

  test('back from login: one toast, a clean address, the account shown', async () => {
    const { app, address } = await bootWithAccount({ email: USER_EMAIL }, '?login=ok')

    assert.equal(app.toast(), 'Logged in. Still unemployed.')
    assert.deepEqual(address.replacements, ['/'])
    assert.equal(app.avatarLetter(), 'P')
    const titles = app.settingsTitles()
    assert.ok(titles.includes('Log out') && !titles.includes('Log in'))
    assert.ok(app.createdTexts().includes('Logged in as ' + USER_EMAIL))
  })

  test('a failed login, or ok without a session, says it did not work', async () => {
    for (const search of ['?login=failed', '?login=ok']) {
      const { app, address } = await bootWithAccount({}, search)
      assert.match(app.toast(), /^Login didn't work/, search)
      assert.deepEqual(address.replacements, ['/'])
    }
    const { address } = await bootWithAccount()
    assert.deepEqual(address.replacements, [], 'an ordinary visit keeps its address')
  })

  test('logging out shows the logged-out account again', async () => {
    const { app, account } = await bootWithAccount({ email: USER_EMAIL })

    await app.logOut()

    assert.equal(account.calls.logOuts, 1)
    assert.equal(app.toast(), 'Logged out. Your chats stay in your account.')
    assert.equal(app.avatarLetter(), 'U')
    assert.ok(app.settingsTitles().includes('Log in'))
  })

  test('a failed logout keeps the account and says so', async () => {
    const account = fakeAccount({ email: USER_EMAIL })
    account.logOut = async () => false
    const address = fakeAddress()
    const app = bootApp({
      account,
      browserWindow: { location: address.location, history: address.history }
    })
    await app.waitForAccount()

    await app.logOut()

    assert.equal(app.toast(), "Couldn't log out. Try again.")
    assert.equal(app.avatarLetter(), 'P')
  })
})

describe('free replies and credits in the app', () => {
  const GENERATOR_VERSION = 'claude-opus-5-6/unemployed-chat-v6'

  // A fake Claude client that answers from a queue.
  function fakeClaude(answers) {
    const requests = []
    return {
      requests,
      fetchStatus: async () => 'ready',
      requestReply: async chatRequest => {
        requests.push(chatRequest)
        return answers.shift()
      }
    }
  }

  async function bootClaudeWithAccount(answers, accountOptions) {
    const claude = fakeClaude(answers)
    const account = fakeAccount(accountOptions)
    const address = fakeAddress()
    const app = bootApp({
      claude,
      account,
      browserWindow: { location: address.location, history: address.history }
    })
    await app.waitForClaudeStatus()
    await app.waitForAccount()
    return { app, claude }
  }

  test('at the free limit the reply is local, and later sends stay local', async () => {
    const { app, claude } = await bootClaudeWithAccount([
      { status: 'error', code: 'free_limit' }
    ])
    assert.equal(app.isClaudeMode(), true)

    app.typeDraft('do my homework')
    await app.send('do my homework')
    const limitedTurn = app.lastTurn()
    await app.send('and my taxes')

    assert.equal(limitedTurn.generator, 'scripted')
    assert.ok(limitedTurn.reply.length > 0)
    assert.match(app.toast(), /^Free Claude replies are used up for today/)
    assert.equal(app.isClaudeMode(), false)
    assert.equal(app.lastTurn().generator, 'scripted')
    assert.equal(claude.requests.length, 1, 'no second request after the limit')
    assert.equal(app.draft(), '', 'the message was answered, not handed back')
  })

  test('a logged-in user sees the balance, updated after a paid reply', async () => {
    const { app } = await bootClaudeWithAccount([
      { status: 'replied', reply: 'Fine.', generatorVersion: GENERATOR_VERSION,
        creditsNanoUsd: 4_995_500_000 },
      { status: 'replied', reply: 'Free one.', generatorVersion: GENERATOR_VERSION }
    ], { email: USER_EMAIL, creditsNanoUsd: 5_000_000_000 })

    assert.equal(app.planLabel(), 'Credits $5.00')
    await app.send('do my homework')
    assert.equal(app.planLabel(), 'Credits $4.99', 'rounded down to the cent')
    await app.send('again')
    assert.equal(app.planLabel(), 'Credits $4.99')
  })

  test('a balance below zero shows as $0.00; logged out, the free plan', async () => {
    const { app } = await bootWithAccount({ email: USER_EMAIL, creditsNanoUsd: -4_000 })
    assert.equal(app.planLabel(), 'Credits $0.00')

    await app.logOut()
    assert.equal(app.planLabel(), 'Free plan')
  })

  test('a quota check failure hands the message back with a toast', async () => {
    const { app } = await bootClaudeWithAccount([
      { status: 'error', code: 'quota_unavailable' }
    ])

    app.typeDraft('do my homework')
    await app.send('do my homework')

    assert.equal(app.toast(), 'Could not check your free replies. Try again.')
    assert.equal(app.draft(), 'do my homework')
    assert.equal(app.isClaudeMode(), true)
  })
})

describe('buying credits in the app', () => {
  test('Settings offers $5 of credits only when logged in and for sale', async () => {
    const forSale = await bootWithAccount({ email: USER_EMAIL, creditsForSale: true })
    assert.ok(forSale.app.settingsTitles().includes('Add $5 of credits'))
    assert.ok(forSale.app.dialogTexts().includes(
      "No refunds. Ever. We're unemployed, not a bank."), 'said before paying')

    const notForSale = await bootWithAccount({ email: USER_EMAIL })
    assert.ok(!notForSale.app.settingsTitles().includes('Add $5 of credits'))

    const loggedOut = await bootWithAccount({ creditsForSale: true })
    assert.ok(!loggedOut.app.settingsTitles().includes('Add $5 of credits'))
  })

  test('adding credits goes to the Stripe payment page', async () => {
    const { app, account, address } =
      await bootWithAccount({ email: USER_EMAIL, creditsForSale: true })

    await app.buyCredits()

    assert.equal(account.calls.checkouts, 1)
    assert.deepEqual(address.visits, ['https://checkout.stripe.com/c/pay/cs_x'])
  })

  test('a checkout that cannot start says why', async () => {
    const cases = [
      ['login_required', 'Log in again to buy credits.'],
      ['rate_limited', 'Too many payment pages right now. Try again in a minute.'],
      ['failed', "Couldn't open the payment page. Try again later."]
    ]
    for (const [code, message] of cases) {
      const { app, address } = await bootWithAccount({
        email: USER_EMAIL, creditsForSale: true, checkoutResult: { code }
      })
      await app.buyCredits()
      assert.equal(app.toast(), message)
      assert.deepEqual(address.visits, [])
    }
  })

  test('back from paying: a toast, a clean address, then the new balance', async () => {
    const account = fakeAccount({ email: USER_EMAIL, creditsForSale: true,
      creditsNanoUsd: 0 })
    const address = fakeAddress('?credits=success')
    const app = bootApp({
      account,
      browserWindow: { location: address.location, history: address.history }
    })
    await app.waitForAccount()

    assert.equal(app.toast(),
      'Payment received. Your credits show up in a few seconds.')
    assert.deepEqual(address.replacements, ['/'])
    assert.equal(app.planLabel(), 'Credits $0.00')
    account.current.creditsNanoUsd = 5_000_000_000
    app.fireTimers(APP_TIMING.creditsRefreshMs)
    await Promise.resolve()
    await Promise.resolve()
    assert.equal(account.calls.accountChecks, 2)
    assert.equal(app.planLabel(), 'Credits $5.00')
  })

  test('a cancelled payment says nothing was charged', async () => {
    const { app, address } = await bootWithAccount(
      { email: USER_EMAIL, creditsForSale: true }, '?credits=cancelled')

    assert.equal(app.toast(), 'Payment cancelled. Nothing was charged.')
    assert.deepEqual(address.replacements, ['/'])
  })

  test('the free limit points to credits when they are for sale', async () => {
    const answers = () => [{ status: 'error', code: 'free_limit' }]
    const cases = [
      [{ email: USER_EMAIL, creditsForSale: true }, /Add credits in Settings/],
      [{ creditsForSale: true }, /Log in and add credits in Settings/],
      [{ email: USER_EMAIL }, /They come back at midnight UTC/]
    ]
    for (const [accountOptions, message] of cases) {
      const claude = {
        fetchStatus: async () => 'ready',
        requestReply: async () => answers()[0]
      }
      const account = fakeAccount(accountOptions)
      const address = fakeAddress()
      const app = bootApp({
        claude,
        account,
        browserWindow: { location: address.location, history: address.history }
      })
      await app.waitForClaudeStatus()
      await app.waitForAccount()
      await app.send('do my homework')
      assert.match(app.toast(), message)
    }
  })
})

describe('account client', () => {
  const realFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = realFetch })

  function answerWith(body, status = 200) {
    globalThis.fetch = async () => Response.json(body, { status })
  }

  test('only a Stripe payment page is followed', async () => {
    const stripePage = 'https://checkout.stripe.com/c/pay/cs_test_1'
    answerWith({ status: 'ok', url: stripePage })
    assert.deepEqual(await startCheckout(), { url: stripePage })
    answerWith({ status: 'ok', url: 'https://evil.example/pay' })
    assert.deepEqual(await startCheckout(), { code: 'failed' })
    answerWith({ status: 'error', code: 'login_required' }, 401)
    assert.deepEqual(await startCheckout(), { code: 'login_required' })
    answerWith({ status: 'error', code: 'Something Else' }, 500)
    assert.deepEqual(await startCheckout(), { code: 'failed' })
    globalThis.fetch = async () => { throw new TypeError('Failed to fetch') }
    assert.deepEqual(await startCheckout(), { code: 'failed' })
  })

  test('the account answer keeps only known fields of the right type', async () => {
    answerWith({ status: 'ok', login: true, email: USER_EMAIL, creditsNanoUsd: 7,
      creditsForSale: true, extra: 'x' })
    assert.deepEqual(await fetchAccount(),
      { login: true, email: USER_EMAIL, creditsNanoUsd: 7, creditsForSale: true })
    answerWith({ status: 'ok', login: true, email: 5, creditsNanoUsd: '7',
      creditsForSale: 'yes' })
    assert.deepEqual(await fetchAccount(),
      { login: true, email: null, creditsNanoUsd: null, creditsForSale: false })
    answerWith({ status: 'error', code: 'login_unavailable' }, 503)
    assert.equal(await fetchAccount(), null)
  })
})


describe('history in the account, in the app', () => {
  const accountTurn = {
    turnId: 'from-account',
    chatId: 'chat-elsewhere',
    createdAt: '2027-01-01T09:00:00.000Z',
    language: 'en',
    personaId: 'lazy',
    moodId: 'unemployed',
    prompt: 'asked on my phone',
    reply: 'Still no.',
    generator: 'scripted',
    jokeId: null,
    retryOfTurnId: null,
    vote: 'funny'
  }

  async function bootLoggedIn(accountOptions = {}, appOptions = {}) {
    const account = fakeAccount({ email: USER_EMAIL, ...accountOptions })
    const address = fakeAddress()
    const app = bootApp({
      account,
      browserWindow: { location: address.location, history: address.history },
      ...appOptions
    })
    await app.waitForAccount()
    return { app, account }
  }

  test('logging in joins the account history and uploads what only this device had',
    async () => {
      const storage = new Map()
      const anonymous = bootApp({ storage })
      await anonymous.send('asked on this laptop')
      const localTurnId = anonymous.lastTurn().turnId

      const { app, account } =
        await bootLoggedIn({ accountTurns: [accountTurn] }, { storage })

      assert.equal(app.historyLength(), 2)
      assert.ok(app.savedTurns().some(turn => turn.turnId === 'from-account'))
      assert.deepEqual(account.calls.savedTurnBatches.map(batch =>
        batch.map(turn => turn.turnId)), [[localTurnId]])
    })

  test('a new saved turn and a vote go up; a temporary or serious one does not',
    async () => {
      const { app, account } = await bootLoggedIn()

      await app.send('do my homework')
      const turnId = app.lastTurn().turnId
      app.upvoteLatestReply()
      await app.send('i want to die')
      app.toggleTemporaryChat()
      await app.send('temporary question')

      const uploads = account.calls.savedTurnBatches
      const uploaded = uploads.map(batch => batch.map(turn => [turn.turnId, turn.vote]))
      assert.deepEqual(uploaded, [[[turnId, null]], [[turnId, 'funny']]])
    })

  test('logged out, nothing goes to the account', async () => {
    const account = fakeAccount()
    const address = fakeAddress()
    const app = bootApp({
      account,
      browserWindow: { location: address.location, history: address.history }
    })
    await app.waitForAccount()

    await app.send('do my homework')

    assert.deepEqual(account.calls.savedTurnBatches, [])
  })

  test('clearing history while logged in deletes the account copy too', async () => {
    const questions = []
    const confirm = question => {
      questions.push(question)
      return true
    }
    const { app, account } = await bootLoggedIn({}, { browserWindow: {
      confirm, location: fakeAddress().location, history: fakeAddress().history
    } })
    await app.send('do my homework')

    await app.clearHistory()

    assert.equal(questions[0],
      'Delete your chats and ratings on this device and in your account?')
    assert.equal(account.calls.historyClears, 1)
    assert.equal(app.historyLength(), 0)
  })

  test('a failed account delete says so; the device is cleared anyway', async () => {
    const { app } = await bootLoggedIn({ historyClears: false })
    await app.send('do my homework')

    await app.clearHistory()

    assert.equal(app.toast(), "Your account's chats could not be deleted. Try again.")
    assert.equal(app.historyLength(), 0)
  })

  test('How it works explains the site only where the site has login', async () => {
    const { app } = await bootLoggedIn()
    app.openAbout()
    const siteNote =
      app.createdTexts().find(text => text.includes('20 free Claude replies'))
    assert.ok(siteNote.includes('Credits are never refunded.'))
    assert.deepEqual(app.dialogLinks(), [{ text: 'Privacy policy', href: '/privacy' }])

    const local = bootApp()
    local.openAbout()
    const localTexts = local.createdTexts()
    assert.ok(!localTexts.some(text => text.includes('20 free Claude replies')))
  })
})

// The app server's saved turns per account, shared by every fake client, so a
// test can have two people on one browser or one person on two devices.
function fakeAccountServer() {
  const savedTurnsByEmail = new Map()
  const uploadedTurnIdsByEmail = new Map()
  let uploadsWork = true

  function clientFor(email) {
    const account = fakeAccount({ email })
    account.fetchHistory =
      async () => structuredClone(savedTurnsByEmail.get(email) ?? [])
    account.saveHistory = async turns => {
      if (!uploadsWork) return false
      const savedTurns = savedTurnsByEmail.get(email) ?? []
      const newTurnIds = new Set(turns.map(turn => turn.turnId))
      const keptTurns = savedTurns.filter(turn => !newTurnIds.has(turn.turnId))
      savedTurnsByEmail.set(email, [...keptTurns, ...structuredClone(turns)])
      const uploaded = uploadedTurnIdsByEmail.get(email) ?? []
      uploadedTurnIdsByEmail.set(email, [...uploaded, ...newTurnIds])
      return true
    }
    account.clearSavedHistory = async () => {
      savedTurnsByEmail.set(email, [])
      return true
    }
    return account
  }

  return {
    clientFor,
    savedTurnIds: email =>
      (savedTurnsByEmail.get(email) ?? []).map(turn => turn.turnId),
    uploadedTurnIds: email => uploadedTurnIdsByEmail.get(email) ?? [],
    setUploadsWork(works) { uploadsWork = works }
  }
}

describe('account history stays with its account', () => {
  const ALICE = 'alice@example.com'
  const BOB = 'bob@example.com'

  async function bootAs(server, email, storage, idPrefix) {
    const address = fakeAddress()
    const app = bootApp({
      storage,
      idPrefix,
      account: server.clientFor(email),
      browserWindow: {
        confirm: () => true,
        location: address.location,
        history: address.history
      }
    })
    await app.waitForAccount()
    return app
  }

  // The upload's result is handled after the chat moves on.
  const uploadsSettle = () => new Promise(resolve => setImmediate(resolve))

  test('after Alice logs out, Bob on the same browser gets none of her turns',
    async () => {
      const server = fakeAccountServer()
      const storage = new Map()
      const alice = await bootAs(server, ALICE, storage, 'alice-')
      await alice.send('do my homework')
      const aliceTurnId = alice.lastTurn().turnId
      await uploadsSettle()

      await alice.logOut()
      assert.equal(alice.historyLength(), 0)
      assert.deepEqual(alice.savedTurns(), [])

      const bob = await bootAs(server, BOB, storage, 'bob-')
      await uploadsSettle()
      assert.equal(bob.historyLength(), 0)
      assert.deepEqual(server.uploadedTurnIds(BOB), [])
      assert.deepEqual(server.savedTurnIds(ALICE), [aliceTurnId])
    })

  test('when Alice never logged out, Bob logging in removes her turns here',
    async () => {
      const server = fakeAccountServer()
      const storage = new Map()
      const alice = await bootAs(server, ALICE, storage, 'alice-')
      await alice.send('do my homework')
      await uploadsSettle()

      const bob = await bootAs(server, BOB, storage, 'bob-')
      await uploadsSettle()
      assert.equal(bob.historyLength(), 0)
      assert.deepEqual(server.uploadedTurnIds(BOB), [])

      await bob.send('write my essay')
      await uploadsSettle()
      assert.equal(server.savedTurnIds(BOB).length, 1)
      assert.ok(server.savedTurnIds(BOB)[0].startsWith('bob-'))
    })

  test('a turn cleared on one device is not uploaded again by another', async () => {
    const server = fakeAccountServer()
    const laptop = new Map()
    const phone = new Map()
    const onLaptop = await bootAs(server, ALICE, laptop, 'laptop-')
    await onLaptop.send('do my homework')
    await uploadsSettle()
    const onPhone = await bootAs(server, ALICE, phone, 'phone-')
    assert.equal(onPhone.historyLength(), 1)

    await onLaptop.clearHistory()
    assert.deepEqual(server.savedTurnIds(ALICE), [])

    const onPhoneAgain = await bootAs(server, ALICE, phone, 'phone-again-')
    await uploadsSettle()
    assert.equal(onPhoneAgain.historyLength(), 0)
    assert.deepEqual(server.savedTurnIds(ALICE), [])
  })

  test('a turn whose upload failed still goes up at the next load', async () => {
    const server = fakeAccountServer()
    const storage = new Map()
    server.setUploadsWork(false)
    const first = await bootAs(server, ALICE, storage, 'first-')
    await first.send('do my homework')
    const turnId = first.lastTurn().turnId
    await uploadsSettle()
    assert.deepEqual(server.savedTurnIds(ALICE), [])

    server.setUploadsWork(true)
    await bootAs(server, ALICE, storage, 'second-')
    await uploadsSettle()
    assert.deepEqual(server.savedTurnIds(ALICE), [turnId])
  })

  test('logging out tries once more to upload turns that did not go up', async () => {
    const server = fakeAccountServer()
    const storage = new Map()
    server.setUploadsWork(false)
    const alice = await bootAs(server, ALICE, storage, 'alice-')
    await alice.send('do my homework')
    const turnId = alice.lastTurn().turnId
    await uploadsSettle()

    server.setUploadsWork(true)
    await alice.logOut()
    assert.deepEqual(server.savedTurnIds(ALICE), [turnId])
  })

  test('when even the last upload fails, logging out waits, losing nothing',
    async () => {
      const server = fakeAccountServer()
      const storage = new Map()
      server.setUploadsWork(false)
      const account = server.clientFor(ALICE)
      const address = fakeAddress()
      const alice = bootApp({
        storage, idPrefix: 'alice-', account,
        browserWindow: { location: address.location, history: address.history }
      })
      await alice.waitForAccount()
      await alice.send('do my homework')
      await uploadsSettle()

      await alice.logOut()
      assert.equal(account.calls.logOuts, 0)
      assert.equal(alice.historyLength(), 1)
      assert.equal(alice.toast(),
        "Some chats aren't in your account yet, so you're still logged in. Try again.")

      server.setUploadsWork(true)
      await alice.logOut()
      assert.equal(account.calls.logOuts, 1)
      assert.equal(server.savedTurnIds(ALICE).length, 1)
    })

  test('a turn sent while the history is still loading is kept', async () => {
    const server = fakeAccountServer()
    const account = server.clientFor(ALICE)
    let answerHistory
    account.fetchHistory = () => new Promise(resolve => { answerHistory = resolve })
    const address = fakeAddress()
    const alice = bootApp({
      idPrefix: 'alice-', account,
      browserWindow: { location: address.location, history: address.history }
    })
    while (!answerHistory) await uploadsSettle()

    await alice.send('do my homework')
    await uploadsSettle()
    answerHistory([])
    await alice.waitForAccount()

    assert.equal(alice.historyLength(), 1)
  })

  test('turns made while logged out still join the account at login', async () => {
    const server = fakeAccountServer()
    const storage = new Map()
    const anonymous = bootApp({ storage, idPrefix: 'anon-' })
    await anonymous.send('asked before logging in')
    const turnId = anonymous.lastTurn().turnId

    await bootAs(server, ALICE, storage, 'alice-')
    await uploadsSettle()
    assert.deepEqual(server.savedTurnIds(ALICE), [turnId])
  })
})
