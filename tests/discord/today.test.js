'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { clockRig } = require('../support/time')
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
