'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { scenario, primary, secondary, MIN } = require('../support/delivery')
const { DAY, CALL_WINDOW, SMS_WINDOW } = require('../../src/shared/constants')
const { smsParts } = require('../../src/phone/content')
const { DETAIL_CONSENT } = require('../../src/phone/policy')
const { capacity } = require('../../src/web/capacity')
const { admin } = require('../../src/web/admin')
const { deliveryResult } = require('../../src/shared/rpc')
const { validateLimits } = require('../../src/reminders/limits')
const limits = { call: 12, sms: 36, allCall: 48, allSms: 100, dayCents: 900 }
const summary = (x) => capacity({ ...x.p.summary(), phone: x.b.summary() })
const read = (x, key) => summary(x).rows.find((r) => r.key === key)

test('48 simultaneous 48-second calls and 40 texts survive restart and stay ordered', async (t) => {
  const x = await scenario(t, { people: 48, cohort: 8, limits, persist: true, duration: 48000 })
  for (let i = 0; i < 48; i++) {
    if (i < 40) await x.enroll(i)
    x.make(i)
  }
  const start = x.clock() + MIN
  await x.poll(MIN)
  // Discord and the text queue continue while both voice lines stay in use.
  for (let i = 0; i < 5; i++) await x.poll()
  assert.equal(x.texts().length, 80)
  assert.ok(x.texts().every((r) => r.form.From === primary))
  assert.equal(x.dms.length, 48)
  assert.equal(x.voice().length, 2)
  assert.equal(read(x, 'allSms').level, 'warn')
  assert.equal(read(x, 'allCall').used, 2)
  assert.equal(x.p.summary().callQueue.waiting, 46)
  x.restart()
  for (let i = 0; i < 1001 && x.voice().length < 48; i++) await x.poll()
  assert.deepEqual(
    x.voice().map((p) => p.form.To),
    x.accounts.map((a) => a.number),
  )
  assert.deepEqual(new Set(x.voice().map((p) => p.form.From)), new Set([primary, secondary]))
  for (const sender of [primary, secondary]) {
    const line = x.voice().filter((r) => r.form.From === sender)
    for (let i = 1; i < line.length; i++) assert.ok(line[i].at - line[i - 1].at >= 48000)
  }
  const elapsed = x.voice().at(-1).at - start
  assert.ok(elapsed > 10 * MIN && elapsed < CALL_WINDOW)
  t.diagnostic('Simulated 48-call batch, last start after ' + elapsed / 1000 + ' s')
  assert.equal(read(x, 'allCall').used, 48)
  assert.equal(read(x, 'allCall').level, 'full')
  assert.equal(x.p.summary().callQueue.waiting, 0)
  assert.equal(x.b.summary().day, 48 * 60000 + 8 * 60000 + 80 * 50000)
  assert.equal(x.b.summary().committed, 48 * 60000 * 2 + 80 * 50000)
  assert.equal(x.b.summary().stopped, false)
  assert.equal(read(x, 'capCents').level, 'critical')
  x.make(0, { note: 'One more reminder' })
  await x.poll(MIN)
  assert.equal(x.voice().length, 48)
  assert.equal(x.dms.length, 49)
  assert.equal(x.texts().length, 81)
  assert.equal(x.p.one("SELECT count(*) n FROM queue WHERE kind='call' AND state='limit'").n, 1)
})
test('a second recipient bypasses one recipient’s spacing. Deferred messages survive restart and never double reserve', async (t) => {
  const x = await scenario(t, { limits, persist: true, details: true })
  for (const i of [0, 1]) await x.enroll(i, true, { details: DETAIL_CONSENT })
  x.make(0, { note: 'first' })
  x.make(0, { note: 'second' })
  x.make(1, { note: 'third' })
  await x.poll(MIN)
  const start = x.clock()
  await x.poll()
  assert.deepEqual(
    x.voice().map((e) => e.form.To),
    x.accounts.map((a) => a.number),
  )
  assert.equal(x.dms.length, 3)
  assert.equal(x.texts().length, 4)
  assert.equal(x.p.summary().textQueue.waiting, 1)
  assert.equal(x.p.summary().callQueue.waiting, 1)
  const held = x.b.summary().committed
  x.restart()
  await x.poll(2 * MIN - 1501)
  assert.equal(x.b.summary().committed, held)
  await x.poll(1)
  assert.equal(x.texts().length, 5)
  const last = x.texts().at(-1)
  assert.match(last.form.Body, /second/)
  assert.equal(last.at, start + 2 * MIN)
  assert.equal(x.b.summary().committed, held + smsParts(last.form.Body) * 50000 + 60000)
  assert.equal(x.voice().length, 3)
  assert.equal(x.voice().at(-1).at, start + 2 * MIN)
  assert.equal(x.p.summary().callQueue.waiting, 0)
  await x.poll(10 * MIN)
  assert.equal(x.voice().length, 3)
  assert.equal(x.texts().length, 5)
  assert.equal(x.b.all('select job from spend').length, 10)
  await assert.rejects(x.b.sample({ ...x.data(0), confirm: true }), { status: 429 })
})
test('a personal deferral cannot revive a completed reminder or cross quiet hours', async (t) => {
  for (const mode of ['cancel', 'quiet', 'off']) {
    const x = await scenario(t, {
      people: 1,
      limits,
      at: mode === 'quiet' ? '2027-01-05T01:57:40Z' : undefined,
    })
    await x.enroll(0)
    x.make(0)
    const b = x.make(0, { note: 'Later' })
    await x.poll(MIN)
    assert.equal(x.p.summary().textQueue.waiting, 1)
    if (mode === 'cancel')
      x.p.change(x.accounts[0].uid, { id: b.id, version: b.version, action: 'done' })
    if (mode === 'off') {
      x.allow(0, false)
      await x.enroll(0, false)
    }
    await x.poll(5 * MIN)
    assert.equal(x.voice().length, 1)
    assert.equal(x.texts().length, 2)
    assert.equal(x.p.summary().callQueue.waiting, 0)
    assert.equal(x.p.summary().textQueue.waiting, 0)
  }
})
test('rolling quotas can reopen inside the queue window, permanent caps cannot', async (t) => {
  for (const key of ['call', 'allCall', 'dayCents', 'capCents']) {
    const l = { ...limits, [key]: key.endsWith('Cents') ? 12 : 1 }
    const x = await scenario(t, { limits: l, people: 1 })
    x.make(0)
    await x.poll(MIN)
    assert.equal(x.voice().length, 1)
    await x.poll(DAY - 3 * MIN)
    x.make(0, { note: 'Just before the old reservation expires' })
    await x.poll(MIN)
    assert.equal(x.voice().length, 1)
    if (key === 'capCents') {
      assert.equal(x.p.summary().callQueue.waiting, 0)
      assert.equal(read(x, 'capCents').level, 'full')
      continue
    }
    assert.equal(x.p.summary().callQueue.waiting, 1)
    // The first verification hold is 61.5s older than the first call.
    await x.poll(2 * MIN - 1 - (key === 'dayCents' ? MIN + 1500 : 0))
    assert.equal(x.voice().length, 1)
    await x.poll(1)
    assert.equal(x.voice().length, 2)
    assert.ok(x.b.summary().committed <= 10000000)
  }
})
test('rolling personal usage includes more than twenty receipts and a signup. Shared, lifetime and per-recipient limits stay distinct', async (t) => {
  const x = await scenario(t, { people: 1, limits })
  await x.enroll(0)
  const recipient = x.accounts[0]
  for (let i = 0; i < 35; i++) {
    x.hop(2 * MIN)
    assert.equal((await x.b.send(x.data(0, 'sms'))).state, 'accepted')
    if (i === 25) assert.equal(read(x, 'sms').level, 'warn')
    if (i === 31) assert.equal(read(x, 'sms').level, 'critical')
  }
  assert.equal(x.b.profile(recipient.ref).recent.length, 37)
  assert.equal(read(x, 'sms').used, 36)
  assert.equal(read(x, 'sms').level, 'full')
  assert.equal(read(x, 'allSms').level, 'ok')
  const s = await admin(
    x.p,
    { status: () => ({ connected: true }) },
    { summary: async () => x.b.summary() },
  ).readState()
  assert.deepEqual(s.capacity, summary(x))
  for (const value of [recipient.number, recipient.ref, recipient.uid, 'private fixture'])
    assert.ok(!JSON.stringify(s).includes(value))
  assert.equal((await x.b.send(x.data(0, 'sms'))).state, 'limit')
  assert.equal(x.texts().length, 36)
  x.hop(DAY)
  assert.equal(read(x, 'sms').used, 0)
  assert.equal(read(x, 'sms').peak, 36)
  assert.equal(read(x, 'sms').level, 'past')
  x.hop(DAY)
  assert.equal(read(x, 'sms').level, 'ok')
})
test('daily and lifetime spending warnings use holds, detect shortfalls and never report zero caps as healthy', async (t) => {
  const x = await scenario(t, { people: 1, limits })
  const phone = x.b.summary()
  function synthetic(used) {
    return capacity({
      phone: {
        ...phone,
        committed: used,
        usage: { ...phone.usage, dayCents: { used, peak: used } },
      },
      limits: x.p.policy().limits,
    })
  }
  for (const [n, level] of [
    [7499999, 'ok'],
    [7500000, 'warn'],
    [9000000, 'critical'],
    [9950001, 'full'],
  ])
    assert.equal(synthetic(n).rows.find((r) => r.key === 'capCents').level, level)
  assert.equal(synthetic(9000000).rows.find((r) => r.key === 'dayCents').level, 'full')
  const state = x.p.summary()
  assert.equal(capacity({ ...state, phone: null }).level, 'critical')
  const reached = capacity({
    ...state,
    phone,
    textQueue: { waiting: 2, oldestSeconds: (SMS_WINDOW / 1000) * 0.8 },
    callQueue: { waiting: 4, oldestSeconds: (CALL_WINDOW / 1000) * 0.92 },
  })
  assert.deepEqual(
    reached.alerts.map((a) => a.key),
    ['callQueue', 'textQueue'],
  )
  const paused = capacity({ ...state, phone, limits: { ...state.limits, allSms: 0 } })
  assert.equal(paused.rows.find((r) => r.key === 'allSms').level, 'paused')
  for (const [key, tooMuch] of Object.entries({
    call: 25,
    allCall: 151,
    sms: 61,
    allSms: 251,
    dayCents: 2201,
    capCents: 2501,
  })) {
    assert.throws(() => validateLimits({ ...state.limits, [key]: tooMuch }))
  }
  assert.deepEqual(deliveryResult({ state: 'limit', retryAt: 123 }), { retryAt: 123 })
  assert.equal(deliveryResult({ state: 'uncertain', retryAt: 123 }), 'uncertain')
  assert.equal(deliveryResult({ state: { retryAt: 123 } }), 'uncertain')
})

test('all 48 accounts with SMS and voice stop before a single cent exceeds the approved lifetime ceiling', async (t) => {
  const x = await scenario(t, { people: 48, cohort: 8, limits, duration: 45000 })
  for (let i = 0; i < 48; i++) {
    await x.enroll(i)
    x.make(i)
  }
  await x.poll(MIN)
  for (let i = 0; i < 1001 && x.p.summary().callQueue.waiting; i++) await x.poll()
  const s = x.b.summary()
  assert.equal(x.dms.length, 48)
  assert.equal(x.texts().length, 96)
  assert.equal(x.voice().length, 38)
  assert.equal(s.committed, 9960000)
  assert.equal(read(x, 'capCents').level, 'full')
  assert.equal(x.p.one("SELECT count(*) n FROM queue WHERE kind='call' AND state='limit'").n, 10)
  assert.equal(s.stopped, false)
})

test('100 texts across four subscribers with one sender, then a clean shared stop while voice remains available', async (t) => {
  const x = await scenario(t, { people: 4, limits })
  for (let i = 0; i < 4; i++) await x.enroll(i)
  for (let pass = 0; pass < 25; pass++) {
    for (let i = 0; i < 4; i++) x.make(i, { note: 'batch ' + pass, important: pass === 24 })
    await x.poll(2 * MIN)
  }
  assert.equal(x.dms.length, 100)
  assert.equal(x.texts().length, 100)
  assert.ok(x.texts().every((p) => p.form.From === primary))
  assert.equal(read(x, 'allSms').level, 'full')
  assert.equal(read(x, 'sms').used, 25)
  assert.equal(read(x, 'sms').level, 'ok')
  assert.equal(x.voice().length, 1)
  assert.equal(x.p.one("SELECT count(*) n FROM queue WHERE kind='sms' AND state='limit'").n, 4)
})

test('a dozen spaced important reminders fit, a thirteenth stays Discord-only', async (t) => {
  const x = await scenario(t, { people: 1, limits })
  for (let i = 0; i < 13; i++) {
    x.make(0, { note: 'priority ' + i })
    await x.poll(MIN)
    await x.poll(4 * MIN)
  }
  assert.equal(x.dms.length, 13)
  assert.equal(x.voice().length, 12)
  assert.equal(read(x, 'call').level, 'full')
  assert.equal(read(x, 'allCall').level, 'ok')
  assert.equal(x.b.summary().committed, 13 * 60000)
})

test('the real broker socket distinguishes an exact safe wait from an unknown submission', async (t) => {
  const { once } = require('node:events')
  const { mkdtempSync, rmSync } = require('node:fs')
  const { join } = require('node:path')
  const { tmpdir } = require('node:os')
  const { rpc, phoneClient } = require('../../src/shared/rpc')
  const { services } = require('../../phone-service')
  const path = mkdtempSync(join(tmpdir(), 'bm-'))
  const socket = join(path, 'q.sock')
  const x = await scenario(t, { people: 1, limits })
  const svc = rpc(services(x.b))
  svc.listen(socket)
  await once(svc, 'listening')
  try {
    const client = phoneClient(socket)
    const start = x.clock()
    await x.enroll(0)
    for (const [kind, pause] of [
      ['sms', 2 * MIN],
      ['call', 2 * MIN],
    ]) {
      assert.equal(await client.send(x.data(0, kind)), 'accepted')
      assert.deepEqual(await client.send(x.data(0, kind)), { retryAt: start + pause })
    }
    assert.equal((await client.summary()).n, 4)
    assert.equal(x.b.one('SELECT count(*) n FROM spend').n, 4)
    assert.equal(x.voice().length, 1)
    assert.equal(x.texts().length, 2)
  } finally {
    await new Promise((resolve) => svc.close(resolve))
    rmSync(path, { recursive: true, force: true })
  }
})

test('freshness still applies after a scheduler outage and the original deadline never moves', async (t) => {
  const x = await scenario(t, { people: 1, limits })
  await x.enroll(0)
  x.make(0)
  await x.poll(4 * MIN)
  assert.equal(x.voice().length, 0)
  assert.equal(x.texts().length, 1)
  assert.equal(x.p.list(x.accounts[0].uid)[0].state.call, 'missed')
  assert.equal(x.p.list(x.accounts[0].uid)[0].state.sms, 'missed')
  for (let i = 0; i < 3; i++) x.make(0, { note: 'another ' + i })
  await x.poll(MIN)
  assert.equal(x.p.summary().textQueue.waiting, 2)
  assert.equal(x.p.summary().callQueue.waiting, 2)
  await x.poll(SMS_WINDOW + 1)
  assert.equal(x.texts().length, 2)
  assert.equal(x.p.summary().textQueue.waiting, 0)
  await x.poll(CALL_WINDOW + 1)
  assert.equal(x.p.summary().callQueue.waiting, 0)
  assert.equal(x.voice().length, 2)
})

test('the approved budget takes precedence even when daily allowances are high', async (t) => {
  const x = await scenario(t, { people: 1, limits: { ...limits, dayCents: 1000, capCents: 11 } })
  await x.enroll(0)
  x.make(0)
  await x.poll(MIN)
  assert.equal(x.dms.length, 1)
  assert.equal(x.b.summary().committed, 110000)
  assert.equal(x.p.summary().callQueue.waiting, 0)
  assert.equal(x.voice().length, 0)
  assert.equal(x.texts().length, 1)
  assert.equal(read(x, 'capCents').level, 'full')
  assert.equal(read(x, 'dayCents').level, 'ok')
  assert.equal(summary(x).alerts[0].key, 'capCents')
})

test('personal verification is visible without raising a dashboard warning, shared shortages still alert', async (t) => {
  const x = await scenario(t, { people: 1 })
  const state = x.p.summary()
  const phone = x.b.summary()
  function report(used, limit, shared, peak = used) {
    return capacity({
      ...state,
      limits: { ...state.limits, verify: limit, allVerify: 8 },
      phone: {
        ...phone,
        usage: {
          ...phone.usage,
          verify: { used, peak },
          allVerify: { used: shared, peak: Math.max(peak, shared) },
        },
      },
    })
  }
  for (const [used, limit, peak, expected] of [
    [2, 2, 2, 'full'],
    [2, 5, 2, 'ok'],
    [4, 5, 4, 'warn'],
    [5, 5, 5, 'full'],
    [1, 5, 5, 'past'],
  ]) {
    const status = report(used, limit, used, peak)
    const row = status.rows.find((r) => r.key === 'verify')
    assert.equal(row.reading, used + ' of ' + limit)
    assert.equal(row.level, expected)
    assert.deepEqual(status.alerts, [])
    assert.equal(status.level, 'ok')
  }
  for (const [total, level] of [
    [6, 'warn'],
    [8, 'full'],
  ]) {
    const status = report(5, 5, total)
    assert.equal(status.level, level)
    assert.deepEqual(
      status.alerts.map((a) => a.key),
      ['allVerify'],
    )
  }
  assert.throws(() => validateLimits({ ...state.limits, verify: 6 }))
  assert.throws(() => validateLimits({ ...state.limits, verify: 4.5 }))
})
test('phased Monitor upgrades never clamp or rewrite owner choices in either schema', async (t) => {
  const { monitorState } = require('../../src/web/admin')
  const x = await scenario(t, { people: 1, limits: { call: 3, sms: 10, allCall: 25, allSms: 80 } })
  const before = x.p.summary()
  const legacy = monitorState(before)
  assert.equal(legacy.spec.call[2], 3)
  assert.equal(legacy.spec.verify[2], 3)
  assert.equal(legacy.expandedSpec.verify[2], 5)
  assert.equal(legacy.spec.allSms[2], 80)
  assert.equal(legacy.expandedSpec.call[2], 24)
  assert.equal(legacy.expandedSpec.allSms[2], 250)
  assert.equal(legacy.expandedSpec.allCall[2], 150)
  assert.equal(legacy.spec.dayCents[2], 1000)
  assert.equal(legacy.spec.capCents[2], 1000)
  assert.equal(legacy.expandedSpec.dayCents[2], 2200)
  assert.equal(legacy.expandedSpec.capCents[2], 2500)
  assert.deepEqual(before, x.p.summary())
  assert.deepEqual(legacy.limits, before.limits)
  for (const [key, larger] of Object.entries({
    ...limits,
    verify: 5,
    dayCents: 2200,
    capCents: 2500,
  })) {
    const wide = monitorState({ ...before, limits: { ...before.limits, [key]: larger } })
    assert.equal(wide.limits[key], larger)
    assert.equal(wide.expandedSpec, undefined)
    assert.deepEqual(wide.spec, before.spec)
  }
})
