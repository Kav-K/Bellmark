'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { scenario, primary, secondary, MIN } = require('../support/delivery')
const { CALL_WINDOW } = require('../../src/shared/constants')

for (const lines of [1, 2]) {
  test(
    'six simultaneous US and Canadian calls share ' + lines + ' line(s) in order, across a restart',
    async (t) => {
      const duration = 45000
      const x = await scenario(t, { people: 6, lines, duration, persist: true })
      for (let i = 0; i < 6; i++) x.make(i)
      const start = x.clock() + MIN
      x.hop(MIN)
      await Promise.all([x.worker.tick(), x.worker.tick(), x.worker.tick()])
      assert.equal(x.dms.length, 6)
      assert.equal(x.voice().length, 1)
      assert.equal(x.p.summary().callQueue.waiting, 5)
      assert.equal(x.b.summary().committed, 7 * 60000)
      await x.poll()
      assert.equal(x.b.summary().line.occupied, lines)
      x.restart()
      assert.equal(x.b.summary().line.occupied, lines)
      for (let i = 0; i < 180 && x.voice().length < 6; i++) await x.poll()
      const voice = x.voice()
      assert.deepEqual(
        voice.map((p) => p.form.To),
        x.accounts.map((p) => p.number),
      )
      for (const [i, p] of voice.entries()) {
        assert.equal(p.form.From, lines === 1 || i % 2 === 0 ? primary : secondary)
        assert.equal(p.form.Record, 'false')
        assert.ok(!JSON.stringify(p.form).includes('private fixture'))
        assert.equal(p.form.TimeLimit, '30')
        assert.ok(p.at - start < CALL_WINDOW)
        if (i) assert.ok(p.at - voice[i - 1].at >= 1000)
        if (i >= lines) assert.ok(p.at - voice[i - lines].at >= duration)
      }
      assert.equal(voice[0].at, start)
      assert.ok(lines === 1 ? voice.at(-1).at - start > 2 * MIN : voice.at(-1).at - start < 2 * MIN)
      assert.equal(x.p.summary().callQueue.waiting, 0)
      assert.equal(x.b.summary().committed, 12 * 60000)
      assert.equal(x.dms.length, 6)
      for (const r of x.requests)
        assert.deepEqual(Object.keys(r).sort(), ['at', 'job', 'kind', 'limits', 'ref'])
      await x.poll(duration)
      assert.equal(x.b.summary().line.occupied, 0)
      assert.equal(x.b.summary().billed, 12 * 14000)
      assert.equal(x.voice().length, 6)
      assert.ok(
        x.p.all("SELECT state FROM queue WHERE kind='call'").every((q) => q.state === 'accepted'),
      )
    },
  )
}

test('a shared cap stops the seventh call without dropping any DMs or charging waiters', async (t) => {
  const x = await scenario(t, { people: 7, duration: 5000 })
  for (let i = 0; i < 7; i++) x.make(i)
  await x.poll(MIN)
  for (let i = 0; i < 30; i++) await x.poll()
  assert.equal(x.voice().length, 6)
  assert.equal(x.dms.length, 7)
  assert.equal(x.p.one("SELECT count(*) n FROM queue WHERE kind='call' AND state='limit'").n, 1)
  assert.equal(x.b.summary().committed, 13 * 60000)
})

test('while queued, Done, pause, snooze, consent removal, edit and phone removal all cancel', async (t) => {
  const x = await scenario(t, { people: 8, lines: 1 })
  const items = x.accounts.map((a, i) => x.make(i))
  await x.poll(MIN)
  assert.equal(x.voice().length, 1)
  const alter = (i, action, extra = {}) =>
    x.p.change(x.accounts[i].uid, { id: items[i].id, version: items[i].version, action, ...extra })
  alter(1, 'done')
  x.p.preferences(x.accounts[2].uid, { enabled: false })
  alter(3, 'snooze', { when: '1h' })
  x.allow(4, false)
  alter(5, 'edit', { when: '1h' })
  x.b.remove(x.accounts[6].ref)
  await x.poll(21000)
  await x.poll()
  assert.deepEqual(
    x.voice().map((p) => p.form.To),
    [x.accounts[0].number, x.accounts[7].number],
  )
  assert.equal(x.p.summary().callQueue.waiting, 0)
  assert.equal(
    x.p.one('SELECT count(*) n FROM call_wait WHERE job NOT IN(SELECT job FROM queue)').n,
    0,
  )
})

test('quiet hours are enforced at the requested time and again when a line opens', async (t) => {
  const x = await scenario(t, { at: '2027-01-05T01:58:50Z', lines: 1 })
  x.make(0)
  x.make(1)
  await x.poll(MIN)
  await x.poll(21000)
  assert.equal(x.voice().length, 1)
  assert.equal(x.p.list(x.accounts[1].uid)[0].state.call, 'quiet')
  const y = await scenario(t, { at: '2027-01-04T13:58:50Z' })
  y.make(0)
  await y.poll(MIN + 11000)
  assert.equal(y.voice().length, 0)
  assert.equal(y.p.list(y.accounts[0].uid)[0].state.call, 'quiet')
})

test('only calls observed while fresh may wait, and the wait has a hard end', async (t) => {
  const x = await scenario(t, { lines: 1 })
  x.make(0)
  x.make(1)
  await x.poll(MIN)
  await x.poll(CALL_WINDOW + 1)
  assert.equal(x.voice().length, 1)
  assert.equal(x.p.list(x.accounts[1].uid)[0].state.call, 'missed')
  const y = await scenario(t)
  y.make(0)
  await y.poll(4 * MIN)
  assert.equal(y.voice().length, 0)
  assert.equal(y.dms.length, 1)
  assert.equal((await y.b.send({ ...y.data(0), at: y.clock() - CALL_WINDOW - 1 })).state, 'missed')
})

for (const [status, code] of [
  [429, 20429],
  [400, 10004],
]) {
  test(
    'carrier capacity ' + code + ' preserves order and refunds only the explicit rejection',
    async (t) => {
      let reject = true
      const x = await scenario(t, {
        submit: () => (reject ? { ok: false, status, json: async () => ({ code }) } : null),
      })
      x.make(0)
      x.make(1)
      await x.poll(MIN)
      assert.equal(x.b.summary().committed, 120000)
      assert.equal(x.b.summary().line.backingOff, true)
      assert.equal(x.p.summary().callQueue.waiting, 2)
      reject = false
      await x.poll()
      assert.equal(x.voice().length, 1)
      await x.poll()
      await x.poll()
      assert.deepEqual(
        x.voice().map((r) => r.form.To),
        [x.accounts[0].number, x.accounts[0].number, x.accounts[1].number],
      )
      assert.equal(x.b.summary().committed, 240000)
      assert.equal(x.b.one('SELECT count(*) n FROM billing').n, 4)
      assert.equal(x.b.summary().line.backingOff, false)
    },
  )
}

test('unknown submission, 5xx, answered busy and no-answer are never dialed twice', async (t) => {
  for (const failure of ['lost', 'server', 'busy', 'no-answer', 'sid-on-error']) {
    const x = await scenario(t, {
      people: 1,
      submit: (_, data) => {
        if (failure === 'lost') throw Error()
        if (failure === 'server')
          return { ok: false, status: 503, json: async () => ({ code: 10004 }) }
        if (failure === 'sid-on-error')
          return { ok: false, status: 429, json: async () => ({ code: 20429, sid: data.sid }) }
        return { ok: true, json: async () => ({ ...data, status: failure }) }
      },
    })
    x.make(0)
    await x.poll(MIN)
    await x.poll(10000)
    await x.poll(2 * MIN)
    assert.equal(x.voice().length, 1)
    assert.equal(x.b.summary().committed, 120000)
  }
})

test('a slow carrier POST never holds subsequent Discord or SMS deliveries', async (t) => {
  const pending = Promise.withResolvers()
  const x = await scenario(t, { submit: ({ kind }) => (kind === 'call' ? pending.promise : null) })
  await x.enroll(1)
  x.make(0)
  x.make(1, { when: 'in 2 minutes', important: false })
  x.hop(MIN)
  const tick = x.worker.tick()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(x.voice().length, 1)
  assert.equal(x.dms.length, 1)
  await x.poll(MIN)
  assert.equal(x.dms.length, 2)
  assert.equal(x.texts().length, 2)
  pending.resolve()
  await tick
})

test('a completed receipt releases a slot before the price posts and a wrong caller ID never does', async (t) => {
  const x = await scenario(t, { lines: 1 })
  x.make(0)
  x.make(1)
  await x.poll(MIN)
  const query = x.carrier.query
  x.carrier.query = async (...args) => ({
    ...(await query(...args)),
    state: 'sent',
    providerStatus: 'completed',
    price: null,
  })
  await x.poll(5000)
  assert.equal(x.voice().length, 2)
  assert.equal(x.b.summary().unpriced, 120000)
  x.carrier.query = query
  await x.poll(30000)
  assert.equal(x.b.summary().unpriced, 0)
  const y = await scenario(t, {
    lines: 1,
    submit: (_, data) => ({ ok: true, json: async () => ({ ...data, from: secondary }) }),
  })
  y.make(0)
  y.make(1)
  await y.poll(MIN)
  await y.poll(5000)
  assert.equal(y.voice().length, 1)
  assert.equal(y.p.list(y.accounts[0].uid)[0].state.call, 'uncertain')
})
