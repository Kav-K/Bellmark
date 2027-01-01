'use strict'

const { publicKey, installationEvent } = require('../../src/discord/events')
const { directChat } = require('../../src/discord/chat')
const { installEvents } = require('../../src/discord/registration')
const { phoneStore } = require('../../src/phone/store')
const { planner } = require('../../src/reminders/planner')
const { scheduler } = require('../../src/reminders/worker')
const { APP, MIN } = require('../../src/shared/constants')

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { generateKeyPairSync, sign, randomBytes } = require('node:crypto')
const { Readable } = require('node:stream')
const user = '1133445566778899001',
  other = '1133445566778899002'
function fixture(t) {
  const { publicKey: pub, privateKey } = generateKeyPairSync('ed25519')
  const key = publicKey(pub.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex'))
  let now = 1800000000000,
    clock = () => now
  const p = planner(':memory:', randomBytes(32), clock)
  const phone = phoneStore(':memory:', randomBytes(32), {}, clock)
  t.after(() => {
    p.db.close()
    phone.db.close()
  })
  const uid = p.enter(user, true, true),
    bob = p.enter(other, true, true),
    ref = p.phoneRef(uid)
  const removed = []
  const auth = { revoke: (id) => removed.push(id) }
  const event = () => ({
    version: 1,
    application_id: APP,
    type: 1,
    event: {
      type: 'APPLICATION_DEAUTHORIZED',
      timestamp: new Date(now).toISOString().replace('Z', ''),
      data: { user: { id: user, avatar: 'ignored', username: 'ignored' } },
    },
  })
  async function call(
    payload,
    {
      stamp = String(Math.floor(clock() / 1000)),
      corrupt = false,
      url = '/discord/events',
      badKey = false,
      extra = '',
    } = {},
  ) {
    const raw = Buffer.from(JSON.stringify(payload))
    const sig = sign(null, Buffer.concat([Buffer.from(stamp), raw]), privateKey)
    if (corrupt) sig[17] ^= 1
    const req = Readable.from([raw.subarray(0, 12), raw.subarray(12), Buffer.from(extra)])
    req.url = url
    req.method = 'POST'
    req.headers = {
      'content-type': 'application/json',
      'x-signature-timestamp': stamp,
      'x-signature-ed25519': sig.toString('hex'),
    }
    const res = {
      end(body) {
        assert.equal(body, undefined)
      },
    }
    await installationEvent(
      req,
      res,
      p,
      auth,
      badKey ? generateKeyPairSync('ed25519').publicKey : key,
    )
    assert.equal(res.statusCode, 204)
  }
  return {
    p,
    phone,
    uid,
    bob,
    ref,
    removed,
    call,
    event,
    step: (n) => {
      now += n
    },
    clock,
  }
}
test('only a fresh signature for this application can acknowledge a ping or change an account', async (t) => {
  const { p, uid, removed, event, call, clock } = fixture(t)
  await call({ version: 1, application_id: APP, type: 0 })
  const item = event()
  for (const opts of [
    { badKey: true },
    { extra: ' ' },
    { corrupt: true },
    { stamp: '0000000000' },
    { stamp: String(clock() / 1000 + 301) },
  ]) {
    await assert.rejects(call(item, opts), { status: 401 })
  }
  await assert.rejects(call(item, { url: '/discord/events?unexpected=1' }), { status: 404 })
  await assert.rejects(call(item, { extra: 'X'.repeat(12288) }), { status: 413 })
  await assert.rejects(call({ ...item, application_id: other }), { status: 403 })
  await assert.rejects(call({ ...item, event: { type: 'APPLICATION_AUTHORIZED' } }), {
    status: 400,
  })
  assert.equal(p.who(uid), user)
  assert.deepEqual(removed, [])
})
test('signed revocation removes only that account, sessions and queues and durably requests phone removal', async (t) => {
  const { p, phone, uid, bob, ref, removed, event, call, step } = fixture(t)
  const a = p.create(uid, { when: '1m', note: 'private one', important: true })
  p.create(bob, { when: '2h', note: 'private two' })
  p.draft(uid, { input: { note: 'draft' } })
  step(MIN)
  const job = p.claimJob()
  assert.equal(job.rid, a.id)
  const webhook = event()
  await call(webhook)
  await call(webhook)
  assert.deepEqual(removed, [uid])
  assert.equal(p.who(bob), other)
  assert.equal(p.list(bob).length, 1)
  assert.equal(p.list(uid).length, 0)
  assert.equal(p.all('SELECT * FROM drafts').length, 0)
  assert.equal(p.all('SELECT * FROM queue WHERE rid=?', a.id).length, 0)
  assert.equal(p.all('SELECT * FROM erase_phone WHERE uid=?', uid).length, 1)
  assert.throws(() => p.enter(user, true, true))
  let remaining = 1
  const worker = scheduler(
    p,
    {
      status: () => ({ connected: false }),
      clean: async () => assert.fail('offline cleanup must not depend on Discord REST'),
    },
    {
      remove: async (key) => {
        assert.equal(key, ref)
        if (remaining--) throw Error('Temporary outage')
        phone.remove(key)
      },
    },
  )
  await worker.sweep()
  assert.throws(() => p.enter(user, true, true))
  await worker.sweep()
  assert.equal(p.all('SELECT * FROM erase_phone').length, 0)
  step(2000)
  p.enter(user, true, true)
  await call(webhook)
  assert.equal(p.who(uid), user)
  assert.deepEqual(removed, [uid])
  assert.equal(p.summary().metrics.discord_revoked, 1)
})
test('a delayed event predating a newer authorization preserves the new account', async (t) => {
  const { p, uid, removed, event, call, step } = fixture(t)
  step(500)
  const old = event()
  step(4000)
  p.enter(user, true, true)
  await call(old)
  assert.equal(p.who(uid), user)
  assert.deepEqual(removed, [])
})

const freshUser = '1133445566778899003'
const dmChannel = '1712233445566778899'
function firstUse(t) {
  const setup = fixture(t)
  const { p, clock, event } = setup
  const uid = p.uidFor(freshUser)
  const grant = (overrides = {}) => {
    const body = event()
    body.event.type = 'APPLICATION_AUTHORIZED'
    body.event.data = {
      integration_type: 1,
      scopes: ['applications.commands'],
      user: { id: freshUser, username: 'unused display name' },
      ...overrides,
    }
    return body
  }
  const revoke = () => {
    const body = event()
    body.event.data.user.id = freshUser
    return body
  }
  let serial = 239999111222333444n
  const dm = (content, extra = {}) => ({
    id: String(serial++),
    type: 0,
    author: { id: freshUser },
    timestamp: new Date(clock()).toISOString(),
    channel_id: dmChannel,
    content,
    ...extra,
  })
  const replies = []
  let opened = 0
  const inbox = (onOpen = () => dmChannel) =>
    directChat(p, {
      async open(recipient) {
        assert.equal(recipient, freshUser)
        opened++
        return onOpen()
      },
      async reply(id, response, nonce, current) {
        assert.equal(id, uid)
        assert.ok(current())
        replies.push(response)
      },
      async typing() {
        assert.fail('no AI call expected')
      },
    })
  return { ...setup, uid, dm, grant, revoke, inbox, replies, opened: () => opened }
}
test('a Discord-only install can start with one DM, without a slash command, AI, website or phone', async (t) => {
  const { p, uid, dm, grant, inbox, replies, call, clock, step, opened } = firstUse(t)
  const link = grant()
  await call(link)
  await call(link)
  assert.equal(p.access.read(uid), undefined)
  const pending = p.one('SELECT * FROM dm_installs')
  assert.deepEqual(Object.keys(pending).sort(), ['at', 'expires', 'uid', 'usable'])
  assert.doesNotMatch(JSON.stringify(pending), /1133445566778899003|unused display name/)
  assert.equal(pending.at, clock())
  assert.equal(pending.uid, uid)
  assert.equal(p.summary().metrics.discord_install_received, 1)
  assert.equal(opened(), 0)
  const direct = inbox()
  step(250)
  const one = dm('Remind me to return the books in 20 minutes')
  await Promise.all([direct(one), direct(one)])
  await direct(one)
  assert.equal(replies.length, 1)
  assert.equal(p.list(uid).length, 1)
  const [item] = p.list(uid)
  assert.equal(item.note, 'return the books')
  assert.equal(item.due, clock() + 20 * MIN)
  assert.equal(item.phone, false)
  assert.ok(p.member(uid).installed)
  assert.equal(p.member(uid).chat, false)
  assert.doesNotMatch(JSON.stringify(replies), /chat:enable|Enable chat|OpenAI/)
  assert.equal(p.one('SELECT * FROM dm_installs'), undefined)
  await call(link)
  assert.equal(p.one('SELECT * FROM dm_installs'), undefined)
  assert.equal(p.summary().metrics.discord_first_dm, 1)
})
test('the first DM can arrive before the install webhook, including the original cancel request', async (t) => {
  const { p, uid, dm, grant, inbox, replies, call } = firstUse(t)
  const direct = inbox()
  const msg = dm('cancel all pending reminders')
  const pending = direct(msg)
  assert.equal(p.access.read(uid), undefined)
  await call(grant())
  await pending
  assert.equal(replies.length, 1)
  assert.match(JSON.stringify(replies), /All clear/)
  assert.doesNotMatch(JSON.stringify(replies), /Enable chat|chat:enable|OpenAI/)
  assert.equal(p.member(uid).chat, false)
})
test('unrelated installs and invalid events cannot admit a private channel', async (t) => {
  const { p, uid, call, grant, step } = firstUse(t)
  await assert.rejects(call(grant(), { corrupt: true }), { status: 401 })
  for (const options of [
    { integration_type: 0 },
    { integration_type: undefined },
    { integration_type: '1' },
    { scopes: ['identify'] },
    { scopes: 'applications.commands' },
    { guild: { id: user } },
    { user: { id: freshUser, bot: true } },
    { user: { id: freshUser, system: true } },
  ]) {
    await call(grant(options))
  }
  const old = grant()
  step(11 * MIN)
  await call(old)
  assert.equal(p.access.read(uid), undefined)
  assert.equal(p.one('SELECT * FROM dm_installs'), undefined)
})
test('creation needs the verified channel, a fresh DM after installation and live authorization', async (t) => {
  const { p, uid, dm, call, inbox, replies, grant, revoke, step, opened } = firstUse(t)
  const before = dm('cancel all pending reminders')
  step(550)
  const link = grant()
  await call(link)
  const direct = inbox()
  await direct(before)
  await direct(dm('Remind me to water basil in 20 minutes', { guild_id: dmChannel }))
  assert.equal(opened(), 0)
  await direct(dm('Remind me to water basil in 20 minutes', { channel_id: user }))
  assert.equal(opened(), 1)
  assert.equal(p.access.read(uid), undefined)
  step(MIN)
  const dropped = inbox(async () => {
    await call(revoke())
    return dmChannel
  })
  await dropped(dm('Remind me to water basil in 20 minutes'))
  await call(link)
  assert.equal(p.one('SELECT usable FROM dm_installs WHERE uid=?', uid).usable, 0)
  assert.equal(p.access.read(uid), undefined)
  assert.equal(replies.length, 0)
  assert.equal(p.list(uid).length, 0)
  step(1000)
  await call(grant({ scopes: ['identify', 'applications.commands'] }))
  await direct(dm('Remind me tomorrow at 10am to water basil'))
  assert.equal(replies.length, 1)
  assert.match(JSON.stringify(replies), /Which time zone/)
  await direct(dm('Toronto'))
  assert.equal(p.list(uid).length, 1)
  assert.equal(p.member(uid).zone, 'America/Toronto')
})
test('a late revoke compares with the Discord installation, including before the first DM arrived', async (t) => {
  const { p, uid, call, grant, revoke, step, inbox, dm, removed } = firstUse(t)
  const link = grant()
  await call(link)
  step(350)
  const removal = revoke()
  step(25000)
  await inbox()(dm('Remind me in 20 minutes to water basil'))
  assert.equal(p.list(uid).length, 1)
  await call(removal)
  await call(removal)
  assert.deepEqual(removed, [uid])
  assert.equal(p.access.read(uid), undefined)
  assert.equal(p.list(uid).length, 0)
  await call(link)
  assert.equal(p.one('SELECT usable FROM dm_installs WHERE uid=?', uid).usable, 0)
})
test('stale install retries cannot restore deleted accounts and pending grants expire', async (t) => {
  const { p, uid, call, grant, step } = firstUse(t)
  const install = grant()
  await call(install)
  step(200)
  p.enter(freshUser, true, true)
  p.purge(uid)
  await call(install)
  assert.equal(p.one('SELECT usable FROM dm_installs WHERE uid=?', uid).usable, 0)
  step(24 * 60 * MIN + 1)
  p.clear()
  await call(install)
  assert.equal(p.one('SELECT * FROM dm_installs'), undefined)
  await call(grant())
  assert.equal(p.one('SELECT usable FROM dm_installs').usable, 1)
  step(30 * 24 * 60 * MIN + 1)
  p.clear()
  assert.equal(p.one('SELECT * FROM dm_installs'), undefined)
})
test('event publication adds only install proof, preserves removal and refuses unrelated settings', async () => {
  const before = {
    id: APP,
    name: 'Bellmark',
    event_webhooks_url: 'https://remind.kaveenk.com/discord/events',
    event_webhooks_status: 2,
    event_webhooks_types: ['APPLICATION_DEAUTHORIZED'],
  }
  let state = structuredClone(before)
  const writes = []
  const rest = {
    async get(path) {
      assert.equal(path, '/applications/@me')
      return structuredClone(state)
    },
    async patch(path, { body }) {
      assert.equal(path, '/applications/@me')
      writes.push(body)
      Object.assign(state, body)
    },
  }
  await installEvents(rest)
  assert.deepEqual(writes, [
    { event_webhooks_types: ['APPLICATION_DEAUTHORIZED', 'APPLICATION_AUTHORIZED'] },
  ])
  state.event_webhooks_types.reverse()
  await installEvents(rest)
  for (const changes of [
    { event_webhooks_url: 'https://example.com/other' },
    { id: other },
    { event_webhooks_types: ['ENTITLEMENT_CREATE'] },
    { event_webhooks_status: 3 },
  ]) {
    state = { ...before, ...changes }
    await assert.rejects(installEvents(rest))
  }
  assert.equal(writes.length, 1)
})

test('two different first DMs keep their order and a repeated event stays single', async (t) => {
  const { p, uid, dm, grant, inbox, replies, call, opened } = firstUse(t)
  const direct = inbox()
  const first = dm('Remind me in 25 minutes to water basil')
  const next = dm('What reminders do I have?')
  const all = Promise.all([direct(first), direct(first), direct(next)])
  await call(grant())
  await all
  assert.equal(opened(), 1)
  assert.equal(p.list(uid).length, 1)
  assert.equal(replies.length, 2)
  assert.match(JSON.stringify(replies[0]), /Scheduled/)
  assert.match(JSON.stringify(replies[1]), /water basil/)
})
test('an old DM cannot cross deletion, time skew or a fresh private installation', async (t) => {
  const { p, uid, dm, grant, inbox, replies, call, step, clock } = firstUse(t)
  const stale = dm('cancel all pending reminders')
  step(250)
  await call(grant())
  const direct = inbox()
  await direct(dm('Remind me in 15 minutes to return books'))
  await direct(stale)
  await direct(
    dm('cancel all pending reminders', { timestamp: new Date(clock() + 20000).toISOString() }),
  )
  assert.equal(p.list(uid).length, 1)
  assert.equal(replies.length, 1)
})
test('a local deletion wins even when the install timestamp is slightly ahead', async (t) => {
  const { uid, clock, p, grant, call } = firstUse(t)
  p.enter(freshUser, false)
  const ahead = grant()
  ahead.event.timestamp = new Date(clock() + 500).toISOString()
  await call(ahead)
  assert.equal(p.one('SELECT usable FROM dm_installs WHERE uid=?', uid).usable, 1)
  p.purge(uid)
  await call(ahead)
  assert.equal(p.one('SELECT usable FROM dm_installs WHERE uid=?', uid).usable, 0)
})
