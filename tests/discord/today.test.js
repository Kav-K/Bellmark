'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { clockRig } = require('../support/time')
const { scheduler } = require('../../src/reminders/worker')
const { mornings } = require('../../src/reminders/briefing')
const { present } = require('../../src/discord/embeds')
test('today is private, folds intervals into one row and pages without losing an overdue task', (t) => {
  const { p, uid, dispatch, press, advance } = clockRig(t)
  p.create(uid, { note: 'Earlier', when: 'in 1 minute', phone: false })
  for (let i = 0; i < 13; i++)
    p.create(uid, { note: 'Agenda ' + i, when: 'in ' + (i + 5) + ' minutes', phone: false })
  p.create(uid, { note: 'Hourly check', when: 'every 2 hours between 9am and 9pm', phone: false })
  advance(125000)
  const r = dispatch(2, { name: 'today', type: 1 })
  const view = present(r, false).data
  assert.equal(view.flags, 64)
  const main = view.embeds[0].description
  assert.match(main, /Still open[\s\S]*Earlier[\s\S]*Afternoon/)
  assert.doesNotMatch(main, /\*\*/)
  const first = view.components[0].components[0]
  const card = dispatch(3, { custom_id: 'choose', values: [first.options[0].value] })
  assert.match(card.data.content, /Earlier/)
  assert.equal(first.options.length, 10)
  const second = press('today:1')
  assert.ok(second.data.content.includes('Hourly check'))
  assert.match(second.data.content, /\+2 later/)
  assert.equal(
    new Set(
      [...first.options, ...second.data.components[0].components[0].options].map((x) => x.value),
    ).size,
    15,
  )
})
test('digest is computed from local records and an edit invalidates it before send', async (t) => {
  const { p, uid, advance } = clockRig(t)
  p.preferences(uid, { briefing: 8 })
  const m = p.create(uid, { note: 'Check in', when: '2026-12-31T15:00', phone: false })
  advance(Date.parse('2026-12-31T13:01Z') - p.clock())
  let caught = false
  await mornings(p, {
    status: () => ({ connected: true }),
    briefing: async (u, card, nonce, ok) => {
      assert.equal(ok(), true)
      p.change(uid, { id: m.id, version: m.version, action: 'cancel' })
      try {
        caught = !ok()
      } catch {
        caught = true
      }
      return false
    },
  })
  assert.equal(caught, true)
})

function morningCohort(t, count) {
  const { p, advance } = clockRig(t)
  const users = []
  for (let n = 0; n < count; n++) {
    const uid = p.enter(String(230000000000000001n + BigInt(n)), true)
    p.preferences(uid, { zone: 'America/Toronto', briefing: 8 })
    const note = 'Library trip ' + n + '.'
    p.create(uid, { note, when: '2026-12-31T10:00', phone: false })
    users.push(uid)
  }
  advance(Date.parse('2026-12-31T13:00:02Z') - p.clock())
  return { p, advance, users }
}
test('Two briefing workers bound concurrency and leave cleanup and urgent reminders independent', async (t) => {
  const { p, advance, users } = morningCohort(t, 40)
  const gate = Promise.withResolvers(),
    slow = Promise.withResolvers()
  const sent = new Set()
  let busy = 0,
    peak = 0,
    due = 0
  const worker = scheduler(
    p,
    {
      status: () => ({ connected: true }),
      clean: async () => gate.promise,
      dm: async () => {
        due++
        return 'sent'
      },
      briefing: async (uid, body, nonce, valid) => {
        peak = Math.max(peak, ++busy)
        if (uid === users[0]) await slow.promise
        assert.equal(valid(), true)
        assert.equal(sent.has(uid), false)
        assert.ok(body.embeds[0].description.includes('Library trip ' + users.indexOf(uid) + '.'))
        sent.add(uid)
        busy--
        return true
      },
    },
    {},
  )
  const cleaning = worker.sweep()
  const initial = worker.tick()
  await worker.tick()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(sent.size, 6)
  assert.equal(peak, 2)
  p.create(users[12], { note: 'Urgent', when: '1m', phone: false })
  advance(60_000)
  await worker.tick()
  assert.equal(due, 1)
  assert.equal(sent.size, 12)
  slow.resolve()
  gate.resolve()
  await Promise.all([initial, cleaning])
  for (let i = 0; i < 3; i++) {
    advance(1500)
    await worker.tick()
  }
  assert.equal(sent.size, 40)
  assert.equal(
    p.one("SELECT count(*) n FROM delivery_log WHERE kind='briefing' AND state!='sent'").n,
    0,
  )
  await worker.stop()
})
test('An hour change during another briefing is honored without duplicate or early delivery', async (t) => {
  const { p, advance, users } = morningCohort(t, 4)
  const seen = []
  const discord = {
    status: () => ({ connected: true }),
    briefing: async (uid, body, nonce, valid) => {
      if (uid === users[0]) {
        p.preferences(users[1], { briefing: 9 })
        p.preferences(users[2], { briefing: null })
      }
      if (valid()) seen.push(uid)
      return true
    },
  }
  await mornings(p, discord)
  assert.deepEqual(seen, [users[0], users[3]])
  advance(3600_000)
  await Promise.all([mornings(p, discord), mornings(p, discord)])
  assert.deepEqual(seen, [users[0], users[3], users[1]])
})
test('Shutdown finishes claimed briefings and leaves unclaimed users for the next worker', async (t) => {
  const { p, users } = morningCohort(t, 9)
  const barrier = Promise.withResolvers()
  const seen = []
  const discord = {
    status: () => ({ connected: true }),
    briefing: async (uid, body, nonce, valid) => {
      await barrier.promise
      if (valid()) seen.push(uid)
      return true
    },
  }
  const worker = scheduler(p, discord, {})
  const start = worker.tick()
  const stop = worker.stop()
  barrier.resolve()
  await Promise.all([start, stop])
  assert.equal(seen.length, 2)
  const next = scheduler(p, discord, {})
  await next.tick()
  await next.stop()
  assert.equal(seen.length, users.length)
  assert.equal(new Set(seen).size, users.length)
})
