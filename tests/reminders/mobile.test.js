'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const { EventEmitter } = require('node:events')
const { planner } = require('../../src/reminders/planner')
const { scheduler } = require('../../src/reminders/worker')
const { deviceAccess } = require('../../src/companion/devices')
const { notifications, configured } = require('../../src/companion/push')
const { transport } = require('../../src/companion/apple')
const { firebase } = require('../../src/companion/firebase')
const { id, hash } = require('../../src/shared/crypto')
const { MIN, DAY } = require('../../src/shared/constants')
function rig(t, handler = () => 'sent') {
  let now = Date.parse('2026-12-30T15:00:00Z')
  const key = crypto.randomBytes(32)
  const p = planner(':memory:', key, () => now)
  t.after(() => p.db.close())
  const devices = deviceAccess(p, key),
    uid = p.enter('210000000000000000', true, true)
  p.preferences(uid, { zone: 'America/Toronto' })
  const sent = []
  const capture = async (msg) => {
    sent.push(msg)
    return handler(msg, sent.length)
  }
  const providers = { ios: capture, android: capture }
  p.mobilePush = notifications(p, key, providers)
  function link(platform = 'ios', owner = uid) {
    const verifier = id(32)
    const grant = devices.authorize(
      new URLSearchParams({ challenge: hash(verifier), state: id(32), platform }),
    )
    const code = new URL(grant(owner)).searchParams.get('code')
    return devices.exchange({ code, verifier }).device
  }
  function enable(
    device,
    previews = false,
    token = device.platform === 'ios' ? crypto.randomBytes(32).toString('hex') : id(80),
  ) {
    return devices.update(
      device,
      {
        enabled: true,
        previews,
        token,
        environment: device.platform === 'ios' ? 'sandbox' : 'android',
        revision: device.revision,
      },
      providers,
    )
  }
  function add(more = {}) {
    return p.create(uid, { note: 'Check the oven', when: 'in 2 minutes', phone: false, ...more })
  }
  return {
    uid,
    p,
    link,
    enable,
    add,
    devices,
    providers,
    sent,
    tick: () => p.mobilePush.tick(),
    hop: (ms) => (now += ms),
  }
}
test('Independent push per phone while Discord is offline, no note without opt-in and no duplicate', async (t) => {
  const { p, uid, link, enable, add, sent, hop, tick } = rig(t)
  enable(link())
  enable(link('android'), true)
  const item = add({ persistent: 15 })
  const worker = scheduler(p, { status: () => ({ connected: false }) }, {})
  await tick()
  assert.equal(sent.length, 0)
  hop(2 * MIN)
  await Promise.all([worker.tick(), tick(), worker.tick()])
  assert.equal(sent.length, 2)
  assert.deepEqual(sent.map((x) => x.body).sort(), ['A reminder is due.', 'Check the oven'])
  assert.equal(new Set(sent.map((x) => x.tag)).size, 2)
  assert.equal(p.one("select state from queue where kind='dm'").state, 'waiting')
  assert.equal(p.delivery.summary().sent, 2)
  assert.equal(p.one("select count(*) n from hits where kind='dm'").n, 0)
  hop(15 * MIN)
  await tick()
  assert.equal(sent.length, 4)
  assert.equal(new Set(sent.map((x) => x.event)).size, 4)
  assert.equal(new Set(sent.map((x) => x.tag)).size, 2)
  assert.ok(sent.every((x) => /^[\w-]{43}$/.test(x.event) && x.event !== x.tag))
  assert.equal(sent.filter((x) => x.body === 'A reminder is still waiting.').length, 1)
  p.change(uid, { action: 'done', id: item.id, version: 1 })
  hop(15 * MIN)
  await tick()
  assert.equal(sent.length, 4)
  assert.equal(p.one('select count(*) n from push_jobs').n, 0)
  assert.equal(p.delivery.summary().sent, 4)
  assert.doesNotMatch(JSON.stringify(p.delivery.history({})), /oven|token|address|uid|revision/)
  await worker.stop()
})
test('Pause, revocation, edit and removal cancel in-flight push before the network POST', async (t) => {
  for (const op of ['pause', 'suspend', 'signout', 'edit', 'erase', 'disable']) {
    let ready
    const gate = new Promise((r) => {
      ready = r
    })
    let actuallySent = false
    const { uid, p, link, enable, add, hop, tick, devices, providers } = rig(t, async (msg) => {
      await gate
      if (!msg.valid()) return 'off'
      actuallySent = true
      return 'sent'
    })
    const d = enable(link()),
      r = add()
    hop(2 * MIN)
    const work = tick()
    const { handle, version } = p.access.read(uid)
    switch (op) {
      case 'pause':
        p.preferences(uid, { enabled: false })
        break
      case 'suspend':
        p.access.moderate({ handle, version, action: 'suspend' }, 'monitor')
        break
      case 'signout':
        devices.revoke(uid, { id: d.id, revision: d.revision, confirm: true })
        break
      case 'edit':
        p.change(uid, { id: r.id, version: r.version, action: 'snooze', when: '10m' })
        break
      case 'erase':
        p.purge(uid)
        break
      case 'disable':
        devices.update(d, { revision: d.revision, enabled: false }, providers)
        break
    }
    ready()
    await work
    assert.equal(actuallySent, false, op)
    assert.equal(p.delivery.summary().sent, 0)
  }
})
test('A reused device address cannot cross accounts or be reclaimed by an older login', (t) => {
  const { p, uid, link, enable, devices, hop } = rig(t)
  const old = link(),
    token = crypto.randomBytes(32).toString('hex')
  const linked = enable(link(), false, token)
  const second = p.enter('211111111111111111', true, true)
  assert.throws(() => enable(link('ios', second), true, token), /Disconnect/)
  assert.throws(() => enable(old, true, token), /Disconnect/)
  hop(5)
  enable(link(), false, token)
  assert.equal(devices.byID(linked.id), undefined)
  link()
  link()
  link()
  assert.throws(() => link(), /Five phones/)
  assert.equal(devices.devices(uid).length, 5)
})
test('Rejected push retries are bounded. Ambiguous and permanent failures never replay', async (t) => {
  for (const reason of ['uncertain', 'gone', 'retry', 'failed', 'unavailable']) {
    const { p, link, enable, add, hop, tick, sent, devices } = rig(t, () => reason)
    const d = enable(link())
    add()
    hop(2 * MIN)
    await tick()
    for (let i = 0; i < 8; i++) {
      hop(MIN)
      await tick()
    }
    assert.equal(sent.length, ['retry', 'unavailable'].includes(reason) ? 3 : 1, reason)
    assert.equal(new Set(sent.map((msg) => msg.event)).size, 1)
    assert.equal(p.delivery.summary().unreviewed, 1)
    assert.equal(devices.byID(d.id).endpoint === null, reason === 'gone')
    assert.equal(p.one('select count(*) n from delivery_log').n, 1)
  }
})
test('A lost lease becomes uncertain, with no late push to a newly authorized device', async (t) => {
  const { p, link, enable, add, hop, tick, sent } = rig(t)
  const d = enable(link()),
    item = add()
  hop(2 * MIN + 1)
  enable(link('android'))
  const source = p.one("select job from queue where rid=? and kind='dm'", item.id).job
  p.run(
    "insert into push_jobs(job,source,rid,version,device,revision,at,ready,state,tries) values(?,?,?,?,?,?,?,?,'working',1)",
    id(),
    source,
    item.id,
    item.version,
    d.id,
    d.revision,
    item.due,
    item.due,
  )
  await tick()
  assert.equal(sent.length, 0)
  assert.equal(p.delivery.history({}).entries[0].state, 'uncertain')
})
test('Previews refresh for future persistent alerts, opt-out is immediate, device ages out', async (t) => {
  const { p, link, enable, add, hop, tick, sent, devices, providers } = rig(t)
  const d = enable(link())
  add({ persistent: 30 })
  hop(2 * MIN)
  await tick()
  hop(10 * MIN)
  const updated = enable(d, true, devices.address(d))
  hop(20 * MIN)
  await tick()
  assert.deepEqual(
    sent.map((x) => x.body),
    ['A reminder is due.', 'Check the oven'],
  )
  devices.update(updated, { enabled: false, revision: updated.revision }, providers)
  hop(30 * MIN)
  await tick()
  assert.equal(sent.length, 2)
  hop(90 * DAY)
  p.clear()
  assert.equal(devices.byID(d.id), undefined)
})
test('Upgrading a phone to TestFlight moves only future notifications to production', async (t) => {
  const { link, enable, devices, providers, add, hop, tick, p, sent } = rig(t)
  const initial = enable(link())
  add({ persistent: 30 })
  hop(2 * MIN)
  await tick()
  assert.equal(sent[0].environment, 'sandbox')
  const token = crypto.randomBytes(32).toString('hex')
  hop(MIN)
  const updated = devices.update(
    initial,
    {
      revision: initial.revision,
      enabled: true,
      environment: 'production',
      token,
      previews: false,
    },
    providers,
  )
  assert.notEqual(updated.address, token)
  assert.equal(updated.id, initial.id)
  assert.equal(updated.revision, initial.revision + 1)
  assert.equal(await p.mobilePush.sample(initial), 'off')
  assert.equal(await p.mobilePush.sample(updated), 'sent')
  assert.equal(sent[1].body, 'Your test notification arrived. You’re all set.')
  hop(29 * MIN)
  await tick()
  await tick()
  assert.equal(sent.length, 3)
  assert.equal(sent[2].body, 'A reminder is still waiting.')
  assert.ok(sent.slice(1).every((msg) => msg.environment === 'production' && msg.token === token))
  devices.revoke(updated.uid, { id: updated.id, revision: updated.revision, confirm: true })
  assert.equal(await p.mobilePush.sample(updated), 'off')
  assert.ok(sent.every((msg) => !msg.valid()))
})
test('TestFlight and development use separate Apple connections without fallback', async () => {
  const opens = [],
    requests = []
  const send = transport((origin) => {
    opens.push(origin)
    const connection = new EventEmitter()
    connection.setTimeout = () => {}
    connection.close = () => connection.emit('close')
    connection.request = (headers) => {
      const req = new EventEmitter()
      req.close = () => req.emit('close')
      req.end = () => {
        requests.push([origin, headers[':path'], headers['apns-topic']])
        req.emit('response', { ':status': origin.includes('sandbox') ? 200 : 400 })
        req.emit('data', Buffer.from('{"reason":"BadDeviceToken"}'))
        req.emit('end')
      }
      return req
    }
    return connection
  })
  const prod = 'https://api.push.apple.com',
    sandbox = 'https://api.sandbox.push.apple.com'
  const fixture = { tag: 'alert', seconds: 60, body: 'A reminder is due.' }
  for (const environment of ['production', 'sandbox', 'production']) {
    const token = (environment === 'sandbox' ? 'bb' : 'aa').repeat(32)
    assert.equal(
      await send({ ...fixture, environment, token }),
      environment === 'sandbox' ? 'sent' : 'failed',
    )
  }
  send.close()
  assert.deepEqual(opens, [prod, sandbox])
  assert.deepEqual(
    requests,
    [prod, sandbox, prod].map((origin) => [
      origin,
      '/3/device/' + (origin === prod ? 'aa' : 'bb').repeat(32),
      'com.kaveenk.bellmark',
    ]),
  )
})
test('A missing or broken provider is isolated', () => {
  let errors = 0
  const unavailable = configured(
    (f) => {
      if (f.startsWith('apns')) throw Object.assign(new Error(), { code: 'ENOENT' })
      return Buffer.from('{}')
    },
    () => errors++,
  )
  assert.deepEqual(unavailable, {})
  assert.equal(errors, 1)
})
test('Apple client uses a fixed topic, expected sandbox, HTTP/2 expiration, no replay and handles stale addresses', async () => {
  const captured = [],
    queue = [
      [200, ''],
      [410, 'Unregistered'],
      [429, 'TooManyRequests'],
      [403, 'BadCertificate'],
      [0, ''],
    ]
  let count = 0
  const send = transport(
    (origin) => {
      count++
      assert.equal(origin, 'https://api.sandbox.push.apple.com')
      const c = new EventEmitter()
      c.close = () => {
        c.closed = true
        c.emit('close')
      }
      c.setTimeout = () => {}
      c.request = (headers) => {
        const req = new EventEmitter()
        req.close = () => {
          req.closed = true
          req.emit('close')
        }
        req.end = (data) => {
          captured.push([headers, JSON.parse(data)])
          const [status, reason] = queue.shift()
          if (!status) return req.emit('error', new Error('reset'))
          req.emit('response', { ':status': status })
          req.emit('data', Buffer.from(JSON.stringify({ reason })))
          req.emit('end')
        }
        return req
      }
      return c
    },
    () => 1600000000000,
  )
  const payload = {
    token: 'a1'.repeat(32),
    environment: 'sandbox',
    tag: 'sample',
    event: 'one-alert',
    seconds: 120,
    body: 'Private alert',
  }
  assert.equal(await send({ ...payload, environment: 'test' }), 'failed')
  assert.equal(await send({ ...payload, valid: () => false }), 'off')
  for (const state of ['sent', 'gone', 'retry', 'failed', 'uncertain'])
    assert.equal(await send(payload), state)
  assert.equal(count, 1)
  assert.equal(captured.length, 5)
  const [headers, body] = captured[0]
  assert.equal(headers['apns-topic'], 'com.kaveenk.bellmark')
  assert.equal(headers['apns-expiration'], '1600000120')
  assert.equal(headers['apns-push-type'], 'alert')
  assert.equal(body.aps.alert.body, payload.body)
  assert.equal(headers['apns-collapse-id'], 'sample')
  assert.equal(body.event, 'one-alert')
  send.close()
})
test('FCM v1 has a single-flight grant, explicit package, generic body, no topic, and post-grant revocation', async () => {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
  let grants = 0
  const bodies = []
  const send = firebase(
    { project: 'bellmark-test', service: 'bellmark-sender' },
    privateKey.export({ type: 'pkcs8', format: 'pem' }),
    async (url, req) => {
      if (url.startsWith('https://oauth2.googleapis.com/')) {
        grants++
        return {
          ok: true,
          json: async () => ({ token_type: 'Bearer', access_token: 'example', expires_in: 900 }),
        }
      }
      assert.equal(url, 'https://fcm.googleapis.com/v1/projects/bellmark-test/messages:send')
      assert.equal(req.redirect, 'error')
      bodies.push(JSON.parse(req.body))
      if (bodies.length === 2)
        return {
          ok: false,
          status: 404,
          json: async () => ({
            error: {
              details: [
                {
                  '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError',
                  errorCode: 'UNREGISTERED',
                },
              ],
            },
          }),
        }
      return { ok: true, json: async () => ({ name: 'projects/example/messages/example' }) }
    },
  )
  const payload = { token: id(80), tag: 'sample', seconds: 60, body: 'A reminder is due.' }
  assert.deepEqual(
    await Promise.all([send(payload), send({ ...payload, valid: () => false }), send(payload)]),
    ['sent', 'off', 'gone'],
  )
  assert.equal(grants, 1)
  assert.equal(bodies.length, 2)
  const { message: m, validate_only } = bodies[0]
  assert.equal(validate_only, false)
  assert.equal(m.token, payload.token)
  assert.equal(m.topic, undefined)
  assert.equal(m.notification.body, payload.body)
  assert.equal(m.android.restricted_package_name, 'com.kaveenk.bellmark')
  assert.equal(m.android.notification.visibility, 'PRIVATE')
})

test('Provider isolation, bounded workers and fairness for phones with multiple reminders', async (t) => {
  for (const stalled of ['android', 'ios']) {
    const gate = Promise.withResolvers(),
      pending = new Set()
    let duplicate = false,
      peak = 0
    const { p, link, enable, hop, tick, sent } = rig(t, async (msg) => {
      if (pending.has(msg.token)) duplicate = true
      pending.add(msg.token)
      peak = Math.max(peak, pending.size)
      if ((msg.environment === 'android') === (stalled === 'android')) await gate.promise
      await new Promise((r) => setImmediate(r))
      pending.delete(msg.token)
      return 'sent'
    })
    const other = stalled === 'android' ? 'ios' : 'android'
    for (let i = 0; i < 15; i++) {
      const uid = p.enter(String(211000000000000000n + BigInt(i)), true, true)
      p.preferences(uid, { zone: 'America/Toronto' })
      enable(link('ios', uid))
      enable(link('android', uid))
      for (let j = 0; j < 2; j++)
        p.create(uid, { note: 'Share ' + j, when: 'in 2 minutes', phone: false })
    }
    hop(2 * MIN)
    const first = tick()
    for (let i = 0; i < 22; i++) await new Promise((r) => setImmediate(r))
    const count = (platform) =>
      sent.filter((m) => (m.environment === 'android') === (platform === 'android')).length
    assert.equal(count(other), 30)
    assert.ok(count(stalled) > 0 && count(stalled) <= 7)
    const next = p.enter('212999999999999999', true, true)
    p.preferences(next, { zone: 'America/Toronto' })
    enable(link(other, next))
    p.create(next, { note: 'Still runs', when: 'in 20 seconds', phone: false })
    hop(21000)
    // Wait for the rapid lane to refill despite an outage across the other one.
    await tick()
    assert.equal(count(other), 31)
    gate.resolve()
    await first
    await tick()
    assert.equal(duplicate, false)
    assert.ok(peak <= 13)
    assert.equal(p.mobilePush.busy, false)
    assert.equal(p.summary().pushQueue.waiting, 0)
    assert.equal(p.delivery.summary().sent, 61)
    assert.equal(
      p.delivery.history({}).entries.some((e) => e.state === 'uncertain'),
      false,
    )
  }
})
test('Retry deadlines honor provider headers, remain bounded and never extend an occurrence', async (t) => {
  const { retryAfter } = require('../../src/companion/retry')
  const now = Date.parse('2027-01-01T08:00:00Z')
  assert.deepEqual(retryAfter('180', now), { retryAt: now + 3 * MIN })
  assert.deepEqual(retryAfter(new Date(now + 4 * MIN).toUTCString(), now), {
    retryAt: now + 4 * MIN,
  })
  assert.deepEqual(retryAfter('864000', now), { retryAt: now + DAY })
  assert.equal(retryAfter('bad', now), 'retry')
  const { link, enable, add, tick, sent, p, hop } = rig(t, (_, i) =>
    i === 1 ? { retryAt: p.clock() + 5 * MIN } : 'sent',
  )
  enable(link())
  add()
  hop(2 * MIN)
  await tick()
  hop(5 * MIN - 1)
  await tick()
  assert.equal(sent.length, 1)
  hop(6100)
  await tick()
  assert.equal(sent.length, 2)
  assert.equal(p.delivery.summary().sent, 1)
  const expired = rig(t, () => ({ retryAt: expired.p.clock() + 15 * MIN }))
  expired.enable(expired.link())
  expired.add()
  expired.hop(2 * MIN)
  await expired.tick()
  expired.hop(16 * MIN)
  await expired.tick()
  assert.equal(expired.sent.length, 1)
  assert.equal(expired.p.delivery.summary().failed, 1)
})
test('Refreshing an address keeps waiting retries and replaces a revoked pre-send address once', async (t) => {
  for (const refresh of ['waiting', 'connecting', 'submitted']) {
    const gate = Promise.withResolvers()
    const { link, enable, add, hop, tick, p, sent } = rig(t, async (msg, n) => {
      if (n > 1) return 'sent'
      if (refresh === 'waiting') return 'retry'
      await gate.promise
      if (refresh === 'submitted') return 'uncertain'
      return msg.valid() ? 'sent' : 'off'
    })
    const before = enable(link(), true)
    add()
    hop(2 * MIN)
    const pending = tick()
    if (refresh === 'waiting') await pending
    hop(1200)
    const current = enable(before, false)
    assert.equal(current.enabledAt, before.enabledAt)
    assert.throws(() => enable(before, true), /Refresh/)
    gate.resolve()
    await pending
    hop(2 * MIN)
    await tick()
    await tick()
    assert.equal(sent.length, refresh === 'submitted' ? 1 : 2)
    if (refresh !== 'submitted') {
      assert.notEqual(sent[1].token, sent[0].token)
      assert.equal(sent[1].body, 'A reminder is due.')
      assert.equal(p.delivery.summary().sent, 1)
    }
  }
})
test('Only the active session can renew, once an hour, within the absolute lifetime', (t) => {
  const { devices, uid, hop, providers, p } = rig(t)
  const verifier = id(32)
  const issue = devices.authorize(
    new URLSearchParams({ challenge: hash(verifier), state: id(32), platform: 'ios' }),
  )
  const grant = devices.exchange({ code: new URL(issue(uid)).searchParams.get('code'), verifier })
  const read = () => devices.session('Bearer ' + grant.token)
  const initial = read()
  hop(59 * MIN)
  assert.equal(read().seen, initial.seen)
  hop(MIN)
  assert.equal(read().seen, p.clock())
  for (let n = 1; n <= 4; n++) {
    hop(80 * DAY)
    const renewed = read()
    assert.equal(renewed.expires, Math.min(initial.created + 365 * DAY, p.clock() + 90 * DAY))
  }
  hop(initial.created + 365 * DAY - p.clock())
  assert.throws(read, /Sign in/)
  assert.throws(
    () => devices.update(initial, { revision: 1, enabled: false }, providers),
    /Sign in/,
  )
})
test('Apple honors service and per-device rejection windows and recomputes expiration at POST', async () => {
  let now = 1700000000000,
    lifetime = 35
  const events = [],
    replies = [
      [429, '200'],
      [500, '4'],
      [200, undefined],
    ]
  const send = transport(
    () => {
      const c = new EventEmitter()
      c.setTimeout = () => {}
      c.close = () => c.emit('close')
      c.request = (h) => {
        const req = new EventEmitter()
        req.close = () => req.emit('close')
        req.end = () => {
          events.push(h['apns-expiration'])
          const [status, header] = replies.shift()
          req.emit('response', { ':status': status, 'retry-after': header })
          req.emit('end')
        }
        return req
      }
      return c
    },
    () => now,
  )
  const job = {
    token: 'ab'.repeat(32),
    tag: 'test',
    environment: 'production',
    body: 'Due',
    seconds: 900,
    remaining: () => lifetime,
  }
  assert.deepEqual(await send(job), { retryAt: now + 200000 })
  assert.deepEqual(await send(job), { retryAt: now + 15 * MIN })
  lifetime = 0
  assert.equal(await send(job), 'missed')
  lifetime = 9
  assert.equal(await send(job), 'sent')
  assert.deepEqual(events, ['1700000035', '1700000035', '1700000009'])
  send.close()
})
test('Firebase backs off authorization failures without a grant storm, then rechecks expiry', async () => {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
  let now = 1700000000000,
    grants = 0,
    posts = 0
  const send = firebase(
    { project: 'bellmark-test', service: 'bellmark-sender' },
    privateKey.export({ type: 'pkcs8', format: 'pem' }),
    async (url, req) => {
      if (url.includes('oauth2.googleapis.com')) {
        if (++grants === 1)
          return { ok: false, status: 503, headers: new Headers({ 'Retry-After': '180' }) }
        return {
          ok: true,
          json: async () => ({ access_token: 'example', token_type: 'bearer', expires_in: 900 }),
        }
      }
      posts++
      assert.equal(JSON.parse(req.body).message.android.ttl, '4s')
      return {
        ok: false,
        status: 429,
        json: async () => ({}),
        headers: new Headers({ 'retry-after': '180' }),
      }
    },
    () => now,
  )
  const job = { token: id(80), body: 'Due', tag: 'test', seconds: 900, remaining: () => 4 }
  const retry = { retryAt: now + 180000 }
  for (const r of await Promise.all(Array.from({ length: 64 }, () => send(job))))
    assert.deepEqual(r, retry)
  now += 179999
  assert.deepEqual(await send(job), retry)
  assert.equal(grants, 1)
  now++
  assert.equal(await send({ ...job, remaining: () => 0 }), 'missed')
  assert.deepEqual(await send(job), { retryAt: now + 180000 })
  assert.equal(grants, 2)
  assert.equal(posts, 1)
})

test('Cold recovery records missing pushes once and never sends a stale or newly linked alert', async (t) => {
  const { p, link, enable, hop, sent, add, tick } = rig(t)
  enable(link())
  add()
  hop(20 * MIN)
  enable(link('android'))
  await tick()
  hop(2 * MIN)
  await tick()
  assert.equal(sent.length, 0)
  const entries = p.delivery.history({}).entries
  assert.equal(entries.length, 1)
  assert.equal(entries[0].state, 'missed')
  assert.equal(p.delivery.summary().unreviewed, 1)
  assert.equal(p.summary().pushQueue.waiting, 0)
})
test('A slow enrollment wave has separate capacity and leaves delivery workers available', async (t) => {
  const gate = Promise.withResolvers()
  const { link, enable, p, add, hop, tick, sent } = rig(t, async (msg) => {
    if (msg.body.startsWith('Your test')) await gate.promise
    return 'sent'
  })
  const phone = enable(link()),
    other = enable(link('android'))
  const sample = p.mobilePush.sample
  const owner = p.enter('210000000000000041', true, true)
  const second = enable(link('ios', owner))
  const testing = [sample(phone), sample(second), sample(other)]
  assert.equal(await sample(phone), 'busy')
  add()
  hop(2 * MIN)
  await tick()
  assert.equal(sent.length, 5)
  assert.equal(p.mobilePush.busy, true)
  assert.equal(p.delivery.summary().sent, 2)
  gate.resolve()
  assert.deepEqual(await Promise.all(testing), ['sent', 'sent', 'sent'])
  assert.equal(p.mobilePush.busy, false)
  p.mobilePush.stop()
  assert.equal(await sample(phone), 'off')
})
test('Only aggregate provider health, push wait and certificate warnings reach admin', (t) => {
  const { p, providers } = rig(t)
  const { capacity } = require('../../src/web/capacity')
  providers.ios.expires = p.clock() + 7 * DAY
  const health = p.mobilePush.health()
  assert.deepEqual(health, { ios: true, android: true, appleDays: 7 })
  const draw = (push, seconds) =>
    capacity({
      ...p.summary(),
      push,
      pushQueue: { waiting: 4, oldestSeconds: seconds },
    }).alerts.filter((a) => ['apns', 'fcm', 'pushQueue'].includes(a.key))
  assert.deepEqual(draw({ ...health, appleDays: 31 }, 59), [])
  assert.equal(draw(health, 60).find((a) => a.key === 'pushQueue').level, 'warn')
  assert.equal(draw(health, 180).find((a) => a.key === 'apns').level, 'critical')
  assert.equal(
    draw({ ...health, android: false }, 181).find((a) => a.key === 'fcm').level,
    'critical',
  )
  assert.equal(draw(health, 181).find((a) => a.key === 'pushQueue').level, 'critical')
})
test('Pausing and immediately resuming during setup fences in-flight and delayed work', async (t) => {
  const wait = Promise.withResolvers()
  let posted = 0
  const { p, uid, enable, link, add, hop, tick } = rig(t, async (msg) => {
    await wait.promise
    if (!msg.valid()) return 'off'
    posted++
    return 'sent'
  })
  enable(link())
  add({ important: true, phone: true })
  add({ note: 'After the pause', when: 'in 15 minutes' })
  hop(2 * MIN)
  const ongoing = tick()
  const lease = p.claimJob(true, 'dm')
  assert.ok(lease)
  p.preferences(uid, { enabled: false })
  p.preferences(uid, { enabled: true })
  assert.equal(p.isCurrent(lease), false)
  wait.resolve()
  await ongoing
  assert.equal(posted, 0)
  hop(5 * MIN)
  assert.equal(p.claimJob(true, 'call'), null)
  hop(8 * MIN)
  await tick()
  assert.equal(posted, 1)
  assert.ok(p.claimJob(true, 'dm'))
})
test('Resuming after a disconnected interval does not send missed Discord or push reminders', async (t) => {
  const { p, uid, enable, link, add, hop, tick, sent } = rig(t)
  enable(link())
  add()
  p.preferences(uid, { enabled: false })
  hop(3 * MIN)
  p.preferences(uid, { enabled: true })
  await tick()
  assert.equal(sent.length, 0)
  assert.equal(p.claimJob(), null)
})

test('Waiting setup checks follow consent and the connection, then guard both personal limits', async (t) => {
  const first = Promise.withResolvers()
  const { p, link, enable, devices, sent, hop } = rig(t, async () => {
    await first.promise
    return 'sent'
  })
  const sample = p.mobilePush.sample
  const [a, b, c, d, e] = Array.from({ length: 5 }, () => enable(link()))
  const used = (kind) => p.one('select count(*) n from hits where kind=?', kind).n
  let connected = true
  const batch = [sample(a), sample(b), sample(c), sample(d, () => connected), sample(e)]
  assert.equal(await sample(a), 'busy')
  assert.equal(used('push-test'), 2)
  devices.update(c, { enabled: false, revision: c.revision }, {})
  connected = false
  first.resolve()
  assert.deepEqual(await Promise.all(batch), ['sent', 'sent', 'off', 'off', 'sent'])
  assert.equal(used('push-test'), 3)
  assert.equal(used('daily-push-test'), 3)
  assert.equal(await sample(e), 'sent')
  assert.equal(await sample(a), 'limit')
  assert.equal(sent.length, 4)
  hop(61 * MIN)
  const race = [sample(a), sample(b), sample(d), sample(e)]
  assert.deepEqual(await Promise.all(race), Array(4).fill('sent'))
  hop(61 * MIN)
  assert.equal(await sample(a), 'limit')
  assert.equal(used('push-test'), 8)
  assert.equal(used('daily-push-test'), 8)
  hop(DAY)
  assert.equal(await sample(e), 'sent')
})
test('Concurrent setups on five phones cannot spend a fifth hourly allowance', async (t) => {
  const { p, link, enable, sent } = rig(t)
  const phones = Array.from({ length: 5 }, () => enable(link()))
  const results = await Promise.all(phones.map((d) => p.mobilePush.sample(d)))
  assert.deepEqual(results, ['sent', 'sent', 'sent', 'sent', 'limit'])
  assert.equal(sent.length, 4)
  assert.equal(p.delivery.summary().sent, 4)
})
test('A bounded setup backlog rejects overload and closes without using unserved allowances', async (t) => {
  const wait = Promise.withResolvers()
  const { p, link, enable, sent } = rig(t, async () => {
    await wait.promise
    return 'sent'
  })
  const phones = Array.from({ length: 65 }, (_, n) =>
    enable(link('ios', p.enter(String(210000000000000003n + BigInt(n)), true, true))),
  )
  const post = (d) => p.mobilePush.sample(d)
  const attempts = phones.slice(0, 64).map(post)
  assert.equal(await post(phones[64]), 'busy')
  assert.equal(sent.length, 2)
  p.mobilePush.stop()
  assert.deepEqual(await Promise.all(attempts.slice(2)), Array(62).fill('off'))
  wait.resolve()
  assert.deepEqual(await Promise.all(attempts.slice(0, 2)), ['sent', 'sent'])
  assert.equal(p.mobilePush.busy, false)
  assert.equal(p.one("SELECT count(*) n FROM hits WHERE kind='push-test'").n, 2)
})
test('A slow provider cannot make a timed-out test send later', async (t) => {
  const { setupGate } = require('../../src/companion/setup')
  const { p, link } = rig(t)
  const lane = setupGate(p, 20)
  const gate = Promise.withResolvers()
  const [a, b, c] = [link(), link(), link()]
  const active = [a, b].map((d) =>
    lane.run(
      d,
      () => true,
      () => gate.promise,
    ),
  )
  assert.equal(
    await lane.run(
      c,
      () => true,
      () => assert.fail('expired'),
    ),
    'busy',
  )
  assert.equal(p.one("SELECT count(*) n FROM hits WHERE kind='push-test'").n, 2)
  gate.resolve('sent')
  await Promise.all(active)
  assert.equal(
    await lane.run(
      c,
      () => true,
      () => 'sent',
    ),
    'sent',
  )
  assert.equal(lane.busy, false)
})
