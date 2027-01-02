'use strict'

// Loopback HTTP and the real Unix-socket phone service, with fictional
// contacts, a virtual clock and a simulated carrier. Nothing leaves the host.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const http = require('node:http')
const { scenario, MIN, zone } = require('../support/delivery')
const { id, hash } = require('../../src/shared/crypto')
const { rpc, phoneClient } = require('../../src/shared/rpc')
const { deviceAccess } = require('../../src/companion/devices')
const { services } = require('../../phone-service')
const { site } = require('../../src/web/site')
async function phoneRig(t, options = {}) {
  const x = await scenario(t, { people: 2, calls: false, notes: true, ...options })
  const { p } = x
  const dir = mkdtempSync(join(tmpdir(), 'bellmark-'))
  const key = randomBytes(32),
    path = join(dir, 'phone.sock')
  const broker = rpc(services(x.b))
  await new Promise((resolve) => broker.listen(path, resolve))
  const tel = phoneClient(path)
  const tests = []
  const { server } = site({
    p,
    key,
    tel,
    gw: { status: () => ({ connected: true }) },
    sendTest: async (uid) => {
      tests.push(uid)
      return { result: 'sent', jump: 'private-dm-address' }
    },
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    await Promise.all([server, broker].map((s) => new Promise((resolve) => s.close(resolve))))
    rmSync(dir, { recursive: true, force: true })
  })
  const access = deviceAccess(p, key)
  function grant(i, platform = 'ios') {
    const verifier = id(32)
    const callback = access.authorize(
      new URLSearchParams({ platform, challenge: hash(verifier), state: id(32) }),
    )
    return { code: new URL(callback(x.accounts[i].uid)).searchParams.get('code'), verifier }
  }
  async function client(i) {
    const { token, device } = access.exchange(grant(i))
    async function post(route, data, status = 200) {
      const payload = Buffer.from(JSON.stringify(data))
      const response = await new Promise((resolve, reject) => {
        const req = http.request(
          {
            method: 'POST',
            host: '127.0.0.1',
            port: server.address().port,
            path: '/companion/v1/' + route,
            agent: false,
            headers: {
              host: 'remind.kaveenk.com',
              'x-bellmark-app': '1',
              'x-remind-ip': '192.0.2.' + (i + 1),
              authorization: 'Bearer ' + token,
              'content-type': 'application/json',
              'content-length': payload.length,
            },
          },
          (res) => {
            let result = ''
            res.on('data', (b) => (result += b))
            res.on('end', () =>
              resolve({ status: res.statusCode, headers: res.headers, result: JSON.parse(result) }),
            )
          },
        )
        req.on('error', reject)
        req.end(payload)
      })
      assert.ok(
        [status].flat().includes(response.status),
        route + ' ' + (data.panel || data.action || '') + ' ' + (response.result.error || ''),
      )
      assert.match(response.headers['cache-control'], /no-store/)
      return response.result
    }
    const read = () => post('sync', { settings: true })
    const first = await read()
    const panel = (name, input, status = 200, previous = first.previous) =>
      post('preferences', { panel: name, input, previous }, status)
    return { read, post, first, device, panel }
  }
  return { ...x, client, grant, tel, tests, access }
}
const confirm = { confirm: true }
const callInput = (revision, calls = true) => ({
  ...confirm,
  revision,
  calls,
  urgent: calls,
  extendedWait: calls,
})
const phoneVersion = async (c) => (await c.read()).settings.phone.revision
const create = (now) => ({
  action: 'create',
  once: id(),
  at: now + MIN,
  important: true,
  note: 'Return library books',
  persistent: 0,
  rule: 'once',
})
test('Phone setup in the app requires voice consent and newest challenge, never enrolls by itself', async (t) => {
  const x = await phoneRig(t)
  const { ref, number } = x.accounts[0]
  x.b.remove(ref)
  x.hop(16000)
  let code
  const submit = x.carrier.submit
  x.carrier.submit = (...args) => {
    if (args[0] === 'verify') code = args[2]
    return submit(...args)
  }
  const c = await x.client(0)
  const revision = c.first.settings.phone.revision
  const input = { revision, number, channel: 'voice', ...confirm }
  await c.panel('code', { ...input, confirm: false }, 400)
  await c.panel('code', { ...input, ref }, 400)
  await c.panel('code', { ...input, channel: 'sms' }, 409)
  const challenge = await c.panel('code', input)
  assert.ok(code && challenge.settings.phone.pending > x.clock())
  assert.equal(challenge.settings.phone.retryMs, 15000)
  assert.ok(!JSON.stringify(challenge).includes(number))
  await c.panel('verify', { revision, code }, 409)
  const next = challenge.settings.phone.revision
  await c.panel('verify', { revision: next, code: code === '123456' ? '000000' : '123456' }, 400)
  const response = await c.panel('verify', { revision: next, code })
  const phone = response.settings.phone
  assert.ok(phone.verified && !phone.sms && !phone.calls && !phone.pending)
  assert.equal(phone.last, number.slice(-4))
  for (const hidden of [number, ref, 'challenge', 'identity', 'verifier'])
    assert.ok(!JSON.stringify(response).includes(hidden))
  await c.panel('verify', { revision: next, code }, 409)
  await c.panel('sample', { revision: phone.revision, confirm: false }, 400)
  x.hop(2 * MIN)
  const test = await c.panel('sample', { revision: phone.revision, ...confirm })
  assert.equal(x.voice().length, 1)
  assert.equal(test.settings.phone.calls, false)
  assert.equal(x.texts().length, 0)
})
test('The device controls calls separately, respects changes from other screens and can remove a number', async (t) => {
  const x = await phoneRig(t)
  const c = await x.client(0),
    revision = await phoneVersion(c)
  const other = await x.client(1)
  await c.panel('calls', callInput(await phoneVersion(other)), 409)
  await c.panel('calls', { ...callInput(revision), confirm: false }, 400)
  await c.panel('calls', { ...callInput(revision), sms: true }, 400)
  const on = await c.panel('calls', callInput(revision))
  assert.ok(on.settings.phone.calls && on.settings.phone.urgent && on.settings.phone.extendedWait)
  assert.equal(on.settings.phone.sms, false)
  await c.panel('sample', { ...confirm, revision }, 409)
  await c.panel('remove', { ...confirm, revision }, 409)
  await c.panel('calls', callInput(revision, false), 409)
  const off = await c.panel('calls', callInput(on.settings.phone.revision, false))
  assert.ok(
    !off.settings.phone.urgent && !off.settings.phone.extendedWait && !off.settings.phone.calls,
  )
  const removed = await c.panel('remove', { revision: off.settings.phone.revision, ...confirm })
  assert.equal(removed.settings.phone.verified, false)
  assert.equal((await other.read()).settings.phone.verified, true)
  assert.equal(x.voice().length, 0)
})
test('Only the web form can enroll. Native SMS formats, pause, resume, unsubscribe and emergency opt-outs stay separate from calls', async (t) => {
  const x = await phoneRig(t)
  const c = await x.client(0)
  const rev = () => phoneVersion(c)
  await c.panel('texts', { enabled: true, revision: await rev(), ...confirm }, 400)
  await c.panel('delivery', { paused: false, revision: await rev() }, 409)
  await x.enroll(0)
  x.allow(0)
  const revision = await rev()
  const notes = { revision, mode: 'notes', ...confirm }
  await c.panel('format', { ...notes, confirm: false }, 400)
  await c.panel('format', { ...notes, mode: 'details' }, 409)
  const saved = await c.panel('format', notes)
  assert.ok(saved.settings.phone.detailed && saved.settings.phone.notesRequested)
  await c.panel('format', { revision, mode: 'private' }, 409)
  const paused = await c.panel('delivery', { revision: await rev(), paused: true })
  const phone = paused.settings.phone
  assert.ok(phone.smsPaused && !phone.sms && phone.detailed && phone.calls)
  const resumed = await c.panel('delivery', { revision: phone.revision, paused: false })
  assert.ok(resumed.settings.phone.sms && resumed.settings.phone.detailed)
  const { rev: version, limits } = x.p.policy()
  x.p.setLimits({ rev: version, limits: { ...limits, phone: 0 } }, 'monitor')
  const generic = await c.panel('format', { revision: await rev(), mode: 'private' })
  assert.ok(!generic.settings.phone.detailed)
  await c.panel('delivery', { revision: await rev(), paused: true })
  await c.panel('delivery', { revision: await rev(), paused: false }, 409)
  const left = await c.panel('unsubscribe', { revision: await rev(), ...confirm })
  assert.ok(!left.settings.phone.sms && !left.settings.phone.smsPaused && left.settings.phone.calls)
  await c.panel('calls', callInput(await rev(), false))
  await c.panel('calls', callInput(await rev()), 409)
  assert.equal(x.texts().length, 1)
})
test('Cancelling a pending web enrollment from iPhone wins even when the carrier confirms later', async (t) => {
  const response = Promise.withResolvers()
  const x = await phoneRig(t, { submit: () => response.promise })
  const c = await x.client(0)
  const stale = await phoneVersion(c)
  const enrollment = x.enroll(0)
  try {
    const { phone } = (await c.read()).settings
    assert.equal(phone.smsPending, true)
    assert.equal(phone.sms, false)
    await c.panel('unsubscribe', { revision: stale, ...confirm }, 409)
    const off = await c.panel('unsubscribe', { revision: phone.revision, ...confirm })
    assert.equal(off.settings.phone.smsPending, false)
  } finally {
    response.resolve()
  }
  assert.equal((await enrollment).sms, false)
  x.hop(MIN)
  await x.b.reconcile()
  const { phone } = (await c.read()).settings
  assert.ok(phone.verified && !phone.sms && !phone.smsPaused && !phone.smsPending)
  await c.panel('delivery', { revision: phone.revision, paused: false }, 409)
  assert.equal(x.texts().length, 1)
  assert.equal(x.voice().length, 0)
})
test('Opted-in iPhone reminders reach the right simulated number by SMS and voice. Old clients stay private', async (t) => {
  const x = await phoneRig(t)
  await x.enroll(0)
  x.allow(0)
  const c = await x.client(0),
    rev = await phoneVersion(c)
  const after = await c.panel('format', { revision: rev, mode: 'notes', ...confirm })
  const delivery = { revision: after.settings.phone.revision, ...confirm }
  const item = create(x.clock())
  await c.post('action', { ...item, delivery: { ...delivery, revision: rev } }, 409)
  await c.post('action', { ...item, delivery: { ...delivery, confirm: false } }, 400)
  const made = await c.post('action', { ...item, delivery })
  assert.ok(made.items[0].phone)
  assert.equal(
    (await c.post('action', { ...item, once: id(), note: 'Private appointment' })).items.filter(
      (v) => v.phone,
    ).length,
    1,
  )
  await x.poll(MIN)
  assert.equal(x.dms.length, 2)
  assert.equal(x.voice().length, 1)
  assert.equal(x.texts().length, 2)
  assert.match(x.texts().at(-1).form.Body, /Return library books/)
  for (const msg of [x.voice()[0], x.texts().at(-1)])
    assert.equal(msg.form.To, x.accounts[0].number)
})
test('A future reminder can change delivery without moving the time, undo restores it, and time-zone changes require confirmation', async (t) => {
  const x = await phoneRig(t, { calls: true })
  const c = await x.client(0),
    rev = await phoneVersion(c)
  const made = await c.post('action', { ...create(x.clock()), important: false })
  const { id, version, due } = made.items[0]
  const change = {
    action: 'delivery',
    id,
    version,
    important: true,
    escalate: true,
    delivery: { revision: rev, ...confirm },
  }
  const changed = await c.post('action', change)
  assert.ok(changed.items[0].phone && changed.items[0].escalate)
  assert.equal(changed.items[0].due, due)
  await c.post('action', change, 409)
  const undone = await c.post('action', { action: 'undo', id, version: changed.undo.version })
  assert.ok(!undone.items[0].phone && !undone.items[0].escalate)
  const updated = await c.post('preferences', {
    previous: c.first.previous,
    changes: { zone: 'America/Vancouver' },
  })
  const input = { revision: rev, ...confirm }
  await c.panel('phoneZone', input, 409)
  const local = await c.panel('phoneZone', input, 200, updated.previous)
  assert.equal(local.settings.phone.zone, 'America/Vancouver')
  assert.equal(local.settings.phone.smsZone, 'America/Vancouver')
  assert.equal(local.settings.phone.calls, true)
  assert.equal(zone, 'America/Toronto')
})
test('Calendar credentials appear only on create or rotation and linked device controls cannot touch a different account', async (t) => {
  const x = await phoneRig(t)
  const c = await x.client(0),
    secondary = await x.client(0),
    other = await x.client(1)
  assert.equal(c.first.settings.devices.length, 1)
  assert.equal((await c.read()).settings.devices.length, 2)
  const feed = await c.panel('calendar', { action: 'create', titles: false, ...confirm })
  const revision = feed.settings.subscription.revision
  assert.ok(feed.settings.newLink.endsWith('.ics'))
  assert.equal((await c.read()).settings.newLink, undefined)
  assert.equal((await other.read()).settings.subscription, null)
  await other.panel('calendar', { action: 'revoke', revision, ...confirm }, 409)
  const rotated = await c.panel('calendar', {
    action: 'rotate',
    revision,
    titles: true,
    ...confirm,
  })
  assert.notEqual(feed.settings.newLink, rotated.settings.newLink)
  await c.panel('calendar', { action: 'revoke', revision, ...confirm }, 409)
  const removed = await c.panel('calendar', {
    action: 'revoke',
    revision: rotated.settings.subscription.revision,
    ...confirm,
  })
  assert.equal(removed.settings.subscription, null)
  const unlink = (d) =>
    c.panel(
      'disconnect',
      { id: d.device.id, revision: d.device.revision, ...confirm },
      d === c ? 400 : d === other ? 409 : 200,
    )
  await unlink(c)
  await unlink(other)
  await unlink(secondary)
  await secondary.post('sync', {}, 401)
  assert.equal((await other.read()).settings.devices.length, 1)
  const result = await c.panel('discord', {})
  assert.equal(x.tests.length, 1)
  assert.equal(x.tests[0], x.accounts[0].uid)
  assert.ok(!JSON.stringify(result).includes('private-dm-address'))
})
test('Account deletion requires a fresh same-account Discord proof and signs out every linked phone', async (t) => {
  const x = await phoneRig(t)
  const a = await x.client(0),
    b = await x.client(0),
    other = await x.client(1)
  await a.panel('erase', { ...confirm }, 400)
  await a.panel('erase', { ...confirm, proof: x.grant(1) }, 403)
  await a.panel('erase', { ...confirm, proof: x.grant(0, 'android') }, 403)
  const old = x.grant(0)
  x.hop(2 * MIN)
  await a.panel('erase', { ...confirm, proof: old }, 403)
  const proof = x.grant(0)
  assert.deepEqual(await a.panel('erase', { ...confirm, proof }), { signedOut: true })
  assert.throws(() => x.access.exchange(proof))
  await a.post('sync', {}, 401)
  await b.post('sync', {}, 401)
  assert.equal(x.b.profile(x.accounts[0].ref).verified, false)
  assert.equal((await other.read()).settings.phone.verified, true)
})
test('Simultaneous settings sessions use one phone revision per person and fail closed after device revocation', async (t) => {
  const x = await phoneRig(t, { people: 24, limits: { allVerify: 30 } })
  const clients = await Promise.all(x.accounts.map((_, i) => x.client(i)))
  await Promise.all(
    clients.map(async (c, i) => {
      const input = callInput(c.first.settings.phone.revision)
      const results = await Promise.all([1, 2].map(() => c.panel('calls', input, [200, 409])))
      const saved = results.filter((r) => r.settings)
      assert.equal(saved.length, 1)
      assert.ok(saved[0].settings.phone.calls)
      assert.equal(saved[0].settings.phone.last, x.accounts[i].number.slice(-4))
    }),
  )
  const base = x.tel.profile
  let release, start
  const barrier = new Promise((resolve) => {
      release = resolve
    }),
    loading = new Promise((resolve) => {
      start = resolve
    })
  x.tel.profile = async (ref) => {
    start()
    await barrier
    return base(ref)
  }
  const withheld = clients[0].post('sync', { settings: true }, 401)
  await loading
  x.access.revoke(x.accounts[0].uid, {
    ...confirm,
    id: clients[0].device.id,
    revision: clients[0].device.revision,
  })
  release()
  assert.deepEqual(Object.keys(await withheld).sort(), ['code', 'error'])
  x.tel.profile = async () => {
    throw Error('offline')
  }
  const idle = await clients[1].read()
  assert.equal(idle.settings.phone, null)
  assert.equal(idle.settings.devices.length, 1)
})

test('A mixed delivery wave respects each person’s final opt-out and note preference', async (t) => {
  const x = await phoneRig(t, {
    people: 12,
    limits: { allVerify: 30, allSms: 40, dayCents: 2200, capCents: 2500 },
  })
  const clients = await Promise.all(x.accounts.map((_, i) => x.client(i)))
  for (let i = 0; i < clients.length; i++) {
    await x.enroll(i)
    x.hop(1200)
  }
  const at = x.clock()
  await Promise.all(
    clients.map(async (c, i) => {
      const revision = await phoneVersion(c)
      const mode = i % 2 ? 'private' : 'notes'
      const saved = await c.panel('format', { revision, mode, ...confirm })
      const delivery = { revision: saved.settings.phone.revision, ...confirm }
      await c.post('action', {
        ...create(at),
        note: 'Library desk ' + String.fromCharCode(65 + i),
        important: false,
        delivery,
      })
      if (i % 4 === 0) await c.panel('unsubscribe', { ...delivery })
      if (i % 4 === 1) await c.panel('delivery', { revision: delivery.revision, paused: true })
    }),
  )
  await x.poll(MIN)
  for (let i = 0; i < 10; i++) await x.poll(1400)
  assert.equal(x.dms.length, 12)
  assert.equal(x.voice().length, 0)
  const reminders = x.texts().slice(12)
  assert.equal(reminders.length, 6)
  for (const [i, a] of x.accounts.entries()) {
    const received = reminders.filter((r) => r.form.To === a.number)
    assert.equal(received.length, i % 4 < 2 ? 0 : 1)
    if (!received.length) continue
    const text = received[0].form.Body
    if (i % 2) assert.doesNotMatch(text, /Library desk/)
    else assert.ok(text.includes('Library desk ' + String.fromCharCode(65 + i)))
  }
})

test('A paused app or revoked device cannot enable alerts. A repeated one-off call cannot double charge', async (t) => {
  const x = await phoneRig(t)
  const c = await x.client(0)
  const revision = await phoneVersion(c)
  x.hop(2 * MIN)
  const calls = await Promise.all(
    [1, 2].map(() => c.panel('sample', { revision, ...confirm }, [200, 409])),
  )
  assert.equal(calls.filter((v) => v.settings).length, 1)
  assert.equal(x.voice().length, 1)
  const paused = await c.post('preferences', {
    changes: { enabled: false },
    previous: c.first.previous,
  })
  await c.panel('calls', callInput(await phoneVersion(c)), 409, paused.previous)
  await c.panel('sample', { revision: await phoneVersion(c), ...confirm }, 409, paused.previous)
  await c.post('signout', {})
  await c.panel('calls', callInput(revision), 401, paused.previous)
  assert.equal(x.voice().length, 1)
})
