'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { once } = require('node:events')
const { mkdtempSync, rmdirSync } = require('node:fs')
const { services } = require('../../phone-service')
const { rpc, phoneClient } = require('../../src/shared/rpc')
const { APP, MIN } = require('../../src/shared/constants')
const { id } = require('../../src/shared/crypto')
const { planner } = require('../../src/reminders/planner')
const { phoneStore } = require('../../src/phone/store')
const { NOTE_CONSENT, TEXT_CONSENT } = require('../../src/phone/policy')
const { intake } = require('../../src/discord/intake')
const { messenger } = require('../../src/discord/messages')
const { interact } = require('../../src/discord/interactions')
const { createPhoneControls } = require('../../src/discord/phone')

const me = '210000000000000000',
  other = '230000000000000000'
const canada = '+14165550122',
  us = '+12065550183'
const zone = 'America/Toronto'
const controls = (r) => r.data.components.flatMap((x) => x.components || [])
const has = (r, name) => controls(r).some((b) => b.label === name)
function button(r, name) {
  const x = controls(r).find((x) => x.label === name)
  assert.ok(x?.custom_id, 'Missing ' + name + ' on ' + r.data.content)
  return x.custom_id
}
function valid(result) {
  const { type, data } = result
  assert.ok([4, 9].includes(type))
  if (type === 4) {
    assert.equal(data.flags, 64)
    assert.deepEqual(data.allowed_mentions.parse, [])
    assert.ok(data.content.length <= 2000)
  } else {
    assert.ok(data.title.length <= 45 && data.custom_id.length <= 100)
  }
  assert.ok(data.components.length <= 5)
  for (const row of data.components) {
    if (row.type === 1) {
      assert.ok(row.components.length >= 1 && row.components.length <= 5)
      for (const b of row.components) {
        assert.ok(b.label.length <= 80)
        if (b.custom_id) assert.ok(b.custom_id.length <= 100)
      }
    } else if (row.type === 18) {
      assert.ok(row.label.length <= 45 && (row.description || '').length <= 100)
      if (row.component.type === 23) assert.equal(row.component.default, false)
    } else assert.equal(row.type, 10)
  }
  assert.ok(!JSON.stringify(data).includes(canada) && !JSON.stringify(data).includes(us))
  return result
}

// Exercise the real gateway projection, signed controls, broker socket,
// SQLite state, budgets and consent. Only the carrier is simulated.
async function fixture(t, { context = 1, actor = me, saved = true, blocked = false } = {}) {
  let epoch = Date.parse('2027-01-04T16:00Z')
  const now = () => epoch,
    advance = (ms) => (epoch += ms)
  const sk = randomBytes(32),
    p = planner(':memory:', sk, now)
  const sent = []
  const carrier = {
    smsEnabled: true,
    notesEnabled: true,
    usSms: true,
    voiceCount: 2,
    async submit(kind, number, code, channel, trial, signup) {
      sent.push({ kind, number, code, channel, trial, signup })
      if (blocked && kind === 'sms' && sent.filter((j) => j.kind === 'sms').length > 1)
        return { state: 'blocked' }
      return {
        state: 'accepted',
        sid: (channel === 'voice' ? 'CA' : 'SM') + String(sent.length).padStart(32, '0'),
      }
    },
    async query(kind, sid) {
      return { state: 'sent', sid, price: 5000 }
    },
  }
  const store = phoneStore(':memory:', randomBytes(32), carrier, now)
  const dir = mkdtempSync('/tmp/bellmark-qa-'),
    path = dir + '/phone'
  const server = rpc(services(store))
  server.listen(path)
  await once(server, 'listening')
  t.after(async () => {
    await new Promise((ok) => server.close(ok))
    rmdirSync(dir)
    p.db.close()
    store.db.close()
  })
  const client = phoneClient(path)
  p.phoneControls = createPhoneControls(p, client, sk)
  const uid = p.enter(actor, true),
    ref = p.phoneRef(uid)
  if (saved) p.preferences(uid, { zone })
  const limits = { ...p.policy().limits, sms: 30, allSms: 250, call: 3, allCall: 150 }
  p.setLimits({ rev: p.policy().rev, limits }, 'monitor')
  let seq = 1234456789012345678n
  function make(type, data, who = actor) {
    return intake({
      id: String(++seq),
      application_id: APP,
      context,
      type,
      token: 'unused',
      authorizing_integration_owners: { 1: who },
      ...(context === 0
        ? { guild_id: other, member: { user: { id: who } } }
        : { user: { id: who } }),
      ...(type !== 2 && {
        message: { flags: 64, author: { id: APP }, interaction_metadata: { user: { id: who } } },
      }),
      data,
    })
  }
  async function execute(event) {
    const result = interact(p, event)
    if (result.finish) {
      assert.equal(result.type, 5)
      assert.equal(result.data.flags, 64)
      return valid(await result.finish())
    }
    return valid(result)
  }
  const panel = (name = 'phone') => execute(make(2, { name, type: 1 }))
  const press = (r, name, as) => execute(make(3, { custom_id: button(r, name) }, as))
  const form = (r, fields, as) =>
    make(
      5,
      {
        custom_id: r.data.custom_id,
        components: Object.entries(fields).map(([custom_id, value]) => ({
          type: 18,
          component: { custom_id, value },
        })),
      },
      as,
    )
  const submit = (r, fields, as) => execute(form(r, fields, as))
  const request = async (mobile = canada) =>
    submit(await press(await panel(), 'Add number'), { mobile, owned: true })
  async function verify(mobile) {
    const r = await request(mobile)
    const modal = await press(r, 'Enter code')
    return submit(modal, { digits: sent.at(-1).code })
  }
  const profile = () => store.profile(ref)
  const signup = () =>
    client.texts({
      ref,
      enabled: true,
      confirm: true,
      policy: TEXT_CONSENT,
      details: NOTE_CONSENT,
      limits,
      zone,
    })
  const send = (kind, at = now()) => store.send({ ref, kind, at, job: id(), limits })
  return {
    uid,
    ref,
    p,
    client,
    profile,
    store,
    sk,
    limits,
    now,
    advance,
    make,
    execute,
    panel,
    press,
    form,
    submit,
    request,
    verify,
    signup,
    sent,
    send,
  }
}
for (const [context, mobile] of [
  [0, canada],
  [1, us],
  [2, canada],
]) {
  test(
    'Phone setup stays private from verification through independent call consent in context ' +
      context,
    async (t) => {
      const x = await fixture(t, { context, saved: false })
      const setup = await x.panel('setup')
      let panel = await x.press(setup, 'Phone alerts')
      panel = await x.submit(await x.press(panel, 'Set time zone'), { city: 'Toronto' })
      assert.equal(x.p.member(x.uid).zone, zone)
      const modal = await x.press(panel, 'Add number')
      const no = await x.submit(modal, { mobile, owned: false })
      assert.equal(x.sent.length, 0)
      assert.match(no.data.content, /Confirm one/)
      const event = x.form(await x.press(no, 'Add number'), {
        mobile,
        owned: true,
        answer: 'ignore',
        note: 'ignore',
        when: 'ignore',
      })
      assert.deepEqual(
        event.data.components.map((c) => c.custom_id),
        ['mobile', 'owned'],
      )
      const wait = interact(x.p, event)
      assert.deepEqual(event.data.components, [])
      assert.equal(x.sent.length, 0)
      const pending = valid(await wait.finish())
      assert.equal(x.sent.length, 1)
      assert.equal(x.sent[0].number, mobile)
      assert.equal(x.sent[0].kind, 'verify')
      assert.equal(x.profile().verified, false)
      assert.equal(interact(x.p, event), null)
      const digits = x.sent[0].code
      const verified = await x.submit(await x.press(pending, 'Enter code'), { digits })
      assert.equal(verified.data.content.includes(digits), false)
      assert.ok(x.profile().verified && !x.profile().sms && !x.profile().calls)
      assert.equal(
        controls(verified).find((b) => b.label === 'Sign up for SMS').url,
        'https://remind.kaveenk.com/app#phone',
      )
      assert.equal((await x.send('call')).state, 'off')
      const declined = await x.submit(await x.press(verified, 'Turn on calls'), { calls: false })
      assert.equal(x.profile().calls, false)
      const active = await x.submit(await x.press(declined, 'Turn on calls'), { calls: true })
      assert.ok(
        x.profile().calls && !x.profile().urgent && !x.profile().extendedWait && !x.profile().sms,
      )
      assert.equal(x.sent.length, 1)
      x.advance(MIN)
      assert.equal((await x.send('call')).state, 'accepted')
      assert.equal((await x.send('sms')).state, 'off')
      await x.press(active, 'Turn off calls')
      assert.equal(x.profile().calls, false)
      assert.deepEqual(
        x.sent.map((s) => s.kind),
        ['verify', 'call'],
      )
      assert.deepEqual(x.p.list(x.uid), [])
      for (const table of ['drafts', 'handled', 'members', 'queue', 'counts', 'hits']) {
        const rows = JSON.stringify(x.p.all('SELECT * FROM ' + table))
        assert.ok(!rows.includes(mobile))
      }
      assert.equal(x.p.one('SELECT COUNT(*) n FROM drafts').n, 0)
      assert.ok(!JSON.stringify(x.store.all('SELECT * FROM people')).includes(mobile))
    },
  )
}

test('Pause keeps the text agreement and format, blocks queued jobs, and resume never replays a missed alert', async (t) => {
  const x = await fixture(t)
  await x.verify()
  await x.signup()
  const before = x.profile(),
    at = x.now()
  assert.ok(before.sms && before.detailed && before.notesRequested)
  const signed = x.store.one('SELECT job FROM text_signups')
  const original = await x.panel()
  const paused = await x.press(original, 'Pause SMS')
  assert.ok(x.profile().smsPaused && !x.profile().sms && x.profile().notesRequested)
  assert.equal(x.store.textPermission({ ref: x.ref, at }), null)
  assert.equal((await x.send('sms')).state, 'off')
  assert.ok(has(paused, 'Resume SMS') && !has(paused, 'Sign up for SMS'))
  x.advance(MIN)
  const resumed = await x.press(paused, 'Resume SMS')
  assert.ok(x.profile().sms && !x.profile().smsPaused && x.profile().notesRequested)
  assert.deepEqual(x.store.one('SELECT job FROM text_signups'), signed)
  assert.deepEqual(
    x.sent.map((s) => s.kind),
    ['verify', 'sms'],
  )
  assert.equal((await x.send('sms', at)).state, 'off')
  assert.equal(x.store.textPermission({ ref: x.ref, at }), null)
  assert.equal(x.store.textPermission({ ref: x.ref, at: x.now() }).notesOnly, true)
  assert.equal((await x.send('sms')).state, 'accepted')
  assert.equal(x.profile().calls, false)
  const off = await x.press(resumed, 'Pause SMS')
  const old = await x.panel()
  const more = await x.press(off, 'More')
  const confirm = await x.press(more, 'Unsubscribe SMS')
  assert.equal(x.profile().smsPaused, true)
  const result = await x.press(confirm, 'Unsubscribe')
  assert.ok(!x.profile().sms && !x.profile().smsPaused && !x.profile().notesRequested)
  assert.ok(has(result, 'Sign up for SMS') && !has(result, 'Resume SMS'))
  const stale = await x.press(old, 'Resume SMS')
  assert.match(stale.data.content, /changed/)
  await assert.rejects(
    x.client.delivery({ ref: x.ref, paused: false, revision: x.profile().revision }),
    { status: 409 },
  )
  assert.equal(x.sent.length, 3)
})
test('An expired card, replay, different user and changed web preference cannot enable calls', async (t) => {
  const x = await fixture(t)
  const verified = await x.verify(us)
  const optIn = await x.press(verified, 'Turn on calls')
  const reused = await x.submit(optIn, { calls: true }, other)
  assert.match(reused.data.content, /expired/)
  const wrongKind = await x.execute(x.make(3, { custom_id: optIn.data.custom_id }))
  assert.match(wrongKind.data.content, /expired/)
  x.advance(10 * MIN)
  assert.match((await x.submit(optIn, { calls: true })).data.content, /expired/)
  const current = await x.press(await x.panel(), 'Turn on calls')
  await x.client.consent({ ref: x.ref, calls: false, zone })
  const old = await x.submit(current, { calls: true })
  assert.match(old.data.content, /changed/)
  assert.equal(x.profile().calls, false)
  const active = await x.submit(await x.press(old, 'Turn on calls'), { calls: true })
  const off = await x.press(active, 'Turn off calls')
  assert.ok(has(off, 'Turn on calls'))
  assert.match((await x.press(active, 'Turn off calls')).data.content, /expired/)
  assert.equal(x.profile().calls, false)
  const next = await x.press(off, 'Turn on calls')
  x.p.preferences(x.uid, { zone: 'America/Vancouver' })
  assert.match((await x.submit(next, { calls: true })).data.content, /expired/)
  assert.equal(x.profile().calls, false)
  assert.equal(x.sent.length, 1)
})

test('Discord can request five voice codes when configured, with no sixth call or lost challenge', async (t) => {
  const x = await fixture(t)
  x.p.setLimits({ rev: x.p.policy().rev, limits: { ...x.limits, verify: 5 } }, 'monitor')
  let card = await x.request(us)
  for (let i = 2; i <= 6; i++) {
    x.advance(2 * MIN)
    card = await x.submit(await x.press(card, 'Try another call'), { mobile: us, owned: true })
    assert.equal(x.sent.length, Math.min(5, i))
  }
  assert.match(card.data.content, /Please wait before requesting another code/)
  await x.submit(await x.press(card, 'Enter code'), { digits: x.sent.at(-1).code })
  assert.ok(x.profile().verified)
})
test('One call per approved request, replacement challenge, attempts and per-number daily limits', async (t) => {
  const x = await fixture(t)
  const first = await x.request(us)
  const firstModal = await x.press(first, 'Enter code')
  const retry = await x.press(first, 'Try another call')
  assert.match((await x.submit(retry, { owned: true, mobile: us })).data.content, /15 seconds/)
  assert.equal(x.sent.length, 1)
  x.advance(16000)
  const second = await x.submit(await x.press(first, 'Try another call'), {
    mobile: us,
    owned: true,
  })
  assert.equal(x.sent.length, 2)
  const old = await x.submit(firstModal, { digits: x.sent[0].code })
  assert.match(old.data.content, /changed/)
  assert.equal(x.store.one('SELECT tries FROM codes').tries, 0)
  const r = await x.press(second, 'Enter code')
  const wrong = x.sent[1].code === '000000' ? '000001' : '000000'
  const bad = await x.submit(r, { digits: wrong })
  assert.match(bad.data.content, /incorrect/)
  assert.equal(x.store.one('SELECT tries FROM codes').tries, 1)
  assert.match((await x.submit(r, { digits: x.sent[1].code })).data.content, /expired/)
  x.advance(20 * 1000)
  const limited = await x.submit(await x.press(bad, 'Try another call'), {
    mobile: us,
    owned: true,
  })
  assert.match(limited.data.content, /Verification call limit/)
  assert.equal(x.sent.length, 2)
  await x.submit(await x.press(limited, 'Enter code'), { digits: x.sent[1].code })
  assert.ok(x.profile().verified)
  assert.equal(x.store.one('SELECT count(*) n FROM codes').n, 0)
})

test('Five wrong code submissions close the challenge without enabling either alert', async (t) => {
  const x = await fixture(t)
  let panel = await x.request()
  const wrong = x.sent[0].code === '000000' ? '000001' : '000000'
  for (let i = 0; i < 5; i++)
    panel = await x.submit(await x.press(panel, 'Enter code'), { digits: wrong })
  assert.ok(has(panel, 'Add number') && !has(panel, 'Enter code'))
  assert.ok(!x.profile().pending && !x.profile().verified)
  assert.equal(x.sent.length, 1)
})

test('Verification rejects new Discord accounts, unsupported numbers, disabled enrollment and blocked actions', async (t) => {
  const young = String((BigInt(Date.parse('2027-01-04T15:00Z')) - 1420070400000n) << 22n)
  const y = await fixture(t, { actor: young })
  assert.match((await y.request()).data.content, /seven days/)
  assert.equal(y.sent.length, 0)
  const x = await fixture(t)
  assert.match((await x.request('+442079460000')).data.content, /US or Canadian/)
  const modal = await x.press(await x.panel(), 'Add number')
  x.p.setLimits({ rev: x.p.policy().rev, limits: { ...x.limits, verify: 0 } }, 'remind')
  assert.match((await x.submit(modal, { mobile: canada, owned: true })).data.content, /paused/)
  assert.equal(x.sent.length, 0)
  const { handle, version } = x.p.access.guard(x.uid)
  x.p.access.moderate({ handle, version, action: 'suspend' }, 'monitor')
  assert.match((await x.panel()).data.content, /suspended/)
})

test('The REST acknowledgement precedes any spend and responses never echo the number or code', async (t) => {
  const x = await fixture(t)
  let fail = true
  const out = []
  const transport = messenger(
    x.p,
    {
      post: async (route, { body }) => {
        assert.equal(x.sent.length, 0)
        out.push(body)
        if (fail) throw Error('cannot acknowledge')
      },
      patch: async (route, { body }) => out.push(body),
    },
    x.sk,
  )
  const request = async () => {
    const form = await x.press(await x.panel(), 'Add number')
    const ev = x.form(form, { mobile: us, owned: true })
    await transport.dispatch(ev)
  }
  await request()
  assert.equal(x.sent.length, 0)
  fail = false
  await request()
  assert.equal(x.sent.length, 1)
  assert.equal(out[1].type, 7)
  assert.equal(out.length, 3)
  assert.equal(out[2].embeds[0].author.name, 'Enter your Bellmark code')
  assert.equal(JSON.stringify(out).includes(us), false)
  assert.equal(JSON.stringify(out).includes('"' + x.sent[0].code + '"'), false)
  const modal = await x.press(await x.panel(), 'Enter code')
  const ev = x.form(modal, { digits: x.sent[0].code })
  const ack = interact(x.p, ev)
  const { handle, version } = x.p.access.guard(x.uid)
  x.p.access.moderate({ handle, version, action: 'suspend' }, 'monitor')
  const failed = await ack.finish()
  assert.match(failed.data.content, /refresh/)
  assert.equal(x.profile().verified, false)
  x.p.access.moderate({ handle, version: version + 1, action: 'restore' }, 'monitor')
  assert.match((await x.submit(modal, { digits: x.sent[0].code })).data.content, /expired/)
})

test('SMS controls cannot create a new subscription, bypass carrier STOP or revive a removed number', async (t) => {
  const x = await fixture(t, { blocked: true })
  await x.verify()
  await assert.rejects(
    x.client.delivery({ ref: x.ref, paused: false, revision: x.profile().revision }),
    { status: 409 },
  )
  await x.signup()
  const panel = await x.panel()
  const resume = await x.press(panel, 'Pause SMS')
  const old = await x.panel()
  await x.press(resume, 'Resume SMS')
  assert.equal((await x.send('sms')).state, 'blocked')
  assert.ok(x.profile().smsStopped && !x.profile().sms && !x.profile().smsPaused)
  assert.match((await x.press(old, 'Resume SMS')).data.content, /changed/)
  const current = await x.panel()
  const submitted = await x.press(await x.press(current, 'More'), 'Remove phone')
  assert.ok(x.profile().verified)
  await x.press(submitted, 'Remove phone')
  assert.ok(!x.profile().verified)
  assert.equal(x.store.one('SELECT count(*) n FROM text_formats').n, 0)
  assert.equal(x.sent.length, 3)
})

test('Only the first of two overlapping controls wins. Pausing stays available during delivery limits', async (t) => {
  const x = await fixture(t)
  await x.verify()
  await x.signup()
  const first = await x.panel(),
    second = await x.panel()
  const [one, two] = await Promise.all([x.press(first, 'Pause SMS'), x.press(second, 'Pause SMS')])
  assert.equal([one, two].filter((v) => v.data.content.includes('changed')).length, 1)
  assert.ok(x.profile().smsPaused)
  const current = await x.press(await x.panel(), 'Resume SMS')
  x.p.setLimits({ rev: x.p.policy().rev, limits: { ...x.limits, phone: 0 } }, 'monitor')
  const stopped = await x.press(current, 'Pause SMS')
  assert.ok(x.profile().smsPaused)
  assert.ok(!has(stopped, 'Resume SMS'))
  assert.equal(x.sent.length, 2)
})

test('A call setting never modifies SMS quiet hours or turns on the SMS channel', async (t) => {
  const x = await fixture(t)
  await x.verify()
  await x.signup()
  x.p.preferences(x.uid, { zone: 'America/Vancouver' })
  const panel = await x.panel()
  const active = await x.submit(await x.press(panel, 'Turn on calls'), { calls: true })
  assert.equal(x.profile().zone, 'America/Vancouver')
  assert.equal(x.profile().smsZone, zone)
  await x.press(active, 'Pause SMS')
  assert.ok(x.profile().calls && x.profile().smsPaused)
  await x.press(await x.panel(), 'Turn off calls')
  assert.ok(!x.profile().calls && x.profile().smsPaused)
  assert.equal(x.sent.length, 2)
})

test('Phone fields are dropped outside the matching modal', async (t) => {
  const x = await fixture(t)
  const number = await x.press(await x.panel(), 'Add number')
  const fields = { mobile: canada, digits: '123456', note: 'normal', answer: 'normal' }
  for (const key of ['form:', 'mgrreply:', 'details:', 'ph:enable:', 'ph:unknown:']) {
    const data = x.form({ data: { custom_id: key + id() } }, fields)
    assert.doesNotMatch(JSON.stringify(data), /14165550122|123456"/)
  }
  const ok = x.form(number, fields)
  assert.deepEqual(
    ok.data.components.map((c) => c.custom_id),
    ['mobile'],
  )
  const cmd = x.make(2, { type: 1, name: 'phone', options: [{ name: 'mobile', value: us }] })
  assert.deepEqual(cmd.data.options, [])
})
