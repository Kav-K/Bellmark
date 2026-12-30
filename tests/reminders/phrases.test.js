'use strict'

const { parseOneLine } = require('../../src/discord/phrases')
const { parseWhen, snoozeTime } = require('../../src/reminders/time')

const { test } = require('node:test')
const assert = require('node:assert/strict')
test('one-line reminders retain the entire schedule and future snoozes never move back in time', () => {
  const now = Date.parse('2026-12-30T15:30:00Z'),
    z = 'America/Toronto'
  for (const when of [
    'every weekday at 9am',
    'every month on the 1st at 2pm',
    'every other Friday at 4pm',
    'in 2h30m',
    '3h',
    'next Friday at 4pm',
  ]) {
    assert.deepEqual(parseOneLine('Read draft ' + when), { note: 'Read draft', when })
    assert.ok(parseWhen(when, z, 'once', now).due > now)
  }
  assert.equal(
    parseWhen('every month on the 1st at 2pm', z, 'once', now).due,
    Date.parse('2027-01-01T19:00Z'),
  )
  const due = now + 3600000
  assert.equal(snoozeTime('10 min', z, due, now).due, due + 600000)
  assert.equal(snoozeTime('10 min', z, due, due + 55000).due, due + 655000)
  assert.throws(() => snoozeTime('2026-12-30T10:55', z, due, now))
  assert.throws(() => snoozeTime('every Friday', z, due, now))
})

test('a complete phrase keeps the date, ordinal or cadence when only the trailing clock matches', () => {
  const now = Date.parse('2026-12-30T10:30:00Z')
  for (const [phrase, expected, rule] of [
    ['2 days at noon', '2027-01-01T17:00Z', 'once'],
    ['in a week at 6pm', '2027-01-06T23:00Z', 'once'],
    ['quarter past noon', '2026-12-30T17:15Z', 'once'],
    ['each Friday at 4pm', '2027-01-01T21:00Z', 'weekly'],
    ['the first of every month at 3pm', '2027-01-01T20:00Z', 'monthly'],
    ['on the 31st of each month at 1pm', '2026-12-31T18:00Z', 'monthly'],
    ['every morning at 8am', '2026-12-30T13:00Z', 'daily'],
    ['each evening at 7', '2026-12-31T00:00Z', 'daily'],
    ['in 45 minutes please', '2026-12-30T11:15Z', 'once'],
  ]) {
    const { note, when } = parseOneLine('Check the report ' + phrase)
    assert.equal(note, 'Check the report', phrase)
    const parsed = parseWhen(when, 'America/Toronto', 'once', now)
    assert.equal(parsed.rule, rule, phrase)
    assert.equal(parsed.due, Date.parse(expected), phrase)
    assert.equal(parseWhen(phrase, 'America/Toronto', 'once', now).due, parsed.due)
  }
  assert.deepEqual(parseOneLine('Check the report please'), { note: 'Check the report please' })
})
