'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { scenario, primary, secondary, settings, zone, MIN } = require('../support/delivery')
const { provider } = require('../../src/phone/twilio')
const { bodyFor } = require('../../src/phone/templates')
const { services } = require('../../phone-service')

test('web-only consent, confirmation and regular alerts use one pinned sender for US and Canada', async (t) => {
  const x = await scenario(t, { calls: false, persist: true })
  const svc = services(x.b)
  for (const [i, { ref }] of x.accounts.entries()) {
    assert.equal(x.b.profile(ref).sms, false)
    assert.throws(() => svc.consent({ ref, sms: true, confirm: true, zone }), { status: 409 })
    await assert.rejects(x.enroll(i, true, { confirm: false }))
    await assert.rejects(x.enroll(i, true, { policy: 'old' }))
    assert.equal((await x.b.send(x.data(i, 'sms'))).state, 'off')
    assert.equal((await x.enroll(i)).sms, true)
    assert.equal((await x.enroll(i)).calls, false)
    x.allow(i, false)
    assert.equal(x.b.profile(ref).sms, true)
    x.make(i, { important: false, rule: i ? 'weekly' : 'once' })
  }
  assert.equal(x.texts().length, 2)
  x.restart()
  await x.poll(MIN)
  assert.equal(x.voice().length, 0)
  assert.equal(x.texts().length, 4)
  assert.equal(x.dms.length, 2)
  for (const [index, { form }] of x.texts().entries()) {
    assert.equal(form.From, primary)
    assert.equal(form.MessagingServiceSid, settings.service)
    assert.equal(form.To, x.accounts[index % 2].number)
    assert.equal(form.Body, bodyFor('sms', null, 'sms', false, index < 2))
    assert.match(form.Body, /HELP.*STOP/)
    assert.ok(!form.Body.includes('private fixture'))
    assert.ok(!form.Body.includes('http'))
    assert.ok(form.Body.length <= 150)
    assert.equal(form.ValidityPeriod, '90')
    assert.equal(form.Twiml, undefined)
  }
  x.hop(11000)
  await x.b.reconcile()
  const ledger = []
  await x.b.flush({ emit: async (evt) => ledger.push(evt) })
  assert.equal(
    ledger.filter((e) => e.kind === 'sms' && e.segments === 1 && e.price === 8300).length,
    4,
  )
  assert.equal(x.b.summary().pendingExport, 0)
  assert.equal(x.b.summary().billed, 61200)
  assert.equal(x.b.summary().committed, 320000)
  for (const { ref, number } of x.accounts) {
    assert.equal(x.b.profile(ref).recent[0].status, 'delivered')
    for (const out of [
      ledger,
      x.b.summary(),
      x.b.all('SELECT * FROM text_signups').map((v) => v.job),
    ]) {
      assert.ok(!JSON.stringify(out).includes(number))
      assert.ok(!JSON.stringify(out).includes(ref))
    }
  }
})

test('no fallback to a voice number, sender pool selection or SMS verification', async () => {
  const posted = []
  const alt = provider(settings, async (url, options) => {
    const params = Object.fromEntries(options.body)
    posted.push(params)
    return {
      ok: true,
      json: async () => ({
        sid: 'SM' + '1'.repeat(32),
        account_sid: settings.account,
        messaging_service_sid: settings.service,
        from: secondary,
        to: params.To,
        status: 'queued',
        direction: 'outbound-api',
      }),
    }
  })
  const to = '+14165550130'
  assert.equal((await alt.submit('sms', to, null, 'sms', false, 1)).state, 'uncertain')
  assert.equal(posted[0].From, primary)
  assert.equal(posted[0].MessagingServiceSid, settings.service)
  await assert.rejects(alt.submit('verify', to, '123456', 'sms'))
  await assert.rejects(alt.submit('call', to, null, 'voice', false, 2))
  for (const from of settings.voiceNumbers) await assert.rejects(alt.submit('sms', from))
  await assert.rejects(provider({ ...settings, service: null }).submit('sms', to))
  assert.throws(() => provider({ ...settings, voiceNumbers: [secondary, primary] }))
  assert.throws(() => provider({ ...settings, voiceNumbers: [primary, primary] }))
  assert.equal(posted.length, 1)
})

test('STOP at signup or on a scheduled text disables only SMS, including a late receipt', async (t) => {
  for (const failure of ['signup', 'due', 'receipt']) {
    let blocked = failure === 'signup'
    const x = await scenario(t, {
      people: 1,
      submit: () =>
        blocked ? { ok: false, status: 400, json: async () => ({ code: 21610 }) } : null,
    })
    const ref = x.accounts[0].ref
    if (failure === 'signup') await assert.rejects(x.enroll(0), /START/)
    else {
      await x.enroll(0)
      if (failure === 'due') {
        blocked = true
        assert.equal((await x.b.send(x.data(0, 'sms'))).state, 'blocked')
      } else {
        for (const { data } of x.receipts.values())
          if (data.sid.startsWith('SM')) data.error_code = 21610
        x.hop(12000)
        await x.b.reconcile()
      }
    }
    assert.equal(x.b.profile(ref).sms, false)
    assert.equal(x.b.profile(ref).smsStopped, true)
    assert.equal(x.b.profile(ref).verified, true)
    assert.equal(x.b.profile(ref).calls, true)
    blocked = false
    x.hop(11 * MIN)
    assert.equal((await x.b.send(x.data(0, 'call'))).state, 'accepted')
    assert.equal((await x.b.send(x.data(0, 'sms'))).state, 'off')
    assert.equal((await x.enroll(0)).sms, true)
    assert.equal(x.b.profile(ref).smsStopped, false)
  }
})

test('racing enrollment, cancellation and phone removal cannot revive a subscription', async (t) => {
  for (const erase of [false, true]) {
    const pending = Promise.withResolvers()
    const x = await scenario(t, { people: 1, submit: () => pending.promise })
    const ref = x.accounts[0].ref
    const saving = x.enroll(0)
    assert.equal(x.b.profile(ref).smsPending, true)
    await assert.rejects(x.enroll(0), { status: 409 })
    assert.equal((await x.b.send(x.data(0, 'sms'))).state, 'off')
    if (erase) x.b.remove(ref)
    else await x.enroll(0, false)
    pending.resolve()
    assert.ok(!(await saving).sms)
    x.hop(MIN)
    await x.b.reconcile()
    assert.ok(!x.b.profile(ref).sms)
    assert.equal(x.texts().length, 1)
    assert.equal(x.b.one('SELECT count(*) n FROM text_signups').n, 0)
  }
})

test('confirmed opt-out, disabled budgets and unconfirmed signup fail closed', async (t) => {
  const x = await scenario(t, {
    people: 1,
    submit: () => {
      throw Error('lost response')
    },
  })
  await assert.rejects(x.enroll(0), { status: 503 })
  const ref = x.accounts[0].ref
  assert.equal(x.b.profile(ref).sms, false)
  assert.equal(x.b.summary().committed, 110000)
  await assert.rejects(x.enroll(0), { status: 429 })
  assert.equal(x.texts().length, 1)
  const y = await scenario(t, { people: 1 })
  await assert.rejects(y.enroll(0, true, { limits: { ...y.p.policy().limits, dayCents: 10 } }))
  assert.equal(y.texts().length, 0)
  await y.enroll(0)
  y.make(0)
  await y.enroll(0, false, { limits: { phone: 0 } })
  await y.poll(MIN)
  assert.equal(y.texts().length, 1)
  assert.equal(y.voice().length, 1)
  assert.equal(y.dms.length, 1)
})

test('quiet hours, per-item choice and text caps never affect Discord or the voice allowance', async (t) => {
  const x = await scenario(t, { people: 2, at: '2027-01-04T12:00:00Z', limits: { allSms: 4 } })
  await x.enroll(0)
  await x.enroll(1)
  assert.equal((await x.b.send(x.data(0, 'sms'))).state, 'quiet')
  x.hop(2 * 60 * MIN)
  x.make(0, { phone: false })
  await x.poll(MIN)
  assert.equal(x.texts().length, 2)
  assert.equal(x.voice().length, 0)
  assert.equal(x.dms.length, 1)
  assert.equal((await x.b.send(x.data(0, 'sms'))).state, 'accepted')
  assert.equal((await x.b.send(x.data(0, 'sms'))).state, 'limit')
  x.hop(2 * MIN)
  assert.equal((await x.b.send(x.data(0, 'sms'))).state, 'accepted')
  x.hop(2 * MIN)
  for (const i of [0, 1]) assert.equal((await x.b.send(x.data(i, 'sms'))).state, 'limit')
  assert.equal((await x.b.send(x.data(0, 'call'))).state, 'accepted')
})

test('late carrier failure cancels text enrollment without replaying the confirmation', async (t) => {
  const x = await scenario(t, { people: 1 })
  await x.enroll(0)
  x.carrier.query = async (kind, sid) => ({
    sid,
    state: 'failed',
    providerStatus: 'undelivered',
    price: 8300,
  })
  x.hop(12000)
  await x.b.reconcile()
  const profile = x.b.profile(x.accounts[0].ref)
  assert.equal(profile.sms, false)
  assert.equal(profile.calls, true)
  assert.equal(profile.recent[0].status, 'undelivered')
  assert.equal(x.texts().length, 1)
})
