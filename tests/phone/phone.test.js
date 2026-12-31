'use strict'

const { destination } = require('../../src/phone/policy')
const { phoneStore } = require('../../src/phone/store')
const { bodyFor } = require('../../src/phone/templates')
const { provider } = require('../../src/phone/twilio')
const { defaults } = require('../../src/reminders/limits')
const { planner } = require('../../src/reminders/planner')
const { scheduler } = require('../../src/reminders/worker')
const { DAY, HOUR, MIN } = require('../../src/shared/constants')
const { id } = require('../../src/shared/crypto')

const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  crypto = require('node:crypto')
const num = '+14165550127',
  num2 = '+16045550138',
  z = 'America/Toronto'
function rig(t, carrier) {
  const a = id(32),
    b = id(32),
    ip = id(32),
    out = []
  let now = Date.parse('2026-12-30T16:00Z'),
    cnt = 0
  const mock = {
    voiceCount: 2,
    async submit(kind, to, code, channel, sample) {
      out.push({ kind, to, code, channel, sample })
      return {
        state: 'accepted',
        sid: (channel === 'voice' ? 'CA' : 'SM') + String(++cnt).padStart(32, '0'),
      }
    },
    async query(kind, sid) {
      return { sid, state: 'sent', price: kind === 'call' ? 14000 : 8300 }
    },
  }
  const p = phoneStore(':memory:', crypto.randomBytes(32), carrier || mock, () => now)
  t.after(() => p.db.close())
  const ask = (ref = a, number = num, limits = defaults) =>
    p.request({ ref, ip, number, limits, confirm: true })
  const verify = async () => {
    await ask()
    return p.verify({ ref: a, code: out.at(-1).code, zone: z })
  }
  const enable = async () => {
    await verify()
    return p.consent(a, { sms: false, calls: true, zone: z, confirm: true })
  }
  const send = (kind = 'sms', ref = a, limits = defaults, job = id()) =>
    p.send({ kind, ref, at: now, limits, job })
  return { p, ask, verify, enable, send, out, a, b, ip, hop: (ms) => (now += ms) }
}
test('US and Canadian geographic destinations, no short codes, premium numbers, territories or third countries', () => {
  assert.equal(destination('416-555-0127'), num)
  assert.equal(destination('(604) 555-0138'), num2)
  for (const n of ['+12065550111', '+14155550111', '+18675550120', '+19075550110', '+18085550110'])
    assert.equal(destination(n), n)
  for (const s of [
    '911',
    '+19005550127',
    '+18005550111',
    '+14169760122',
    '+17875550111',
    '+12425550110',
    '+442079460000',
    '+14165550127,11',
    '+14165550127ext22',
  ])
    assert.throws(() => destination(s), undefined, s)
  for (const signup of [false, true])
    assert.ok(bodyFor('sms', null, 'sms', false, signup).length <= 150)
  assert.throws(() => bodyFor('verify', '123456', 'sms'))
})
test('verification, separate consents and revocation are enforced before delivery', async (t) => {
  const { p, a, b, out, send, verify, hop } = rig(t)
  assert.deepEqual(await send('call'), { state: 'unverified' })
  const contact = await verify()
  assert.equal(contact.verified, true)
  assert.ok(!contact.sms && !contact.calls)
  assert.equal((await send('sms')).state, 'off')
  assert.throws(() => p.verify({ ref: a, zone: z, code: out[0].code }))
  assert.throws(() => p.consent(a, { calls: true, zone: z }))
  assert.throws(() => p.consent(a, { sms: true, confirm: true, zone: z }), { status: 409 })
  assert.equal((await send('call')).state, 'off')
  assert.equal((await send('sms')).state, 'off')
  assert.equal((await send('sms', b)).state, 'unverified')
  hop(3 * MIN)
  p.consent(a, { sms: false, calls: true, zone: z, confirm: true })
  assert.equal((await send('sms')).state, 'off')
  assert.equal((await send('call')).state, 'accepted')
  assert.equal((await send('call')).state, 'limit')
  assert.equal(out.length, 2)
  assert.equal(p.summary().billed, 0)
  assert.equal(p.summary().committed, 120000)
  hop(2 * MIN)
  await p.reconcile()
  assert.equal(p.summary().billed, 22300)
  assert.equal(p.summary().committed, 120000)
  assert.ok(!JSON.stringify(p.summary()).includes(num))
  assert.ok(!JSON.stringify(p.summary()).includes(a))
  assert.ok(!JSON.stringify(p.all('select * from people')).includes(num))
  p.remove(a)
  assert.equal((await send()).state, 'unverified')
  hop(3 * DAY)
  await p.reconcile()
  assert.equal(p.one('select count(*) n from spend where ph is not null').n, 0)
})
test('OTP cannot be replayed, shared or guessed indefinitely', async (t) => {
  const { p, ask, a, b, out, hop } = rig(t)
  await ask()
  const code = out[0].code
  assert.throws(() => p.verify({ ref: b, code, zone: z }))
  for (let i = 0; i < 5; i++)
    assert.throws(() =>
      p.verify({ ref: a, code: code === '111111' ? '222222' : '111111', zone: z }),
    )
  assert.throws(() => p.verify({ ref: a, code, zone: z }))
  await assert.rejects(ask(b, num))
  await assert.rejects(ask(a, num2))
  hop(3 * MIN)
  await ask()
  hop(6 * MIN)
  assert.throws(() => p.verify({ ref: a, code: out[1].code, zone: z }))
  await assert.rejects(ask(a))
  await assert.rejects(ask(b, num))
  assert.equal(out.length, 2)
})
test('unconfirmed requests stay reserved and can never be billed twice for the same job', async (t) => {
  const { p, a, hop, ask } = rig(t, {
    async submit() {
      throw Error('network')
    },
  })
  await ask()
  assert.equal(p.summary().committed, 60000)
  assert.equal(p.summary().byKind[0].unknown, 1)
  hop(DAY * 2)
  await assert.rejects(ask(a, num, { ...defaults, capCents: 10 }))
  await assert.rejects(ask(a, num, { ...defaults, capCents: 2501 }))
  await assert.rejects(ask(a, num, { ...defaults, dayCents: 5 }))
  assert.equal(p.summary().n, 1)
})
test('simultaneous verification requests cannot exceed the lifetime or rolling budget', async (t) => {
  const { p, ask, a, b, out } = rig(t)
  const l = { ...defaults, capCents: 6 }
  const results = await Promise.allSettled([ask(a, num, l), ask(b, num2, l)])
  assert.equal(results.filter((x) => x.status === 'fulfilled').length, 1)
  assert.equal(out.length, 1)
  assert.equal(p.summary().committed, 60000)
})
test('night calls are opt-in only, settings expire, repeated jobs are suppressed', async (t) => {
  const { p, a, enable, out, send, hop } = rig(t)
  await enable()
  hop(12 * HOUR)
  assert.equal((await send('call')).state, 'quiet')
  assert.equal((await send('sms')).state, 'off')
  p.consent(a, { sms: false, calls: true, urgent: true, zone: z, confirm: true })
  const job = id()
  assert.equal((await send('call', a, defaults, job)).state, 'accepted')
  hop(25 * HOUR)
  assert.equal((await send('call', a, defaults, job)).state, 'off')
  hop(91 * DAY)
  assert.equal((await send()).state, 'unverified')
  assert.equal(out.length, 2)
})
test('opt-outs suppress future attempts and price anomalies stop new spending', async (t) => {
  let code
  const { p, a, ask, b } = rig(t, {
    async submit(k, num, c) {
      code = c
      return { state: 'blocked' }
    },
  })
  await assert.rejects(ask())
  assert.equal(p.profile(a).verified, false)
  assert.throws(() => p.verify({ ref: a, code, zone: z }))
  await assert.rejects(ask(b, num))
  const r = rig(t, {
    async submit() {
      return { state: 'sent', price: 999999 }
    },
  })
  await r.ask()
  assert.equal(r.p.summary().stopped, true)
  await assert.rejects(r.ask(r.b, num2))
})
test('provider request body is fixed, no Discord identifiers, no recording, bounded duration, no redirects', async (t) => {
  const base = {
    smsEnabled: true,
    from: '+12125550101',
    account: 'AC' + 'a'.repeat(32),
    smsKey: 'SK' + 'b'.repeat(32),
    smsSecret: 'mock-secret-123456',
    voiceKey: 'SK' + 'c'.repeat(32),
    voiceSecret: 'mock-secret-123457',
    service: 'MG' + 'd'.repeat(32),
  }
  const posts = []
  const client = provider(base, async (url, options) => {
    const p = Object.fromEntries(options.body)
    posts.push(p)
    assert.equal(options.redirect, 'error')
    assert.ok(url.startsWith('https://api.twilio.com/2010-04-01/Accounts/'))
    return {
      ok: true,
      json: async () => ({
        sid: (p.Twiml ? 'CA' : 'SM') + 'e'.repeat(32),
        account_sid: base.account,
        messaging_service_sid: p.MessagingServiceSid,
        from: base.from,
        to: num,
        direction: 'outbound-api',
        status: 'queued',
      }),
    }
  })
  for (const kind of ['verify', 'sms', 'call'])
    assert.equal((await client.submit(kind, num, '123456')).state, 'accepted')
  assert.equal(posts[1].From, posts[2].From)
  assert.equal(posts[2].TimeLimit, '30')
  assert.equal(posts[2].Record, 'false')
  assert.ok(!posts[2].Twiml.includes('123456'))
  assert.ok(posts[2].Twiml.includes('<Hangup/>'))
  assert.ok(!posts[1].Body.includes('123456'))
  await assert.rejects(client.submit('sms', '+14155550133'))
  assert.equal(posts.length, 3)
  assert.equal((await client.submit('verify', num, '012345', 'voice')).state, 'accepted')
  assert.equal(
    posts[3].Twiml.match(
      /zero, one, two\.<\/Say><Pause length="1"\/><Say[^>]+>three, four, five\./g,
    ).length,
    2,
  )
  assert.equal(posts[3].Body, undefined)
  assert.equal(posts[3].Record, 'false')
  assert.equal(posts[3].TimeLimit, '30')
  await assert.rejects(client.submit('verify', num, '1</Say>', 'voice'))
  const paused = provider({ ...base, smsEnabled: false }, () => {
    throw Error('network not expected')
  })
  await assert.rejects(paused.submit('sms', num), { status: 409 })
  await assert.rejects(paused.submit('verify', num, '123456', 'sms'), { status: 409 })
})

test('remote accounting facts contain no phone, code, account reference or reminder. Updates preserve the original identity', async (t) => {
  const { p, a, ask, hop } = rig(t)
  await ask()
  const events = [],
    capture = { emit: async (item) => events.push(item) }
  assert.equal(p.summary().pendingExport, 1)
  await assert.rejects(
    p.flush({
      emit: async () => {
        throw Error('unavailable')
      },
    }),
  )
  assert.equal(p.summary().pendingExport, 1)
  await p.flush(capture)
  await p.flush(capture)
  assert.equal(events.length, 1)
  assert.equal(events[0].price, null)
  for (const s of [a, num]) assert.ok(!JSON.stringify(events[0]).includes(s))
  assert.ok(!Object.hasOwn(events[0], 'code'))
  assert.equal(p.summary().pendingExport, 0)
  hop(2 * MIN)
  await p.reconcile()
  await p.flush(capture)
  assert.equal(events.length, 2)
  assert.equal(events[0].sid, events[1].sid)
  assert.equal(events[1].price, 8300)
})

test('US voice verification and a single requested test do not enroll anyone or allow a second call', async (t) => {
  const { p, a, b, ask, ip, out, send, hop } = rig(t)
  const sample = (ref = a, confirm = true) =>
    p.sample({ ref, confirm, kind: 'call', limits: defaults })
  assert.equal((await sample()).state, 'unverified')
  assert.throws(() => sample(a, false))
  await assert.rejects(
    p.request({
      ref: a,
      ip,
      number: '+12065550127',
      confirm: true,
      channel: 'sms',
      limits: defaults,
    }),
  )
  await ask(a, '206-555-0127')
  assert.equal(out[0].channel, 'voice')
  p.verify({ ref: a, zone: z, code: out[0].code })
  assert.equal((await sample(b)).state, 'unverified')
  hop(12 * HOUR)
  assert.equal((await send('call')).state, 'off')
  assert.equal((await sample()).state, 'accepted')
  assert.equal(out.length, 2)
  assert.equal(out[1].to, '+12065550127')
  assert.equal(out[1].sample, true)
  assert.equal(out[1].channel, 'voice')
  const result = p.profile(a)
  assert.equal(result.smsAvailable, false)
  assert.equal(result.calls, false)
  assert.equal(result.recent[0].sample, true)
  assert.ok(!JSON.stringify(result).includes(out[1].to))
  await assert.rejects(sample(), { status: 429 })
  assert.equal((await send('call')).state, 'off')
  assert.equal(p.summary().committed, 120000)
})
test('northern Canada and Alaska reserve the higher rate before any call', async (t) => {
  const r = rig(t)
  for (const [person, destination, cap, reserve] of [
    [r.a, '+18675550123', 29, 300000],
    [r.b, '+19075550110', 44, 150000],
  ]) {
    await assert.rejects(r.ask(person, destination, { ...defaults, capCents: cap }), {
      status: 429,
    })
    const prior = r.p.summary().committed
    await r.ask(person, destination)
    assert.equal(r.p.summary().committed - prior, reserve)
    r.hop(1000)
  }
})
test('receipt reconciliation treats voice codes as calls and never exposes identifiers', async (t) => {
  const sid = 'CA' + 'a'.repeat(32)
  const { p, a, hop, ask } = rig(t, {
    submit: async () => ({ sid, state: 'accepted', providerStatus: 'queued' }),
    query: async (kind, resource, channel) => {
      assert.equal(kind, 'verify')
      assert.equal(resource, sid)
      assert.equal(channel, 'voice')
      return { state: 'sent', sid, price: 14000, providerStatus: 'completed' }
    },
  })
  await ask(a, '+12065550111')
  assert.equal(p.profile(a).recent[0].status, 'queued')
  hop(20000)
  await p.reconcile()
  assert.equal(p.profile(a).recent[0].status, 'completed')
  assert.equal(p.summary().billed, 14000)
  assert.ok(!JSON.stringify(p.profile(a)).includes(sid))
})

test('scheduler delivers only an unacknowledged important call after the chosen delay, with no user text', async (t) => {
  let now = Date.parse('2026-12-30T16:00:00Z')
  const app = planner(':memory:', crypto.randomBytes(32), () => now)
  const calls = [],
    dms = []
  const store = phoneStore(
    ':memory:',
    crypto.randomBytes(32),
    {
      submit: async (kind, to, code, channel, sample) => {
        calls.push({ kind, to, code, channel, sample })
        return { state: 'accepted', sid: 'CA' + String(calls.length).padStart(32, '0') }
      },
    },
    () => now,
  )
  t.after(() => {
    store.db.close()
    app.db.close()
  })
  const uid = app.enter('210000000000000000', true),
    ref = app.phoneRef(uid)
  app.preferences(uid, { zone: z, callDelay: 5 })
  const phone = {
    send: async (delivery) => {
      assert.deepEqual(Object.keys(delivery).sort(), ['at', 'job', 'kind', 'limits', 'ref'])
      assert.equal(delivery.ref, ref)
      return (await store.send(delivery)).state
    },
  }
  const worker = scheduler(
    app,
    {
      status: () => ({ connected: true }),
      dm: async (q) => {
        dms.push(q.kind)
        return 'sent'
      },
    },
    phone,
  )
  await store.request({
    ref,
    ip: id(32),
    number: num,
    confirm: true,
    limits: defaults,
    channel: 'voice',
  })
  store.verify({ ref, code: calls[0].code, zone: z })
  store.consent(ref, { sms: false, calls: true, confirm: true, zone: z })
  const make = (opts) => app.create(uid, { when: 'in 1m', note: 'Private personal note', ...opts })
  make({ important: false })
  const ack = make({ important: true })
  make({ important: true, phone: false })
  make({ important: true })
  now += MIN
  await worker.tick()
  assert.equal(dms.length, 4)
  assert.equal(calls.length, 1)
  app.change(uid, { id: ack.id, version: ack.version, action: 'done' })
  now += 5 * MIN
  await worker.tick()
  await worker.tick()
  assert.deepEqual(
    calls.map((c) => c.kind),
    ['verify', 'call'],
  )
  assert.deepEqual(calls[1], { kind: 'call', to: num, code: null, channel: 'voice', sample: false })
  assert.equal(store.profile(ref).recent[0].sample, false)
  assert.equal(app.one("select count(*) n from queue where kind='sms'").n, 0)
  assert.equal(app.one("select count(*) n from queue where kind='call' and state='accepted'").n, 1)
})

test('verification retries open at fifteen seconds without weakening the daily cap', async (t) => {
  const { p, a, ask, hop, out } = rig(t)
  const result = await ask()
  assert.equal(result.retryMs, 15000)
  hop(14999)
  assert.equal(p.profile(a).retryMs, 1)
  await assert.rejects(ask(), { status: 429 })
  assert.equal(out.length, 1)
  hop(1)
  assert.equal(p.profile(a).retryMs, 0)
  await ask()
  assert.equal(out.length, 2)
  if (out[0].code !== out[1].code)
    assert.throws(() => p.verify({ ref: a, zone: z, code: out[0].code }))
  assert.equal(p.verify({ ref: a, zone: z, code: out[1].code }).verified, true)
  hop(15000)
  await assert.rejects(ask(), /Verification call limit/)
  assert.equal(out.length, 2)
})

test('verification uses the saved limit on one network, across accounts and numbers, for exactly 24 hours', async (t) => {
  const { p, ask, a, b, hop, out } = rig(t)
  const limits = { ...defaults, verify: 5 }
  await ask()
  hop(2 * MIN)
  await ask()
  hop(2 * MIN)
  // The two calls made under the old policy must still count.
  await assert.rejects(ask(), { status: 429 })
  for (let i = 2; i < 5; i++) {
    await ask(a, num, limits)
    hop(2 * MIN)
  }
  assert.equal(out.length, 5)
  assert.deepEqual(p.summary().usage.verify, { used: 5, peak: 5 })
  const fresh = (ref, number) => p.request({ ref, number, limits, ip: id(32), confirm: true })
  await assert.rejects(ask(a, num, limits), /Verification call limit/)
  await assert.rejects(fresh(a, num2), /Verification call limit/)
  await assert.rejects(fresh(b, num), /Verification call limit/)
  await assert.rejects(ask(b, num2, limits), /Verification call limit/)
  assert.equal(p.summary().committed, 5 * 60000)
  assert.equal(p.verify({ ref: a, zone: z, code: out[4].code }).verified, true)
  hop(DAY - 10 * MIN - 1)
  await assert.rejects(ask(a, num, limits), { status: 429 })
  hop(1)
  await ask(a, num, limits)
  assert.equal(out.length, 6)
  assert.equal(p.summary().usage.verify.used, 5)
})

test('the last verification slot cannot be double spent and shared limits still apply', async (t) => {
  const { p, a, b, ask, hop, out } = rig(t)
  const limits = { ...defaults, verify: 5, allVerify: 5 }
  for (let i = 0; i < 4; i++) {
    await ask(a, num, limits)
    hop(2 * MIN)
  }
  const race = await Promise.allSettled([ask(a, num, limits), ask(a, num, limits)])
  assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1)
  hop(2 * MIN)
  await assert.rejects(p.request({ ref: b, number: num2, ip: id(32), confirm: true, limits }), {
    status: 429,
  })
  assert.equal(out.length, 5)
  assert.equal(p.summary().usage.allVerify.used, 5)
})
