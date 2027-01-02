'use strict'

const { defaults } = require('../../src/reminders/limits')
const { planner } = require('../../src/reminders/planner')
const { APP, HOUR, MIN, ORIGIN } = require('../../src/shared/constants')
const { hash, id } = require('../../src/shared/crypto')
const { admin } = require('../../src/web/admin')
const { site } = require('../../src/web/site')

const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  http = require('node:http'),
  crypto = require('node:crypto')
async function rig(t, gate) {
  let now = Date.parse('2026-12-30T15:00:00Z')
  const key = crypto.randomBytes(32),
    p = planner(':memory:', key, () => now)
  const owner = gate || {
    middleware: (req, res, next) => {
      res.statusCode = 401
      res.end()
    },
  }
  const tel = {
    profile: async () => ({ verified: false }),
    consent: async (data) => {
      assert.equal(data.extendedWait, true)
      assert.equal(data.confirm, true)
      assert.ok(data.ref.length === 43)
      return { verified: true, extendedWait: true }
    },
    request: async (data) => {
      assert.ok(data.ref.length === 43 && data.ip.length === 43)
      return { pending: now + MIN }
    },
    sample: async (d) => {
      assert.equal(d.kind, 'call')
      assert.equal(d.confirm, true)
      assert.deepEqual(Object.keys(d).sort(), ['confirm', 'kind', 'limits', 'ref'])
      return { state: 'accepted' }
    },
    remove: async () => ({}),
    summary: async () => ({ committed: 0, billed: 0 }),
  }
  const gw = { status: () => ({ connected: true }) }
  const person = '210000000000000000'
  let auth
  const fetchImpl = async (url, cfg) => {
    assert.equal(cfg.redirect, 'error')
    if (url.endsWith('/oauth2/token')) {
      assert.equal(cfg.body.get('client_id'), APP)
      assert.equal(cfg.body.get('client_secret'), null)
      assert.equal(hash(cfg.body.get('code_verifier')), auth.get('code_challenge'))
      return {
        ok: true,
        json: async () => ({
          token_type: 'Bearer',
          scope: 'identify applications.commands',
          access_token: 'test_credential',
        }),
      }
    }
    assert.equal(url, 'https://discord.com/api/v10/users/@me')
    assert.equal(cfg.headers.Authorization, 'Bearer test_credential')
    return { ok: true, json: async () => ({ id: person, global_name: 'A tester' }) }
  }
  const { server } = site({ p, tel, gw, owner, key, fetchImpl, sendTest: async () => 'sent' })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  t.after(async () => {
    await new Promise((r) => server.close(r))
    p.db.close()
  })
  async function req(path, method = 'GET', body, h = {}) {
    return new Promise((resolve, reject) => {
      const buf = body === undefined ? null : Buffer.from(JSON.stringify(body))
      const r = http.request(
        {
          host: '127.0.0.1',
          port: server.address().port,
          path,
          method,
          agent: false,
          headers: {
            Host: 'remind.kaveenk.com',
            ...(buf && { 'Content-Type': 'application/json', 'Content-Length': buf.length }),
            ...h,
          },
        },
        (res) => {
          let data = ''
          res.on('data', (v) => (data += v))
          res.on('end', () =>
            resolve({
              code: res.statusCode,
              body: data,
              header: res.headers,
              location: res.headers.location,
              obj: () => JSON.parse(data),
            }),
          )
        },
      )
      r.on('error', reject)
      r.end(buf)
    })
  }
  async function login(restricted = false) {
    const r = await req('/connect')
    assert.equal(r.code, 303)
    const url = new URL(r.location)
    auth = url.searchParams
    assert.equal(url.host, 'discord.com')
    assert.equal(auth.get('scope'), 'identify applications.commands')
    assert.equal(auth.get('integration_type'), '1')
    assert.equal(auth.get('code_challenge_method'), 'S256')
    const cb = '/discord/callback?code=' + id(32) + '&state=' + auth.get('state')
    const old = r.header['set-cookie'][0].split(';')[0]
    assert.equal((await req(cb)).location, '/app?signin=expired')
    const back = await req(cb, 'GET', undefined, { Cookie: old })
    assert.equal(back.location, '/app')
    assert.equal((await req(cb, 'GET', undefined, { Cookie: old })).location, '/app?signin=expired')
    const token = back.header['set-cookie'][0]
    assert.match(token, /HttpOnly; Secure; SameSite=Strict/)
    const Cookie = token.split(';')[0]
    const me = (await req('/api/me', 'GET', undefined, { Cookie })).obj()
    if (restricted) assert.equal(me.suspended, true)
    else assert.ok(me.preferences.installed)
    assert.ok(!JSON.stringify(me).includes(person))
    return { Cookie, Origin: ORIGIN, 'X-Bellmark-CSRF': me.csrf }
  }
  async function grant(platform = 'ios') {
    const verifier = id(32),
      state = id(32)
    const start = await req(
      '/companion/connect?' + new URLSearchParams({ platform, state, challenge: hash(verifier) }),
    )
    assert.equal(start.code, 303)
    auth = new URL(start.location).searchParams
    const cb = '/discord/callback?code=' + id(32) + '&state=' + auth.get('state')
    const response = await req(cb, 'GET', undefined, {
      Cookie: start.header['set-cookie'][0].split(';')[0],
    })
    assert.equal(response.code, 303)
    assert.match(
      response.location,
      /^com\.kaveenk\.bellmark:\/\/signin\/complete\?code=[\w-]{43}&state=[\w-]{43}$/,
    )
    assert.ok(response.header['set-cookie'].every((cookie) => cookie.includes('Max-Age=0')))
    const returned = new URL(response.location).searchParams
    assert.equal(returned.get('state'), state)
    return { verifier, code: returned.get('code') }
  }
  const app = (route, body = {}, token, headers = {}) =>
    req('/companion/v1/' + route, 'POST', body, {
      'X-Bellmark-App': '1',
      ...(token && { Authorization: 'Bearer ' + token }),
      ...headers,
    })
  async function device(platform = 'ios') {
    const login = await app('exchange', await grant(platform))
    assert.equal(login.code, 200)
    const { token, ...state } = login.obj()
    return { token, state, send: (route, body) => app(route, body, token) }
  }
  return {
    p,
    req,
    login,
    tel,
    gw,
    grant,
    app,
    device,
    key,
    uid: p.uidFor(person),
    hop: (ms) => (now += ms),
  }
}
test('OAuth exchange is bound to browser, scope and verifier. Mutations reject wrong origin, reused state, wrong session or CSRF', async (t) => {
  const { req, login, hop } = await rig(t)
  for (const link of ['/owner', '/owner/', '/owner?next=somewhere']) {
    for (const method of ['GET', 'HEAD']) {
      const alias = await req(link, method)
      assert.equal(alias.code, 303)
      assert.equal(alias.location, '/admin')
      assert.match(alias.header['cache-control'], /no-store/)
      assert.match(alias.header['x-robots-tag'], /noindex/)
    }
  }
  assert.equal((await req('/owner', 'POST')).code, 405)
  assert.equal((await req('/owner', 'GET', undefined, { Host: 'wrong.host' })).code, 403)
  assert.equal((await req('/admin')).code, 401)
  assert.equal((await req('/api/admin')).code, 401)
  assert.equal((await req('/api/me')).obj().authenticated, false)
  assert.equal((await req('/api/me', 'GET', undefined, { Host: 'wrong.host' })).code, 403)
  const h = await login()
  for (const bad of [
    { Origin: 'https://sub.kaveenk.com' },
    { 'X-Bellmark-CSRF': 'ignored' },
    { 'Sec-Fetch-Site': 'cross-site' },
  ])
    assert.equal(
      (await req('/api/preferences', 'POST', { zone: 'UTC' }, { ...h, ...bad })).code,
      403,
    )
  assert.equal((await req('/api/preferences', 'POST', { zone: 'UTC' }, h)).code, 200)
  assert.equal((await req('/api/me', 'GET', undefined, h)).obj().limits.callSpacingMs, 120000)
  const voicePrefs = { calls: true, confirm: true, extendedWait: true }
  const choices = '/api/phone/choices'
  assert.equal(
    (await req(choices, 'POST', voicePrefs, { ...h, 'X-Bellmark-CSRF': 'wrong' })).code,
    403,
  )
  assert.equal((await req(choices, 'POST', { ...voicePrefs, ref: id(32) }, h)).code, 400)
  assert.equal((await req(choices, 'POST', voicePrefs, h)).code, 200)
  assert.equal(
    (
      await req(
        '/api/phone/code',
        'POST',
        { number: '+14165550111', confirm: true, ref: id(32) },
        h,
      )
    ).code,
    400,
  )
  assert.equal(
    (await req('/api/phone/code', 'POST', { number: '+14165550111', confirm: true }, h)).code,
    409,
  )
  assert.equal(
    (
      await req(
        '/api/phone/code',
        'POST',
        { number: '+14165550111', confirm: true, channel: 'sms' },
        h,
      )
    ).code,
    409,
  )
  assert.equal(
    (
      await req(
        '/api/phone/code',
        'POST',
        { number: '+12065550111', confirm: true, channel: 'voice' },
        h,
      )
    ).code,
    200,
  )
  assert.equal((await req('/api/phone/choices', 'POST', { sms: true, confirm: true }, h)).code, 409)
  assert.equal(
    (await req('/api/phone/sample', 'POST', { confirm: true, number: '+12065550111' }, h)).code,
    400,
  )
  assert.equal((await req('/api/phone/sample', 'POST', { confirm: false }, h)).code, 400)
  assert.equal((await req('/api/phone/sample', 'POST', { confirm: true }, h)).code, 200)
  hop(3 * HOUR)
  assert.equal((await req('/api/me', 'GET', undefined, h)).obj().authenticated, false)
})
test('calendar Undo is same-origin, account-bound, one-use and requires the exact live version', async (t) => {
  const { req, login, p, uid, hop } = await rig(t)
  const h = await login()
  const post = (r, body, headers = h) => req('/api/' + r, 'POST', body, headers)
  await post('preferences', { zone: 'Toronto' })
  const initial = p.create(uid, { note: 'Original note', when: '4h', phone: false })
  const edit = { id: initial.id, version: 1, action: 'edit', when: '2h', note: 'Changed' }
  const result = await post('change', edit)
  assert.equal(result.code, 200)
  assert.doesNotMatch(result.body, /Original note|prior|batch/)
  const { id, version, undoUntil } = result.obj().item
  const me = await req('/api/me', 'GET', undefined, h)
  assert.equal(me.obj().items[0].undoUntil, undoUntil)
  assert.doesNotMatch(me.body, /Original note|prior|batch/)
  const marker = { id, version }
  for (const bad of [{ Origin: 'https://example.org' }, { 'X-Bellmark-CSRF': 'no' }])
    assert.equal((await post('undo', marker, { ...h, ...bad })).code, 403)
  assert.equal((await post('undo', marker, {})).code, 401)
  assert.equal((await req('/api/undo', 'GET', undefined, h)).code, 405)
  for (const invalid of [
    { ...marker, when: '5h' },
    { ...marker, note: 'Inject' },
    { batch: id },
    { id },
    { ...marker, version: '2' },
  ])
    assert.equal((await post('undo', invalid)).code, 400)
  const replies = await Promise.all([post('undo', marker), post('undo', marker)])
  assert.deepEqual(replies.map((x) => x.code).sort(), [200, 409])
  assert.deepEqual(replies.find((x) => x.code === 200).obj().item, { ...initial, version: 3 })
  const next = (await post('change', { ...edit, version: 3 })).obj().item
  hop(5 * MIN)
  assert.equal((await post('undo', { id, version: next.version })).code, 409)
  assert.equal(p.list(uid)[0].note, 'Changed')
})
test('calendar recovery returns metadata on cancellation, fetches notes explicitly and checks CSRF and deadlines', async (t) => {
  const { req, login, p, uid, hop } = await rig(t)
  const h = await login()
  const post = (route, body, headers = h) => req('/api/' + route, 'POST', body, headers)
  await post('preferences', { zone: 'Toronto' })
  const m = p.create(uid, { note: 'Quiet library', when: '1h', rule: 'weekly', phone: false })
  const change = (action, version) => post('change', { id: m.id, version, action })
  const skip = (await change('skip', 1)).obj().item
  assert.equal(skip.undoKind, 'skip')
  const restore = (receipt) => post('undo', { id: receipt.id, version: receipt.version })
  assert.deepEqual((await restore(skip)).obj().item, { ...m, version: 3 })
  const cancel = await change('cancel', 3)
  assert.equal(cancel.obj().undo.undoKind, 'series')
  assert.equal(cancel.obj().item, null)
  const me = await req('/api/me', 'GET', undefined, h)
  assert.equal(me.obj().recentCount, 1)
  assert.doesNotMatch(me.body + cancel.body, /Quiet library|prior|anchor/)
  assert.equal((await req('/api/recent', 'GET', undefined, h)).code, 405)
  assert.equal((await post('recent', {}, {})).code, 401)
  for (const bad of [{ Origin: 'https://example.org' }, { 'X-Bellmark-CSRF': 'bad' }])
    assert.equal((await post('recent', {}, { ...h, ...bad })).code, 403)
  for (const body of [{ uid }, { page: -1 }, { page: 1.2 }, { page: '0' }])
    assert.equal((await post('recent', body)).code, 400)
  const result = await post('recent', { page: 0 })
  assert.doesNotMatch(result.body, /"(prior|anchor|jump|batch|phone|uid)":/)
  const [receipt] = result.obj().items
  assert.equal(receipt.note, m.note)
  assert.deepEqual((await restore(receipt)).obj().item, { ...m, version: 5 })
  assert.equal((await restore(receipt)).code, 409)
  const removal = (await change('cancel', 5)).obj().undo
  hop(5 * MIN)
  assert.deepEqual((await post('recent', {})).obj().items, [])
  assert.equal((await restore(removal)).code, 409)
})
test('calendar preserves a message link without letting the browser invent one. Removing account invalidates all sessions.', async (t) => {
  const { req, p, login, uid } = await rig(t)
  const h = await login(),
    h2 = await login()
  const post = (r, d) => req('/api/' + r, 'POST', d, h)
  await post('preferences', { zone: 'Toronto' })
  const src = { channel: '301000000000000001', guild: '@me', message: '401000000000000001' }
  const d = p.draft(uid, { input: { note: 'reply' }, src })
  const input = { when: '2027-03-15T11:00', rule: 'once', note: 'reply' }
  assert.equal((await post('create', { once: id(), input, src })).code, 400)
  assert.equal((await post('create', { once: id(), input: { ...input, src } })).code, 400)
  assert.ok(
    (await post('draft', { token: d })).obj().jump.startsWith('https://discord.com/channels/@me/'),
  )
  const a = await post('create', { once: id(), input, draft: d })
  assert.equal(a.code, 200)
  const m = a.obj().item
  assert.equal(m.due, Date.parse('2027-03-15T15:00:00Z'))
  assert.ok(m.jump.includes(src.message))
  assert.equal((await post('create', { once: id(), input, draft: d })).code, 404)
  assert.equal((await post('change', { action: 'done', id: m.id, version: 1 })).code, 200)
  assert.equal(p.list(uid).length, 0)
  assert.equal((await post('delete', { confirm: true })).code, 200)
  for (const head of [h, h2])
    assert.equal((await req('/api/me', 'GET', undefined, head)).obj().authenticated, false)
})
test('both owner surfaces read the same policy and exclude all reminder, identity and verification data', async (t) => {
  const { p, tel, gw, login, uid } = await rig(t)
  await login()
  p.create(uid, { note: 'hidden text', when: '2h' })
  const a = admin(p, gw, tel),
    snap = await a.readState()
  assert.equal(snap.active, 1)
  assert.ok(!JSON.stringify(snap).includes('hidden text'))
  await a.edit({ rev: snap.rev, limits: { ...snap.limits, active: 2 } }, 'monitor')
  assert.equal((await a.readState()).limits.active, 2)
  await a.edit({ rev: 2, limits: { ...defaults, active: 3 } }, 'remind')
  assert.equal((await a.readState()).limits.active, 3)
  assert.equal(p.policy().via, 'remind')
})

test('an account purge during a slow calendar read prevents a late private response', async (t) => {
  const { p, login, req, uid, tel } = await rig(t)
  const h = await login(),
    another = await login()
  p.create(uid, { note: 'never return after removal', when: '3h' })
  let ready, resume
  const started = new Promise((r) => {
    ready = r
  })
  tel.profile = () =>
    new Promise((r) => {
      resume = r
      ready()
    })
  const calendar = req('/api/me', 'GET', undefined, h)
  await started
  try {
    assert.equal((await req('/api/delete', 'POST', { confirm: true }, another)).code, 200)
  } finally {
    resume({ verified: true, last: '0123' })
  }
  const result = await calendar
  assert.equal(result.code, 401)
  assert.doesNotMatch(result.body, /never return|0123|csrf|items/)
})

test('a retried web save can schedule only one important call, and rejected saves leave the form usable', async (t) => {
  const { p, req, login, uid } = await rig(t)
  const h = await login()
  const post = (route, body) => req('/api/' + route, 'POST', body, h)
  await post('preferences', { zone: 'Toronto' })
  const once = id(),
    input = { note: 'check the gate', when: 'in 10m', important: true }
  const draft = p.draft(uid, { input })
  assert.equal(
    (await post('create', { once, input: { ...input, when: 'bad time' }, draft })).code,
    400,
  )
  assert.equal((await post('create', { once, input, draft })).code, 200)
  assert.equal((await post('create', { once, input, draft })).code, 404)
  assert.equal((await post('create', { once, input })).code, 409)
  assert.equal(p.list(uid).length, 1)
  assert.equal(p.one("SELECT count(*) n FROM queue WHERE kind='call'").n, 1)
  const next = id()
  const warning = await post('create', { once: next, input })
  const keepBoth = warning.obj().duplicate.mark
  assert.ok(keepBoth)
  assert.equal(p.list(uid).length, 1)
  const results = await Promise.all([
    post('create', { once: next, input, keepBoth }),
    post('create', { once: next, input, keepBoth }),
  ])
  assert.deepEqual(results.map((x) => x.code).sort(), [200, 409])
  assert.equal(p.list(uid).length, 2)
  assert.equal(p.one("SELECT count(*) n FROM queue WHERE kind='call'").n, 2)
})

test('the authenticated text signup route pins the account and disallows SMS OTP or automatic enrollment', async (t) => {
  const { p, req, login, tel, uid } = await rig(t)
  const h = await login()
  await req('/api/preferences', 'POST', { zone: 'America/Toronto' }, h)
  const choice = { enabled: true, confirm: true, policy: 'bellmark-sms-v1' }
  const route = '/api/phone/texts'
  const enroll = (data, headers = h) => req(route, 'POST', data, headers)
  const invoked = []
  tel.texts = async (payload) => {
    invoked.push(payload)
    return { sms: payload.enabled }
  }
  assert.equal((await enroll(choice)).code, 409)
  const limits = { ...p.policy().limits, sms: 3, allSms: 12 }
  p.setLimits({ rev: p.policy().rev, limits }, 'remind')
  assert.equal((await enroll({ ...choice, ref: id(32) })).code, 400)
  assert.equal((await enroll({ ...choice, number: '+14165550111' })).code, 400)
  assert.equal((await enroll({ ...choice, confirm: false })).code, 409)
  assert.equal((await enroll({ ...choice, policy: 'other' })).code, 409)
  assert.equal((await enroll(choice, { ...h, 'X-Bellmark-CSRF': 'wrong' })).code, 403)
  assert.equal(
    (await req('/api/phone/choices', 'POST', { calls: true, confirm: true, sms: true }, h)).code,
    409,
  )
  assert.equal(
    (
      await req(
        '/api/phone/code',
        'POST',
        { number: '+14165550111', confirm: true, channel: 'sms' },
        h,
      )
    ).code,
    409,
  )
  assert.equal(invoked.length, 0)
  assert.equal((await enroll(choice)).code, 200)
  assert.deepEqual(invoked[0], { ref: p.phoneRef(uid), limits, zone: 'America/Toronto', ...choice })
  p.setLimits({ rev: p.policy().rev, limits: { ...limits, phone: 0 } }, 'monitor')
  assert.equal((await enroll({ enabled: false })).code, 200)
  assert.deepEqual(invoked[1], { ref: p.phoneRef(uid), enabled: false })
})

test('detailed text settings require the authenticated recipient, a current opt-in and CSRF', async (t) => {
  const { p, req, login, tel, uid } = await rig(t)
  const h = await login()
  await req('/api/preferences', 'POST', { zone: 'America/Toronto' }, h)
  const writes = []
  tel.format = async (input) => {
    writes.push(input)
    return { detailed: !!input.details }
  }
  const save = (body, headers = h) => req('/api/phone/format', 'POST', body, headers)
  const grant = { details: 'bellmark-details-v1', confirm: true }
  assert.equal((await save(grant)).code, 409)
  const limits = { ...p.policy().limits, sms: 3, allSms: 12 }
  p.setLimits({ rev: p.policy().rev, limits }, 'monitor')
  assert.equal((await save(grant, { ...h, 'X-Bellmark-CSRF': 'wrong' })).code, 403)
  for (const extra of [{ ref: id(32) }, { to: 'fake' }, { body: 'outbound text' }, { grant: id() }])
    assert.equal((await save({ ...grant, ...extra })).code, 400)
  for (const extra of [{ details: true }, { confirm: false }, { details: 'wrong' }])
    assert.equal((await save({ ...grant, ...extra })).code, 409)
  assert.equal(writes.length, 0)
  assert.equal((await save(grant)).code, 200)
  assert.deepEqual(writes[0], { ...grant, ref: p.phoneRef(uid) })
  p.setLimits({ rev: p.policy().rev, limits: { ...limits, phone: 0 } }, 'remind')
  assert.equal((await save({ details: false })).code, 200)
  assert.deepEqual(writes[1], { details: false, ref: p.phoneRef(uid) })
})

test('only an authenticated and intentional time request can leave the calendar', async (t) => {
  const { p, req, login, uid } = await rig(t)
  const { phrase, limits, answer } = require('../support/time')
  const log = []
  p.timeClient = {
    suggest: async (d) => {
      log.push(d)
      return answer()
    },
  }
  p.setLimits({ rev: 1, limits: { ...defaults, ...limits } }, 'monitor')
  const path = '/api/time-suggestions'
  const fields = { when: phrase, rule: 'once' }
  assert.equal((await req(path, 'POST', fields)).code, 401)
  const headers = await login()
  const post = (name, body) => req('/api/' + name, 'POST', body, headers)
  await post('preferences', { zone: 'America/Toronto', timeHelp: false })
  for (const edit of [{ Origin: 'https://example.com' }, { 'X-Bellmark-CSRF': 'bad' }])
    assert.equal((await req(path, 'POST', fields, { ...headers, ...edit })).code, 403)
  assert.equal((await post('time-suggestions', { ...fields, note: 'private' })).code, 400)
  assert.equal((await post('time-suggestions', { ...fields, uid })).code, 400)
  assert.equal((await post('preview', fields)).obj().canAsk, true)
  const preview = (await post('preview', { when: 'today at midnight', rule: 'once' })).obj()
  assert.equal(preview.exact, '2026-12-31T00:00:00')
  assert.match(preview.hint, /Midnight between/)
  const local = (await post('time-suggestions', { when: 'in 20 minutes', rule: 'once' })).obj()
  assert.equal(local.choices[0].delayMs, 1200000)
  assert.equal(log.length, 0)
  const result = (await post('time-suggestions', fields)).obj()
  assert.equal(result.choices[0].source, 'assistant')
  assert.equal(log.length, 1)
  assert.equal(p.list(uid).length, 0)
  assert.deepEqual(log[0].limits, limits)
  assert.equal(log[0].time.phrase, phrase)
  assert.equal(JSON.stringify(log).includes(uid), false)
  const request = {
    expectedZone: preview.zone,
    input: { when: preview.exact, note: 'Calendar date' },
    once: id(),
  }
  await post('preferences', { zone: 'America/Vancouver' })
  assert.equal((await post('create', request)).code, 409)
  await post('preferences', { zone: 'America/Toronto' })
  assert.equal((await post('create', request)).obj().item.due, preview.due)
  assert.equal((await post('create', request)).code, 409)
  assert.equal(p.list(uid).length, 1)
  assert.equal(p.member(uid).timeHelp, false)
})
test('signing out during a suggestion hides its response and preserves the empty calendar', async (t) => {
  const { p, req, login, uid } = await rig(t)
  const { phrase, limits, answer } = require('../support/time')
  const h = await login()
  const post = (name, body) => req('/api/' + name, 'POST', body, h)
  p.setLimits({ rev: 1, limits: { ...defaults, ...limits } }, 'monitor')
  await post('preferences', { zone: 'America/Toronto' })
  p.timeClient = {
    suggest: async () => {
      await post('logout', {})
      return answer()
    },
  }
  const reply = await post('time-suggestions', { when: phrase, rule: 'once' })
  assert.equal(reply.code, 401)
  assert.doesNotMatch(reply.body, /2027-01-05/)
  assert.equal(p.list(uid).length, 0)
})

test('suspending and restoring invalidate old sessions while opt-out and erasure stay accessible', async (t) => {
  const { p, uid, login, req, tel } = await rig(t)
  const normal = await login()
  const me = async (h) => (await req('/api/me', 'GET', undefined, h)).obj()
  const set = (action) => {
    const { handle, version } = p.access.read(uid)
    return p.access.moderate({ handle, version, action }, 'monitor')
  }
  assert.equal((await req('/api/owner/deliveries', 'POST', {}, normal)).code, 401)
  const route = '/api/owner/users'
  assert.equal(
    (await req(route, 'POST', { action: 'list', page: 1, filter: 'all' }, normal)).code,
    401,
  )
  let removed = 0
  tel.remove = async (ref) => {
    assert.equal(ref, p.phoneRef(uid))
    removed++
    return {}
  }
  set('suspend')
  assert.deepEqual(await me(normal), { authenticated: false })
  assert.equal((await req('/api/preferences', 'POST', { zone: 'UTC' }, normal)).code, 401)
  const limited = await login(true)
  assert.deepEqual(await me(limited), {
    authenticated: true,
    suspended: true,
    csrf: limited['X-Bellmark-CSRF'],
  })
  for (const path of [
    'test',
    'preview',
    'preferences',
    'time-suggestions',
    'create',
    'phone/code',
    'phone/choices',
    'phone/test',
  ]) {
    const r = await req('/api/' + path, 'POST', {}, limited)
    assert.equal(r.code, 403, path)
    assert.match(r.obj().error, /suspended/)
  }
  assert.equal((await req('/api/phone/remove', 'POST', {}, limited)).code, 200)
  assert.equal(removed, 1)
  set('restore')
  assert.deepEqual(await me(limited), { authenticated: false })
  assert.deepEqual(await me(normal), { authenticated: false })
  const fresh = await login()
  assert.equal((await me(fresh)).authenticated, true)
  set('suspend')
  const again = await login(true)
  assert.equal((await req('/api/delete', 'POST', { confirm: true }, again)).code, 200)
  assert.equal(removed, 2)
  assert.equal(p.access.read(uid), undefined)
  assert.deepEqual(await me(again), { authenticated: false })
})
test('the website gives the same editable local hour on preview and reschedule', async (t) => {
  const { login, req } = await rig(t)
  const h = await login()
  assert.equal((await req('/api/preferences', 'POST', { zone: 'America/Toronto' }, h)).code, 200)
  const body = { when: 'halfway through next Tuesday afternoon', rule: 'once' }
  const r = (await req('/api/preview', 'POST', body, h)).obj()
  assert.equal(r.exact, '2027-01-05T15:00:00')
  assert.equal(r.estimate, true)
  assert.deepEqual((await req('/api/time-suggestions', 'POST', body, h)).obj().choices, [r])
})

test('limits require a live owner session after reading the body and after awaiting providers', async (t) => {
  let active = true,
    expireOnRead = false
  const gate = {
    middleware(req, res, next) {
      req.ownerAccess = { authenticated: true, active: () => active }
      if (expireOnRead)
        req.once('end', () => {
          active = false
        })
      next()
    },
  }
  const { req, p, tel } = await rig(t, gate)
  const initial = p.policy()
  const payload = { rev: initial.rev, limits: { ...initial.limits, allCall: 17 } }
  assert.equal((await req('/api/admin')).code, 200)
  expireOnRead = true
  assert.equal((await req('/api/admin', 'POST', payload)).code, 401)
  assert.deepEqual(p.policy(), initial)
  expireOnRead = false
  active = true
  const saved = await req('/api/admin', 'POST', payload)
  assert.equal(saved.code, 200)
  assert.equal(saved.obj().limits.allCall, 17)
  tel.summary = async () => {
    active = false
    return { committed: 17 }
  }
  const cancelled = await req('/api/admin')
  assert.equal(cancelled.code, 401)
  assert.deepEqual(Object.keys(cancelled.obj()), ['error'])
  assert.match(cancelled.header['cache-control'], /no-store/)
})

test('the users endpoint rechecks the owner session after profile lookup and never exposes private data on logout', async (t) => {
  let active = true
  const gate = {
    middleware(req, res, next) {
      req.ownerAccess = { authenticated: true, active: () => active }
      next()
    },
  }
  const { req, gw, p } = await rig(t, gate)
  const id = p.enter('220000000000000007', true)
  p.preferences(id, { zone: 'America/Toronto' })
  p.create(id, { when: 'in 1h', note: 'Never in the directory' })
  p.delivery.record({ uid: id, kind: 'dm' }, 'blocked')
  const history = await req('/api/owner/deliveries', 'POST', {})
  assert.equal(history.code, 200)
  assert.equal(history.obj().summary.unreviewed, 1)
  assert.doesNotMatch(history.body, /Never in the directory|220000000000000007|uid|job/)
  gw.lookup = async () => ({ display: 'Test account', username: 'example' })
  const url = '/api/owner/users'
  const list = { action: 'list', page: 1, filter: 'all' }
  assert.equal((await req(url)).code, 405)
  const r = await req(url, 'POST', list)
  assert.equal(r.code, 200)
  assert.match(r.header['cache-control'], /no-store/)
  assert.equal(r.obj().accounts[0].username, 'example')
  assert.doesNotMatch(r.body, /Never in the directory|220000000000000007/)
  const { handle, version } = r.obj().accounts[0]
  assert.equal(
    (await req(url, 'POST', { action: 'suspend', handle, version })).obj().suspended,
    true,
  )
  assert.equal((await req(url, 'POST', { action: 'restore', handle, version })).code, 409)
  assert.equal(
    (await req(url, 'POST', { action: 'restore', handle, version: version + 1 })).obj().suspended,
    false,
  )
  p.enter('220000000000000008', true)
  gw.lookup = async () => {
    active = false
    return { display: 'Late account', username: 'forbidden' }
  }
  const late = await req(url, 'POST', list)
  assert.equal(late.code, 401)
  assert.doesNotMatch(late.body, /forbidden|example/)
})

test('the SMS signup endpoint forwards an explicit notes-only choice for the signed-in account', async (t) => {
  const { p, req, login, tel, uid } = await rig(t)
  const h = await login()
  await req('/api/preferences', 'POST', { zone: 'America/Toronto' }, h)
  p.setLimits(
    { rev: p.policy().rev, limits: { ...p.policy().limits, sms: 3, allSms: 12 } },
    'monitor',
  )
  const choice = {
    enabled: true,
    confirm: true,
    policy: 'bellmark-sms-v1',
    details: 'bellmark-notes-v1',
  }
  const calls = []
  tel.texts = async (input) => {
    calls.push(input)
    return { sms: true }
  }
  const send = (msg) => req('/api/phone/texts', 'POST', msg, h)
  assert.equal((await send({ ...choice, confirm: false })).code, 409)
  assert.equal((await send({ ...choice, details: true })).code, 409)
  assert.equal((await send({ ...choice, revision: 'invalid' })).code, 409)
  assert.equal((await send(choice)).code, 200)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], {
    ...choice,
    ref: p.phoneRef(uid),
    limits: p.policy().limits,
    zone: 'America/Toronto',
  })
})

test('iPhone web enrollment reads only masked consent state and rechecks access after the broker responds', async (t) => {
  const { p, req, login, tel, uid } = await rig(t)
  const get = (h) => req('/api/phone/agreement', 'GET', undefined, h)
  assert.deepEqual((await get()).obj(), { authenticated: false })
  const h = await login()
  assert.equal((await req('/api/preferences', 'POST', { zone: 'America/Toronto' }, h)).code, 200)
  p.create(uid, { note: 'private enrollment test', when: '4h' })
  const revision = id()
  tel.profile = async () => ({
    verified: true,
    last: '0100',
    revision,
    calls: true,
    urgent: true,
    notesAvailable: true,
    recent: [{ kind: 'call' }],
    other: 'not for the sheet',
  })
  const initial = await get(h)
  assert.equal(initial.code, 200)
  assert.match(initial.header['cache-control'], /no-store/)
  const doc = initial.obj()
  assert.deepEqual(Object.keys(doc).sort(), [
    'authenticated',
    'csrf',
    'limits',
    'name',
    'phone',
    'preferences',
  ])
  assert.deepEqual(doc.phone, { verified: true, last: '0100', revision, notesAvailable: true })
  assert.deepEqual(Object.keys(doc.preferences).sort(), ['enabled', 'installed', 'zone'])
  assert.deepEqual(Object.keys(doc.limits).sort(), ['phone', 'sms'])
  assert.equal(doc.csrf, h['X-Bellmark-CSRF'])
  assert.ok(!JSON.stringify(doc).includes('private enrollment test'))
  tel.profile = async () => ({ verified: true, last: '+14165550100', revision })
  assert.equal((await get(h)).obj().phone.last, undefined)
  tel.profile = async () => {
    const { handle, version } = p.access.read(uid)
    p.access.moderate({ handle, version, action: 'suspend' }, 'monitor')
    return { verified: true, last: '0100', revision }
  }
  assert.equal((await get(h)).code, 401)
  assert.deepEqual((await get(h)).obj(), { authenticated: false })
  const restricted = await login(true)
  assert.deepEqual((await get(restricted)).obj(), {
    authenticated: true,
    suspended: true,
    csrf: restricted['X-Bellmark-CSRF'],
  })
})

test('Pause and resume require the current account, a revision, CSRF and enabled delivery to resume', async (t) => {
  const { req, login, tel, p, uid } = await rig(t)
  const headers = await login()
  p.preferences(uid, { zone: 'America/Toronto' })
  const revision = id()
  const actions = []
  tel.delivery = async (action) => {
    actions.push(action)
    return { sms: !action.paused, smsPaused: action.paused }
  }
  const post = (body, h = headers) => req('/api/phone/delivery', 'POST', body, h)
  const pause = { paused: true, revision }
  assert.equal((await post(pause, { ...headers, 'X-Bellmark-CSRF': 'x' })).code, 403)
  assert.equal((await post({ ...pause, ref: id(32) })).code, 400)
  assert.equal((await post({ paused: true })).code, 400)
  assert.equal((await post({ ...pause, enabled: true })).code, 400)
  assert.equal((await post({ paused: false, revision })).code, 409)
  assert.equal((await post(pause)).obj().smsPaused, true)
  p.setLimits({ rev: p.policy().rev, limits: { ...defaults, sms: 30, allSms: 250 } }, 'monitor')
  assert.equal((await post({ paused: false, revision })).obj().sms, true)
  assert.deepEqual(actions, [
    { ...pause, ref: p.phoneRef(uid) },
    { paused: false, revision, ref: p.phoneRef(uid) },
  ])
})

test('subscription links are read only, revocable, future aware and discreet by default', async (t) => {
  const { req, p, uid, login } = await rig(t)
  const h = await login()
  p.preferences(uid, { zone: 'America/Toronto' })
  const item = p.create(
    uid,
    { note: 'Private, note; ' + '🍀'.repeat(55), when: 'every third Friday at 4pm', phone: false },
    { guild: '@me', channel: '330000000000000003', message: '320000000000000001' },
  )
  const setup = { confirm: true, action: 'create', titles: false }
  const api = '/api/subscription'
  assert.equal((await req(api, 'POST', setup)).code, 401)
  assert.equal(
    (await req(api, 'POST', setup, { ...h, Origin: 'https://outside.example' })).code,
    403,
  )
  const r = (await req(api, 'POST', setup, h)).obj()
  const uri = new URL(r.url).pathname
  assert.ok(/^\/calendar\/[A-Za-z\d_-]{43}\.ics$/.test(uri))
  const key = uri.slice(10, -4)
  assert.equal((await req(uri + '?x=2')).code, 404)
  assert.ok([400, 404, 405].includes((await req(uri, 'POST', {})).code))
  assert.equal((await req(uri.replace(key, 'a'.repeat(43)))).code, 404)
  assert.ok(!JSON.stringify(p.all('SELECT * FROM calendar_feeds')).includes(key))
  const me = await req('/api/me', 'GET', undefined, h)
  assert.ok(!me.body.includes(key))
  const result = await req(uri)
  assert.equal(result.code, 200)
  assert.equal(result.header['content-type'], 'text/calendar; charset=utf-8')
  assert.match(result.header['cache-control'], /no-store/)
  assert.doesNotMatch(result.body, /Private,|discord|330000|320000|VALARM|🍀/)
  assert.match(result.body, /SUMMARY:Reminder/)
  assert.ok(result.body.split('BEGIN:VEVENT').length >= 4)
  assert.equal(
    (await req(uri, 'GET', undefined, { 'If-None-Match': result.header.etag })).code,
    304,
  )
  assert.equal((await req(uri, 'HEAD')).body, '')
  const rot = (
    await req(
      api,
      'POST',
      { action: 'rotate', confirm: true, revision: r.subscription.revision, titles: true },
      h,
    )
  ).obj()
  assert.equal((await req(uri)).code, 404)
  const newLink = new URL(rot.url).pathname
  const full = await req(newLink)
  assert.ok(full.body.includes('Private\\, note\\;'))
  assert.ok(full.body.split('\r\n').every((line) => Buffer.byteLength(line) <= 75))
  assert.ok(!full.body.includes('�'))
  assert.doesNotMatch(full.body, /discord|330000|320000|VALARM/)
  assert.equal(
    (
      await req(
        api,
        'POST',
        { action: 'revoke', confirm: true, revision: r.subscription.revision },
        h,
      )
    ).code,
    409,
  )
  p.run('UPDATE account_access SET suspended=1 WHERE uid=?', uid)
  assert.equal((await req(newLink)).code, 404)
  p.run('UPDATE account_access SET suspended=0 WHERE uid=?', uid)
  p.change(uid, { action: 'cancel', id: item.id, version: item.version })
  const empty = await req(newLink, 'GET', undefined, { 'If-None-Match': full.header.etag })
  assert.equal(empty.code, 200)
  assert.doesNotMatch(empty.body, /BEGIN:VEVENT/)
  assert.equal(
    (
      await req(
        api,
        'POST',
        { action: 'revoke', confirm: true, revision: rot.subscription.revision },
        h,
      )
    ).code,
    200,
  )
  assert.equal((await req(newLink)).code, 404)
  const last = (await req(api, 'POST', setup, h)).obj()
  p.purge(uid)
  assert.equal((await req(new URL(last.url).pathname)).code, 404)
})
test('Native login has two separate proof keys, no web session, single use and expiry', async (t) => {
  const { grant, req, app, hop, p } = await rig(t)
  assert.equal(
    (await req('/companion/connect?platform=ios&return=https://example.invalid')).code,
    400,
  )
  const proof = await grant()
  assert.equal((await app('exchange', { ...proof, verifier: id(32) })).code, 401)
  const response = await app('exchange', proof)
  assert.equal(response.code, 200)
  assert.match(response.header['cache-control'], /no-store/)
  assert.equal(response.header['set-cookie'], undefined)
  const { token, device } = response.obj()
  assert.equal(device.platform, 'ios')
  assert.equal(device.available, false)
  assert.equal(device.enabled, false)
  assert.equal(p.one('select digest from devices').digest, hash(token))
  assert.equal((await app('exchange', proof)).code, 401)
  assert.equal((await app('sync', {}, token)).code, 200)
  assert.equal((await app('sync', {}, token, { Cookie: 'test=one' })).code, 403)
  assert.equal((await app('sync', {}, token, { 'X-Bellmark-App': '0' })).code, 403)
  assert.equal((await app('sync', {}, token, { Origin: ORIGIN })).code, 403)
  assert.equal((await app('sync?leak=true', {}, token)).code, 404)
  assert.equal((await app('sync', {}, id(32))).code, 401)
  assert.equal((await app('phone', {}, token)).code, 404)
  assert.equal(
    (await req('/api/me', 'GET', undefined, { Authorization: 'Bearer ' + token })).obj()
      .authenticated,
    false,
  )
  const pending = await grant('android')
  hop(2 * MIN)
  assert.equal((await app('exchange', pending)).code, 401)
  hop(90 * 24 * HOUR)
  assert.equal((await app('sync', {}, token)).code, 401)
  p.clear()
  assert.equal(p.one('select count(*) n from device_grants').n, 0)
  assert.equal(p.one('select count(*) n from devices').n, 0)
})

test('Native settings, chat consent, creation, occurrence checks, undo and signout', async (t) => {
  const { device, uid, p, hop } = await rig(t)
  const { send, state } = await device('android')
  assert.equal(state.preferences.zone, null)
  const pref = {
    previous: state.previous,
    changes: {
      zone: 'America/Toronto',
      briefing: 8,
      chat: true,
      follow: 1,
      callDelay: 15,
      timeHelp: false,
    },
  }
  assert.equal((await send('preferences', pref)).code, 400)
  const response = await send('preferences', { ...pref, chatConsent: true })
  assert.equal(response.code, 200)
  for (const [k, v] of Object.entries(pref.changes)) assert.equal(response.obj().preferences[k], v)
  assert.equal((await send('preferences', pref)).code, 409)
  assert.equal(
    (await send('preferences', { previous: response.obj().previous, changes: { phone: true } }))
      .code,
    400,
  )
  const input = {
    action: 'create',
    once: id(),
    note: 'Water the flowers',
    at: p.clock() + 2 * MIN,
    rule: 'daily',
    important: true,
    persistent: 30,
  }
  assert.equal((await send('action', { ...input, phone: true })).code, 400)
  const created = await send('action', input)
  assert.equal(created.code, 200)
  assert.equal((await send('action', input)).code, 409)
  const [row] = created.obj().items
  assert.ok(row.recurring && row.important && row.persistent === 30)
  assert.equal(row.note, input.note)
  assert.equal(row.due, input.at)
  assert.equal(p.one("select count(*) n from queue where kind in ('call','sms')").n, 0)
  const act = (action, r, extra = {}) =>
    send('action', { action, id: r.id, version: r.version, ...extra })
  assert.equal((await act('done', row)).code, 409)
  const skip = (await act('skip', row)).obj()
  assert.equal(skip.items[0].due, input.at + 24 * HOUR)
  assert.equal((await act('cancel', row)).code, 409)
  const back = (await act('undo', skip.undo)).obj().items[0]
  hop(2 * MIN)
  assert.equal((await act('snooze', back, { minutes: 7 })).code, 400)
  const nap = (await act('snooze', back, { minutes: 10 })).obj()
  assert.equal(nap.items[0].due, p.clock() + 10 * MIN)
  assert.equal(nap.undo, undefined)
  hop(10 * MIN)
  const done = (await act('done', nap.items[0])).obj()
  assert.ok(done.items[0].due > p.clock())
  const removed = (await act('cancel', done.items[0])).obj()
  assert.deepEqual(removed.items, [])
  assert.equal((await act('undo', removed.undo)).obj().items.length, 1)
  assert.equal((await send('signout')).code, 200)
  assert.equal((await send('sync')).code, 401)
  assert.equal(p.list(uid).length, 1)
})

test('Device list, revision checks, suspension, user removal and push privacy', async (t) => {
  const { p, key, uid, login, req, device, grant, app } = await rig(t)
  const calls = []
  p.mobilePush = require('../../src/companion/push').notifications(p, key, {
    ios: async (msg) => {
      calls.push(msg)
      return 'sent'
    },
  })
  const web = await login()
  const { send, state, token } = await device()
  const endpoint = crypto.randomBytes(32).toString('hex')
  const data = {
    enabled: true,
    environment: 'sandbox',
    token: endpoint,
    revision: state.device.revision,
  }
  assert.equal((await send('alerts', { ...data, environment: 'android' })).code, 400)
  assert.equal((await send('alerts', { ...data, token: 'wrong' })).code, 400)
  const updated = (await send('alerts', data)).obj()
  assert.equal(updated.device.previews, false)
  assert.equal(updated.device.enabled, true)
  assert.equal((await send('alerts', data)).code, 409)
  assert.ok(!JSON.stringify(p.one('select * from devices')).includes(endpoint))
  assert.equal((await send('test')).code, 200)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].token, endpoint)
  const list = (await req('/api/me', 'GET', undefined, web)).obj().devices
  assert.equal(list.length, 1)
  for (const secret of [token, endpoint, uid, 'address', 'digest', 'endpoint'])
    assert.ok(!JSON.stringify(list).includes(secret))
  const revoke = (revision, h = web) =>
    req('/api/device/revoke', 'POST', { id: state.device.id, confirm: true, revision }, h)
  assert.equal((await revoke(1)).code, 409)
  assert.equal((await revoke(2, { Cookie: web.Cookie })).code, 403)
  assert.deepEqual((await revoke(2)).obj().devices, [])
  assert.equal((await send('sync')).code, 401)
  const pending = await grant(),
    other = await device()
  const { handle, version } = p.access.read(uid)
  p.access.moderate({ action: 'suspend', handle, version }, 'remind')
  p.access.moderate({ action: 'restore', handle, version: version + 1 }, 'remind')
  assert.equal((await app('exchange', pending)).code, 401)
  assert.equal((await other.send('sync')).code, 401)
  const final = await device()
  p.purge(uid)
  assert.equal((await final.send('sync')).code, 401)
})
