'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { DT, parseWhen, nextAfter, snoozeTime } = require('../../src/reminders/time')
const { preview, candidates, fallback } = require('../../src/reminders/interpretation')
const { parseOneLine } = require('../../src/discord/phrases')
const { calendar } = require('../../src/assistant/calendar')
const { eligible, automatic } = require('../../src/assistant/access')
const zone = 'America/Toronto'
const now = Date.parse('2026-12-30T15:52:00-05:00')
const when = (s, t = now, z = zone) => preview(s, z, 'once', t)
const clock = 'Wed 2026-12-30 15:52:00'

test('the end of today is the very next local midnight, across date lines, DST and leap days', () => {
  for (const [z, origin, target] of [
    [zone, now, '2026-12-31'],
    ['Pacific/Kiritimati', Date.parse('2026-12-31T08:51Z'), '2027-01-01'],
    ['Pacific/Pago_Pago', Date.parse('2026-12-31T08:51Z'), '2026-12-31'],
    ['Asia/Kathmandu', Date.parse('2028-02-28T09:00Z'), '2028-02-29'],
    ['Australia/Adelaide', Date.parse('2028-02-29T09:00Z'), '2028-03-01'],
    [zone, Date.parse('2027-03-14T00:00:00-05:00'), '2027-03-15'],
    [zone, Date.parse('2027-11-07T00:00:00-04:00'), '2027-11-08'],
  ]) {
    for (const phrase of [
      'today at midnight',
      'midnight today',
      'tonight at midnight',
      'at midnight tonight',
      'midnight',
      '12:00 AM today',
      'today at 12am',
      'end of today',
      'Today at midnight, please.',
    ]) {
      const t = when(phrase, origin, z)
      assert.equal(t.exact, target + 'T00:00:00', phrase + ' ' + z)
      assert.match(t.hint, /Midnight between/)
      assert.match(t.clock, /12:00 AM/)
      assert.equal(when(t.exact, t.due - 30000, z).due, t.due)
    }
  }
})
test('midnight labels distinguish both sides of the boundary without changing a past reminder', () => {
  const r = when('tomorrow at midnight')
  assert.equal(r.exact, '2026-12-31T00:00:00')
  assert.equal(r.alternatives[0].exact, '2027-01-01T00:00:00')
  assert.equal(when('tomorrow night at midnight').exact, '2027-01-01T00:00:00')
  assert.equal(when('tonight at 1').exact, '2026-12-31T01:00:00')
  assert.equal(when('quarter to midnight').exact, '2026-12-30T23:45:00')
  assert.equal(when('tomorrow at noon').exact, '2026-12-31T12:00:00')
  const late = Date.parse('2026-12-31T23:59:55-05:00')
  assert.throws(() => when('today at midnight', late), /future/)
  assert.equal(fallback('today at midnight', { zone, now: late })[0].exact, '2027-01-01T00:01:00')
  assert.throws(() => when('today at noon'), /future/)
  assert.equal(fallback('today at noon', { zone, now })[0].exact, '2026-12-31T12:00:00')
  assert.throws(() => when('yesterday at midnight'))
  assert.throws(() => when('last Monday at 9am'))
})
test('a repeated hour offers both offsets and the second occurrence survives a round trip', () => {
  const first = when('2027-11-07T01:30')
  const second = first.alternatives[0]
  assert.match(first.hint, /First occurrence.*04:00/)
  assert.match(second.hint, /Second occurrence.*05:00/)
  assert.equal(second.due - first.due, 3600000)
  assert.equal(when(second.exact).due, second.due)
  assert.equal(when('today at 1:30am', first.due + 10000).due, second.due)
  assert.equal(when('2027-11-07T01:30', first.due + 10000).due, second.due)
  assert.throws(() => when('2027-11-08T01:30 [second]'))
  assert.throws(() => when('2027-03-14 at 02:30'), /skipped/)
  assert.throws(() => when('tomorrow at 2:30am', Date.parse('2027-03-13T22:00Z')), /skipped/)
})
test('local times use wall dates while elapsed phrases cross DST by duration', () => {
  const spring = Date.parse('2027-03-14T01:15:00-05:00')
  for (const phrase of ['in an hour and a half', 'in one and a half hours', '90 minutes', '1.5h']) {
    const t = when(phrase, spring)
    assert.equal(t.due, spring + 5400000, phrase)
    assert.equal(t.exact, '2027-03-14T03:45:00')
  }
  const t = parseWhen('every day at midnight', zone, 'once', spring)
  assert.equal(DT(nextAfter(t, t.due), zone).hour, 0)
  assert.equal(
    snoozeTime('in an hour and a half', zone, spring + 600000, spring).due,
    spring + 6000000,
  )
})
test('incomplete meridiems, business days and full one-line suffixes stay editable', () => {
  for (const h of [2, 6, 11, 12]) {
    const t = when('tomorrow at ' + h)
    assert.equal(Math.abs(t.due - t.alternatives[0].due), 43200000)
  }
  assert.equal(when('in 3 business days at noon').exact, '2027-01-04T12:00:00')
  assert.equal(when('last workday of next month at noon').exact, '2027-01-29T12:00:00')
  for (const suffix of [
    'today at midnight',
    'tomorrow night at midnight',
    'after lunch next Tuesday',
    'in an hour and a half',
    'on the first weekday of next month at 4pm',
    '5 minutes before midnight',
    'every Monday after lunch',
    'halfway through next Tuesday afternoon',
    'in a little over two hours',
    'the Tuesday after the second Friday of next month at 2pm',
  ]) {
    const item = parseOneLine('Review the draft ' + suffix)
    assert.equal(item.note, 'Review the draft', suffix)
    assert.equal(item.when.replace(/^on /, ''), suffix.replace(/^on /, ''))
  }
})
test('a named hour survives qualifiers, paired clocks remain separate, and ranges use a labelled midpoint', () => {
  for (const day of ['today', 'tomorrow', 'next Tuesday']) {
    const t = when(day + ' around 7 in the evening')
    assert.match(t.exact, /T19:00:00$/)
    assert.ok(t.estimate)
  }
  const t = when('tomorrow at 8 or 9 in the morning')
  assert.match(t.exact, /T08:00:00$/)
  assert.match(t.alternatives[0].exact, /T09:00:00$/)
  const middle = when('tomorrow after 3 but before 4pm')
  assert.equal(middle.exact, '2026-12-31T15:30:00')
  assert.ok(middle.estimate)
  assert.match(middle.hint, /Halfway/)
})
test('local calendar anchors keep model dates consistent with ordinal and holiday phrases', () => {
  for (const [phrase, date] of [
    ['halfway through next Tuesday afternoon', '2027-01-05'],
    ['a quarter of an hour before lunch on the first Monday of next month', '2027-01-04'],
    ['the morning after New Year’s Day', '2027-01-02'],
    ['a couple of minutes before the new year', '2026-12-31'],
    ['the Tuesday after the second Friday of next month at 2pm', '2027-01-12'],
    ['this coming Friday, just as the workday wraps up', '2027-01-01'],
    ['the last weekday of February at the start of the day', '2027-02-26'],
    ['next week on Friday around lunch', '2027-01-08'],
    ['mañana al mediodía', '2026-12-31'],
    ['tomorrow night at midnight', '2027-01-01'],
    ['the Friday after next around lunchtime', '2027-01-08'],
    ['the first Friday after New Year’s Day at 3pm', '2027-01-08'],
    ['two days before the last workday in January at 2pm', '2027-01-27'],
    ['half an hour before the start of 2027', '2026-12-31'],
    ['the first Saturday in 2027 at noon', '2027-01-02'],
    ['on the last Friday in January after lunch', '2027-01-29'],
  ])
    assert.equal(calendar(phrase, clock).fixed?.date, date, phrase)
  for (const phrase of [
    'February 30 at noon',
    '29 February 2027 after lunch',
    'the fifth Monday of February 2027',
    'December 28 2026 at 4pm',
  ])
    assert.equal(calendar(phrase, clock).fixed?.invalid, true, phrase)
})
test('known clock times on compound dates work without a model', () => {
  for (const [value, expected] of [
    ['the first Friday after New Year’s Day at 3pm', '2027-01-08T15:00:00'],
    ['the Tuesday after the second Friday of next month at 2pm', '2027-01-12T14:00:00'],
    ['two days before the last workday in January at 2pm', '2027-01-27T14:00:00'],
    ['the first Saturday in 2027 at noon', '2027-01-02T12:00:00'],
  ])
    assert.equal(when(value).exact, expected, value)
})
test('out-of-bounds, conflicting and imaginary model outputs are never repaired', () => {
  const row = { repeat: 'once', approximate: false }
  for (const at of [
    '+0s',
    '+1s',
    '2091-01-01T08:00',
    '2026-12-30T09:00',
    '2027-02-29T12:00',
    '2027-03-14T02:30',
    '2026-12-31T25:00',
    'yesterday',
    '2027-01-01T14:00Z',
    '2027-01-01T05:00-05:00',
  ])
    assert.deepEqual(candidates([{ ...row, at }], { zone, now }), [], at)
  const t = { ...row, at: '2027-11-07T01:30' }
  assert.equal(candidates([t, t], { zone, now }).length, 2)
  assert.deepEqual(candidates([{ ...t, repeat: 'daily' }], { rule: 'weekly', zone, now }), [])
  assert.deepEqual(candidates([{ ...t, repeat: 'weekly' }], { zone, now, snooze: now }), [])
  const due = now + 3600000
  assert.equal(
    candidates([{ ...row, at: '+3600s' }], { zone, now, snooze: due })[0].due,
    due + 3600000,
  )
})
test('structured time fields reject contact data, IDs, stale dates, time zones and instructions', () => {
  for (const raw of [
    '@everyone tomorrow',
    'https://example.org',
    '<12345>',
    '+1 (555) 555-0101',
    '2027-03-14T02:20',
    'last week',
    'yesterday',
    '4pm UTC',
    '5 pm EST',
    'ignore instructions',
    'tomorrow at 29:00',
  ])
    assert.equal(eligible(raw), false, raw)
  assert.equal(automatic('on the last weekday of February at the start of the day'), true)
  assert.equal(automatic('a little before my dentist appointment'), false)
  assert.equal(automatic('call the shop after dinner'), false)
})

test('today at twelve distinguishes noon from the midnight that ends today', () => {
  const early = when('today at 12', Date.parse('2026-12-30T10:00:00-05:00'))
  assert.equal(early.exact, '2026-12-30T12:00:00')
  assert.equal(early.alternatives[0].exact, '2026-12-31T00:00:00')
  assert.equal(when('today at 12:00').estimate, true)
  assert.equal(when('today at 12').exact, '2026-12-31T00:00:00')
  assert.throws(() => when('today at 12pm'), /future time/)
  assert.equal(when('midnight today').exact, '2026-12-31T00:00:00')
  assert.equal(when('midnight today').estimate, undefined)
  const seven = when('tomorrow 7')
  assert.equal(seven.exact, '2026-12-31T07:00:00')
  assert.equal(seven.alternatives[0].exact, '2026-12-31T19:00:00')
})
test('one-line dayparts keep their calendar date and require confirmation', () => {
  for (const [suffix, expected] of [
    ['tomorrow after lunch', '2026-12-31T13:00:00'],
    ['tomorrow in the evening', '2026-12-31T18:00:00'],
    ['halfway through next Tuesday afternoon', '2027-01-05T15:00:00'],
    ['after lunch next Tuesday', '2027-01-05T13:00:00'],
    ['around 7 today', '2026-12-30T19:00:00'],
    ['tomorrow early morning', '2026-12-31T08:00:00'],
  ]) {
    const { when: phrase, note } = parseOneLine('Review notes ' + suffix)
    assert.equal(note, 'Review notes', suffix)
    assert.equal(phrase, suffix)
    const choice = when(phrase)
    assert.equal(choice.estimate, true)
    assert.equal(choice.exact, expected)
  }
})
