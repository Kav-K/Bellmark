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
  assert.equal(body.event, 'sample')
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
