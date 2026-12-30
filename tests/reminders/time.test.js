'use strict'

const {
  DT,
  delayMinutes,
  nextAfter,
  parseWhen,
  previewTime,
  zone,
} = require('../../src/reminders/time')

const { test } = require('node:test'),
  assert = require('node:assert/strict')
const start = Date.parse('2026-12-30T15:30:00Z'),
  z = 'America/Toronto'
const at = (phrase, zone = z, origin = start, rule = 'once') =>
  parseWhen(phrase, zone, rule, origin)
const iso = (...a) => new Date(at(...a).due).toISOString().slice(0, 16)
test('natural calendar expressions resolve in the requested zone', () => {
  assert.equal(iso('next Friday at 4pm'), '2027-01-08T21:00')
  assert.equal(iso('next Friday at 4pm', 'Europe/London'), '2027-01-08T16:00')
  assert.equal(iso('next Friday at 4pm', 'Asia/Tokyo'), '2027-01-08T07:00')
  assert.equal(iso('Friday at 4pm'), '2027-01-01T21:00')
  assert.equal(iso('tomorrow'), '2026-12-31T14:00')
  assert.equal(iso('next week'), '2027-01-06T15:30')
  assert.equal(iso('at 3pm'), '2026-12-30T20:00')
  assert.equal(
    DT(at('tomorrow at 1:45 pm', 'America/Vancouver').due, 'America/Vancouver').toFormat(
      'yyyy-MM-dd HH:mm',
    ),
    '2026-12-31 13:45',
  )
  assert.equal(iso('in two days'), '2027-01-01T15:30')
  assert.equal(iso('in 1 week'), '2027-01-06T15:30')
  assert.equal(iso('2027-03-15T09:00'), '2027-03-15T13:00')
  assert.equal(iso('2027-01-06 16:00', 'Asia/Kathmandu'), '2027-01-06T10:15')
  assert.equal(zone('Toronto'), z)
  assert.equal(zone('new york'), 'America/New_York')
})
test('elapsed time is independent of any zone', () => {
  for (const [input, minutes] of [
    ['in two hours', 120],
    ['30m', 30],
    ['in 15 minutes', 15],
    ['half an hour', 30],
    ['in 1h 30m', 90],
    ['1h30m', 90],
    ['2 hours from now', 120],
    ['30 seconds', 0.5],
    ['1.5h', 90],
  ]) {
    assert.equal(delayMinutes(input), minutes, input)
    assert.equal(at(input, null).due, start + minutes * 60000)
  }
  assert.throws(() => at('Friday at 9am', null))
  assert.throws(() => at('in 10m', null, start, 'daily'))
})
test('no silent partial, timezone, past, DST or range acceptance', () => {
  for (const s of [
    'hello',
    'send something tomorrow',
    'today at 1am',
    'last Thursday',
    '2027-03-14T02:30',
    '2027-02-29T11:00',
    'tomorrow at 2pm or 3pm',
    '2020-02-01',
    'next Friday at 4pm PST',
    '10:00-14:00',
    'tomorrow at 29:72',
    'in 0 hours',
    '2050-01-01 10:00',
    'hello today 3pm yay',
  ])
    assert.throws(() => at(s), undefined, s)
  assert.equal(at('2027-11-07T01:30').ambiguous, true)
  assert.equal(iso('2027-11-07T01:30'), '2027-11-07T05:30')
})
test('monthly and yearly schedules return to the original day after clipping', () => {
  const m = at('2027-01-31T08:00', z, start, 'monthly')
  const f = nextAfter(m, m.anchor)
  assert.equal(DT(f, z).day, 28)
  assert.equal(DT(nextAfter(m, f), z).day, 31)
  const y = at('2028-02-29T08:00', z, start, 'yearly')
  assert.equal(DT(nextAfter(y, Date.parse('2031-09-10')), z).day, 29)
})
test('weekday, fortnight and daylight transition schedules preserve the clock', () => {
  let w = at('every Friday at 4pm')
  assert.equal(w.rule, 'weekly')
  assert.equal(iso('every other Friday at 4pm'), iso('Friday at 4pm'))
  let now = at('2027-03-12T09:00', z, start, 'weekdays')
  let due = nextAfter(now, now.due)
  assert.equal(new Date(due).toISOString(), '2027-03-15T13:00:00.000Z')
  assert.equal(DT(nextAfter(w, Date.parse('2027-03-16')), z).hour, 16)
  let r = at('2027-03-13T02:30', z, start, 'daily')
  let gap = nextAfter(r, r.due)
  assert.equal(DT(gap, z).hour, 3)
  assert.equal(DT(nextAfter(r, gap), z).hour, 2)
  assert.equal(at('every weekday at 9am').rule, 'weekdays')
  assert.equal(at('every other friday at 4pm').rule, 'biweekly')
  assert.throws(() => at('every friday at 4pm', z, start, 'daily'))
})

test('a typed repeat overrides the picker and the returned schedule can be saved as displayed', () => {
  for (const [phrase, selected, expected] of [
    ['every weekday at 9am', 'once', 'weekdays'],
    ['every other Friday at 4pm', 'daily', 'biweekly'],
    ['every month on the 31st at 3pm', 'weekly', 'monthly'],
    ['every hour', 'once', 'hourly'],
  ]) {
    const seen = previewTime(phrase, z, selected, start)
    assert.ok(seen.fromPhrase)
    assert.equal(seen.rule, expected)
    assert.equal(at(phrase, z, start, seen.rule).due, seen.due)
    const once = previewTime(DT(seen.due, z).toFormat("yyyy-MM-dd'T'HH:mm:ss"), z, 'once', start)
    assert.equal(once.rule, 'once')
    assert.equal(once.due, seen.due)
    assert.equal(once.fromPhrase, false)
  }
  assert.equal(previewTime('tomorrow at 9am', z, 'weekly', start).rule, 'weekly')
  assert.equal(previewTime('tomorrow at 9am', z, 'once', start).rule, 'once')
})
