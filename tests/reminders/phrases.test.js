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
