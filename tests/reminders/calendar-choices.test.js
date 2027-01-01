'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { clockRig, pick, option } = require('../support/time')
const { eligible } = require('../../src/assistant/access')
const { preview } = require('../../src/reminders/interpretation')
const { parseWhen } = require('../../src/reminders/time')

const now = Date.parse('2026-12-30T20:52:00Z')
const zone = 'America/Toronto'
test('The calendar and private command confirm a converted clock without changing the saved zone', (t) => {
  for (const [input, exact, region] of [
    ['tomorrow at 10 AM Pacific', '2026-12-31T13:00:00', 'Los Angeles'],
    ['tomorrow at 10 am California time', '2026-12-31T13:00:00', 'Los Angeles'],
    ['tomorrow at 10 AM PT', '2026-12-31T13:00:00', 'Los Angeles'],
    ['tomorrow 9am London time', '2026-12-31T04:00:00', 'London'],
    ['at 3 PM tomorrow in Tokyo', '2026-12-31T01:00:00', 'Tokyo'],
    ['tomorrow at noon Europe/Paris', '2026-12-31T06:00:00', 'Paris'],
    ['tomorrow at 11 pm Pacific', '2027-01-01T02:00:00', 'Los Angeles'],
    ['tomorrow at 1am in Tokyo', '2026-12-30T11:00:00', 'Tokyo'],
  ]) {
    const { slash, p, uid, calls, press } = clockRig(t)
    if (exact < '2026-12-30T15:52:15') {
      assert.throws(() => preview(input, zone, 'once', now), /future|passed/)
      assert.equal(pick(slash(input)), undefined)
    } else {
      const original = preview(input, zone, 'once', now, null, true)
      assert.equal(original.exact, exact, input)
      assert.ok(original.hint.includes(region))
      assert.equal(original.zone, zone)
      const card = slash(input, { phone: false })
      assert.equal(card.data.flags, 64)
      assert.equal(p.list(uid).length, 0)
      assert.ok(card.data.embeds[0].fields[0].value.includes(region))
      assert.ok(option(card, 'retry'))
      const choice = pick(card)
      assert.ok(choice)
      assert.match(press(choice).data.content, /Scheduled/)
      assert.equal(p.list(uid)[0].exact, exact)
      assert.equal(p.list(uid)[0].due, original.due)
      assert.equal(p.member(uid).zone, zone)
      assert.match(press(choice).data.content, /expired/)
    }
    assert.equal(calls.length, 0)
    assert.equal(eligible(input), false)
  }
})
test('Zone conversion uses offsets on the requested date and rejects missing or ambiguous source hours', () => {
  assert.equal(
    preview('March 19, 2027 at 9am in London', zone, 'once', now).exact,
    '2027-03-19T05:00:00',
  )
  assert.equal(
    preview('April 4, 2027 at 9am in London', zone, 'once', now).exact,
    '2027-04-04T04:00:00',
  )
  for (const input of [
    'March 14, 2027 at 2:30am Pacific',
    'November 7, 2027 at 1:30am Pacific',
    'every Monday at 10 AM Pacific',
    'tomorrow at 11 in Tokyo',
    'tomorrow at 10am in Atlantis',
    'tomorrow at 2pm America/Nowhere',
  ])
    assert.throws(() => preview(input, zone, 'once', now), undefined, input)
})
test('Relative business days, holiday offsets and reverse ordinals resolve without a provider', () => {
  for (const [value, target] of [
    ['three weekdays from now at 9 in the morning', '2027-01-04T09:00'],
    ['the Monday following New Year’s Day at 10:15 AM', '2027-01-04T10:15'],
    ['on the second to last Friday of January at noon', '2027-01-22T12:00'],
    ['second-to-last business day of February 2027 at 11am', '2027-02-25T11:00'],
    ['penultimate day of February 2028 at noon', '2028-02-28T12:00'],
    ['tmro @ noon', '2026-12-31T12:00'],
  ])
    assert.equal(preview(value, zone, 'once', now).exact.slice(0, 16), target, value)
  assert.ok(eligible('a quarter of an hour before noon on the first Monday in January'))
  assert.throws(() => parseWhen('next Friday at 4pm PST', zone, 'once', now))
})
test('Monthly ordinals and weekday groups show an exact schedule and never degrade to simpler repeats', async (t) => {
  for (const value of [
    'on the last Friday of every month at 5pm',
    'every Tuesday and Thursday at 3pm',
    'monthly on the last business day at 6pm',
  ]) {
    const { slash, press, calls, p, uid } = clockRig(t)
    let r = slash(value)
    if (r.data.components && option(r, 'assist')) r = press(option(r, 'assist'))
    if (r.finish) r = await r.finish()
    assert.match(r.data.content, /Repeat schedule/, value)
    assert.ok(pick(r))
    assert.equal(calls.length, 0)
    assert.deepEqual(p.list(uid), [])
    press(pick(r))
    const [saved] = p.list(uid)
    assert.ok(saved.next > saved.due)
    assert.match(saved.repeatLabel, /Last Fri|Last business day|Tue, Thu/)
  }
})
