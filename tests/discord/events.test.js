'use strict'

const { publicKey, revocation } = require('../../src/discord/events')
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
    await revocation(req, res, p, auth, badKey ? generateKeyPairSync('ed25519').publicKey : key)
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
