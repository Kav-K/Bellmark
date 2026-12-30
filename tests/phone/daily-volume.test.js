'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { scenario, primary, secondary, MIN } = require('../support/delivery')
const { DAY } = require('../../src/shared/constants')
const { capacity } = require('../../src/web/capacity')
const { monitorState } = require('../../src/web/admin')

const limits = { call: 12, sms: 30, allCall: 150, allSms: 250, dayCents: 1000 }
const meter = (x, key) =>
  capacity({ ...x.p.summary(), phone: x.b.summary() }).rows.find((row) => row.key === key)

test('two voice lines deliver 150 calls across the day and the 151st stays on Discord', async (t) => {
  // Enough recipients to reach the shared limit before any individual has
  // exhausted theirs. Verification costs still count toward lifetime spend.
  const x = await scenario(t, { people: 14, cohort: 7, limits, persist: true, duration: 48000 })
  x.hop(DAY)
  const begin = x.clock()
  for (let batch = 0; batch < 11; batch++) {
    const count = batch === 10 ? 10 : 14
    for (let i = 0; i < count; i++) x.make(i, { note: 'scheduled call ' + batch })
    await x.poll(MIN)
    if (batch === 4) x.restart()
    for (let i = 0; i < 260 && x.p.summary().callQueue.waiting; i++) await x.poll()
    assert.equal(x.p.summary().callQueue.waiting, 0)
    if (batch === 7) assert.equal(meter(x, 'allCall').level, 'ok')
    if (batch === 8) assert.equal(meter(x, 'allCall').level, 'warn')
    if (batch === 9) assert.equal(meter(x, 'allCall').level, 'critical')
    x.hop(10 * MIN)
  }
  assert.ok(x.clock() - begin < DAY)
  assert.equal(x.voice().length, 150)
  assert.equal(meter(x, 'allCall').level, 'full')
  assert.equal(meter(x, 'call').used, 11)
  assert.equal(x.b.summary().committed, 9840000)
  assert.equal(x.b.summary().day, 9000000)
  for (const from of [primary, secondary]) {
    const line = x.voice().filter((r) => r.form.From === from)
    assert.equal(line.length, 75)
    for (let i = 1; i < line.length; i++) assert.ok(line[i].at - line[i - 1].at >= 48000)
  }
  x.make(13, { note: 'after the shared limit' })
  await x.poll(MIN)
  assert.equal(x.voice().length, 150)
  assert.equal(x.dms.length, 151)
  assert.equal(x.p.one("SELECT count(*) n FROM queue WHERE kind='call' AND state='limit'").n, 1)
  assert.equal(x.b.summary().committed, 9840000)
})

test('a single subscriber can use 30 texts, including signup, with accurate recent and peak readings', async (t) => {
  const x = await scenario(t, { people: 1, limits, persist: true })
  await x.enroll(0)
  for (let i = 1; i <= 30; i++) {
    x.make(0, { note: 'reminder ' + i, important: false })
    await x.poll(2 * MIN)
    if (i === 14) x.restart()
    if (i === 21) assert.equal(meter(x, 'sms').level, 'ok')
    if (i === 22) assert.equal(meter(x, 'sms').level, 'warn')
    if (i === 26) assert.equal(meter(x, 'sms').level, 'critical')
  }
  assert.equal(x.texts().length, 30)
  assert.ok(x.texts().every((r) => r.form.From === primary))
  assert.equal(x.dms.length, 30)
  assert.equal(x.p.one("SELECT count(*) n FROM queue WHERE kind='sms' AND state='limit'").n, 1)
  assert.equal(meter(x, 'sms').level, 'full')
  assert.equal(meter(x, 'allSms').level, 'ok')
  assert.equal(x.b.profile(x.accounts[0].ref).recent.filter((row) => row.kind === 'sms').length, 30)
  x.hop(DAY)
  assert.equal(meter(x, 'sms').level, 'past')
  assert.equal(meter(x, 'sms').peak, 30)
  assert.equal((await x.b.send(x.data(0, 'sms'))).state, 'accepted')
})

test('each scheduled call waits 120 seconds from the previous dispatch, including through a restart', async (t) => {
  const x = await scenario(t, { people: 1, limits, persist: true })
  for (let i = 0; i < 3; i++) x.make(0, { note: 'simultaneous ' + i })
  await x.poll(MIN)
  const start = x.clock()
  assert.equal(x.voice().length, 1)
  for (let i = 1; i <= 2; i++) {
    await x.poll(119999)
    assert.equal(x.voice().length, i)
    assert.equal(x.b.summary().n, i + 1)
    x.restart()
    await x.poll(1)
    assert.equal(x.voice().length, i + 1)
    assert.equal(x.voice().at(-1).at, start + i * 120000)
  }
  assert.equal(x.p.summary().callQueue.waiting, 0)
  assert.equal(x.dms.length, 3)
  await x.poll(120000)
  await assert.rejects(x.b.sample({ ...x.data(0), confirm: true }), { status: 429 })
})

test('the owner and Monitor round-trip large policies and reject values past the bounds', async (t) => {
  const x = await scenario(t, { people: 1, limits })
  const before = monitorState(x.p.summary())
  assert.equal(before.expandedSpec, undefined)
  for (const [key, value] of Object.entries(limits)) assert.equal(before.limits[key], value)
  for (const [key, value] of Object.entries({ allCall: 151, allSms: 251 })) {
    assert.throws(() =>
      x.p.setLimits({ rev: before.rev, limits: { ...before.limits, [key]: value } }, 'monitor'),
    )
    assert.deepEqual(monitorState(x.p.summary()), before)
  }
  const policy = { ...before.limits, allCall: 149, allSms: 249 }
  x.p.setLimits({ rev: before.rev, limits: policy }, 'remind')
  assert.deepEqual(monitorState(x.p.summary()).limits, policy)
  assert.throws(() => x.p.setLimits({ rev: before.rev, limits: before.limits }, 'monitor'), {
    status: 409,
  })
  x.p.setLimits({ rev: before.rev + 1, limits: before.limits }, 'monitor')
  assert.deepEqual(x.p.summary().limits, before.limits)
})

test('the shared count allows 250 texts, then holds the 251st back even with money left', async (t) => {
  const x = await scenario(t, {
    people: 10,
    cohort: 5,
    limits: { ...limits, dayCents: 2200, capCents: 2500 },
    calls: false,
    persist: true,
  })
  for (let i = 0; i < 10; i++) await x.enroll(i)
  for (let batch = 1; batch <= 24; batch++) {
    for (let i = 0; i < 10; i++) x.make(i, { note: 'text ' + batch, important: false })
    await x.poll(2 * MIN)
    if (batch === 15) x.restart()
    if (batch === 17) assert.equal(meter(x, 'allSms').level, 'ok')
    if (batch === 18) assert.equal(meter(x, 'allSms').level, 'warn')
    if (batch === 22) assert.equal(meter(x, 'allSms').level, 'critical')
  }
  assert.equal(meter(x, 'allSms').level, 'full')
  assert.equal(meter(x, 'sms').used, 25)
  assert.equal(x.b.summary().committed, 13100000)
  x.make(0, { note: 'after the shared text limit', important: false })
  await x.poll(2 * MIN)
  assert.equal(x.dms.length, 241)
  assert.equal(x.texts().length, 250)
  assert.ok(x.texts().every((row) => row.form.From === primary))
  assert.equal(x.p.one("SELECT count(*) n FROM queue WHERE kind='sms' AND state='limit'").n, 1)
  assert.equal(x.b.summary().committed, 13100000)
})

test('at standard rates the spending cap can stop a text before the shared count', async (t) => {
  const x = await scenario(t, { people: 10, cohort: 5, limits, calls: false })
  for (let i = 0; i < 10; i++) await x.enroll(i)
  for (let batch = 1; batch <= 18; batch++) {
    for (let i = 0; i < 10; i++) x.make(i, { note: 'text ' + batch, important: false })
    await x.poll(2 * MIN)
  }
  assert.equal(x.dms.length, 180)
  assert.equal(x.texts().length, 188)
  assert.equal(meter(x, 'capCents').level, 'full')
  assert.equal(x.b.summary().committed, 10000000)
  assert.equal(meter(x, 'allSms').level, 'warn')
  assert.equal(x.p.one("SELECT count(*) n FROM queue WHERE kind='sms' AND state='limit'").n, 2)
})

test('Monitor shows the tighter budget, including competition between both waiting queues', async (t) => {
  const x = await scenario(t, { people: 1, limits })
  const plan = x.p.summary()
  const phone = x.b.summary()
  const sample = (cents, life, voice, sms) => {
    const view = capacity({
      ...plan,
      phone,
      limits: { ...plan.limits, dayCents: cents, capCents: life },
      callQueue: { waiting: voice, oldestSeconds: 0 },
      textQueue: { waiting: sms, oldestSeconds: 0 },
    })
    const info = (key) => view.rows.find((r) => r.key === key).detail
    return { info, alerts: view.alerts.map((a) => a.key) }
  }
  // The setup call already holds six cents against both windows.
  for (const state of [sample(66, 1000, 0, 0), sample(1000, 66, 0, 0)]) {
    assert.match(state.info('allCall'), /10 standard calls/)
    assert.match(state.info('allSms'), /12 one-part texts/)
    assert.deepEqual(state.alerts, [])
  }
  assert.ok(sample(66, 1000, 11, 0).alerts.includes('allCallPending'))
  assert.ok(sample(1000, 66, 0, 13).alerts.includes('allSmsPending'))
  assert.deepEqual(sample(66, 1000, 5, 6).alerts, [])
  assert.deepEqual(sample(66, 1000, 5, 7).alerts, ['pendingBudget'])
  assert.equal(x.b.summary().n, 1)
})

test('longer waits require separate consent and a busy period that spans the original deadline', async (t) => {
  const x = await scenario(t, {
    people: 38,
    cohort: 8,
    lines: 1,
    duration: 48000,
    persist: true,
    limits,
  })
  const choose = (i, on) =>
    x.b.consent(x.accounts[i].ref, {
      zone: 'America/Toronto',
      calls: true,
      confirm: true,
      extendedWait: on,
    })
  const profile = (i) => x.b.profile(x.accounts[i].ref)
  assert.equal(profile(37).extendedWait, false)
  assert.throws(() => choose(37, 'true'))
  assert.equal(profile(37).extendedWait, false)
  const items = []
  for (let i = 0; i < 38; i++) {
    if (i !== 31) choose(i, true)
    items.push(x.make(i))
  }
  await x.poll(MIN)
  const start = x.clock()
  for (let i = 0; i < 995; i++) await x.poll()
  x.restart()
  assert.equal(profile(37).extendedWait, true)
  choose(32, false)
  x.allow(33, false)
  x.p.change(x.accounts[34].uid, { id: items[34].id, version: items[34].version, action: 'done' })
  x.b.remove(x.accounts[35].ref)
  assert.equal(x.b.one('SELECT count(*) n FROM extended_call_wait').n, 34)
  for (let i = 0; i < 240 && x.p.summary().callQueue.waiting; i++) await x.poll()
  assert.equal(x.p.summary().callQueue.waiting, 0)
  const late = x.voice().filter((r) => r.at - start > 25 * MIN)
  assert.deepEqual(
    late.map((c) => c.form.To),
    x.accounts.slice(36).map((a) => a.number),
  )
  assert.equal(x.voice().length, 33)
  assert.equal(x.dms.length, 38)
  assert.equal(x.p.list(x.accounts[31].uid)[0].state.call, 'missed')
  assert.equal(x.p.list(x.accounts[32].uid)[0].state.call, 'missed')
  assert.ok(late.every((r) => r.at - start <= 75 * MIN))
  assert.equal(x.b.summary().committed, (38 + 33) * 60000)
})

test('extended wait never revives an outage, skips quiet hours or overrides the absolute end', async (t) => {
  for (const mode of ['gap', 'quiet', 'expired', 'new', 'postponed']) {
    const x = await scenario(t, {
      people: 1,
      limits,
      at: mode === 'quiet' ? '2027-01-05T01:40:00Z' : undefined,
    })
    const enable = () =>
      x.b.consent(x.accounts[0].ref, {
        zone: 'America/Toronto',
        calls: true,
        extendedWait: true,
        confirm: true,
      })
    if (mode !== 'new') enable()
    const payload = x.data(0)
    const at = x.clock()
    x.hop(mode === 'expired' ? 75 * MIN + 1 : 26 * MIN)
    if (mode === 'new') enable()
    // Emulate fresh pressure, an interruption, or a new busy period that
    // started too late. Neither fixture contains any identity information.
    x.b.db
      .prepare('INSERT INTO voice_backlog VALUES (1,?,?)')
      .run(mode === 'postponed' ? x.clock() : at, mode === 'gap' ? x.clock() - 120001 : x.clock())
    assert.equal((await x.b.send(payload)).state, mode === 'quiet' ? 'quiet' : 'missed')
    assert.equal(x.voice().length, 0)
    assert.equal(x.b.summary().n, 1)
  }
})

test('the full daily call and text volume fits alongside eight checks, then the lifetime budget still wins', async (t) => {
  // Eight older verifications still count against lifetime funds. Sixteen
  // signups use text slots, leaving 234 scheduled texts in this window.
  const policy = { ...limits, dayCents: 2200, capCents: 2500 }
  const x = await scenario(t, { people: 16, cohort: 8, limits: policy, persist: true })
  for (let i = 0; i < 16; i++) await x.enroll(i)
  let n = 0
  for (let batch = 0; batch < 15; batch++) {
    const size = batch === 14 ? 10 : 16
    for (let i = 0; i < size; i++) x.make(i, { note: 'batch ' + batch, important: n++ < 150 })
    await x.poll(2 * MIN)
    if (batch === 6) x.restart()
    for (
      let i = 0;
      i < 190 && (x.p.summary().callQueue.waiting || x.p.summary().textQueue.waiting);
      i++
    )
      await x.poll()
    x.hop(8 * MIN)
  }
  assert.equal(x.voice().length, 150)
  for (const from of [primary, secondary])
    assert.equal(x.voice().filter((r) => r.form.From === from).length, 75)
  assert.equal(x.texts().length, 250)
  assert.ok(x.texts().every((r) => r.form.From === primary))
  assert.equal(x.dms.length, 234)
  assert.equal(meter(x, 'allVerify').used, 8)
  assert.equal(x.b.summary().committed, 22_460_000)
  assert.equal(x.b.summary().day, 21_980_000)
  assert.equal(meter(x, 'dayCents').level, 'full')
  assert.equal(meter(x, 'allSms').level, 'full')
  assert.equal(meter(x, 'allCall').level, 'full')
  assert.equal(x.b.summary().stopped, false)
  x.make(15, { note: 'out of slots' })
  await x.poll(MIN)
  assert.equal(x.voice().length, 150)
  assert.equal(x.texts().length, 250)
  assert.equal(x.dms.length, 235)
  x.hop(DAY)
  x.restart()
  assert.equal(meter(x, 'dayCents').used, 0)
  assert.equal(meter(x, 'allSms').used, 0)
  assert.equal(meter(x, 'allCall').used, 0)
  // 39 standard calls and four one-part texts use the remaining $2.54.
  for (let i = 0; i < 39; i++) {
    await x.poll(2 * MIN)
    assert.equal((await x.b.send(x.data(i % 16))).state, 'accepted')
    if (i < 4) assert.equal((await x.b.send(x.data(i, 'sms'))).state, 'accepted')
  }
  assert.equal(x.b.summary().committed, 25_000_000)
  assert.equal(x.b.summary().day, 2_540_000)
  assert.equal(meter(x, 'capCents').level, 'full')
  assert.equal((await x.b.send(x.data(14))).state, 'limit')
  assert.equal((await x.b.send(x.data(14, 'sms'))).state, 'limit')
  assert.equal(x.voice().length, 189)
  assert.equal(x.texts().length, 254)
  assert.equal(x.b.summary().committed, 25_000_000)
})
