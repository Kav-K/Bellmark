'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { nextAfter, parseWhen, DT, repeatLabel } = require('../../src/reminders/time')
const { preview } = require('../../src/reminders/interpretation')
const { unpack, pack } = require('../../src/reminders/recurrence')
const { parseOneLine } = require('../../src/discord/phrases')
const { confirmedSeries } = require('../../src/assistant/recurring')
const { prompt, extract } = require('../../src/assistant/request')
const { MODEL } = require('../../src/assistant/policy')
const { clockRig, pick } = require('../support/time')
const { planner } = require('../../src/reminders/planner')
const { randomBytes } = require('node:crypto')
const { DAY, HOUR } = require('../../src/shared/constants')
const zone = 'America/Toronto',
  now = Date.parse('2027-01-01T16:05:00.013Z')
const fmt = (t) => (t === null ? null : DT(t, zone).toFormat('yyyy-MM-dd HH:mm'))
const at = (phrase, ms = now) => preview(phrase, zone, 'once', ms)
function sequence(phrase, length = 3, ms) {
  const m = at(phrase, ms)
  assert.equal(pack(unpack(m.rule)), m.rule)
  const dates = []
  let t = m.due
  for (let i = 0; i < length; i++) {
    dates.push(fmt(t))
    if (t === null) break
    const after = nextAfter(m, t)
    assert.ok(after === null || after > t)
    t = after
  }
  return dates
}
test('weekend windows and second-last ordinal cannot be broadened by an AI guess', () => {
  const window = 'every three hours between 09:00 and 18:00 on the weekend'
  assert.deepEqual(sequence(window, 5), [
    '2027-01-02 09:00',
    '2027-01-02 12:00',
    '2027-01-02 15:00',
    '2027-01-02 18:00',
    '2027-01-03 09:00',
  ])
  assert.equal(confirmedSeries(window, 'every 3 hours between 09:00 and 18:00', zone, now), null)
  assert.equal(
    confirmedSeries(
      'every penultimate business day',
      'last business day of every month at 17:00',
      zone,
      now,
    ),
    null,
  )
  assert.equal(
    confirmedSeries(
      'first and third Monday of each month',
      'every third Monday at 09:00',
      zone,
      now,
    ),
    null,
  )
})
test('several monthly positions share one series, including overlap and skipped fifths', () => {
  const text = 'on the first and the third Monday of each month at 8am'
  const normalized = 'every 1st and 3rd Monday at 08:00'
  assert.deepEqual(sequence(text, 4), [
    '2027-01-04 08:00',
    '2027-01-18 08:00',
    '2027-02-01 08:00',
    '2027-02-15 08:00',
  ])
  assert.equal(at(text).rule, confirmedSeries(text, normalized, zone, now).rule)
  assert.equal(repeatLabel(at(text).rule), 'First and third Mon of each month')
  assert.equal(confirmedSeries(text, 'every first and fourth Monday at 08:00', zone, now), null)
  assert.equal(confirmedSeries('every third Monday', normalized, zone, now), null)
  assert.deepEqual(sequence('every fifth and last Monday at noon'), [
    '2027-01-25 12:00',
    '2027-02-22 12:00',
    '2027-03-29 12:00',
  ])
  assert.deepEqual(
    sequence('the first, third and last business day of every month at 5pm until January 31', 4),
    ['2027-01-01 17:00', '2027-01-05 17:00', '2027-01-29 17:00', null],
  )
  assert.throws(() => unpack('r1.ordinals.16.1.-1.-1.'))
})
test('completion synonyms stay local and plus preserves both weekdays during normalization', () => {
  assert.equal(
    at('every 30 days once I mark it complete at 4pm').rule,
    at('every 30 days after completion at 4pm').rule,
  )
  assert.equal(at('every 30 days after marking the reminder as completed').next, null)
  assert.equal(
    at('every Tuesday plus Thursday at 7:30pm').rule,
    at('every Tuesday and Thursday at 19:30').rule,
  )
  const { advancedIntent } = require('../../src/reminders/patterns')
  assert.equal(
    advancedIntent('every Tuesday plus Thursday at half past seven in the evening'),
    true,
  )
})
test('numeric and prose biweekly clocks match, and bounds allow clock-last English', () => {
  assert.equal(at('every 2 weeks at 1pm').rule, 'biweekly')
  assert.equal(at('every 2 weeks at 1pm').due, at('every two weeks at 1pm').due)
  assert.equal(at('weekdays until March 15 at 3pm').rule, at('weekdays at 3pm until March 15').rule)
  assert.equal(
    at('on the last working day of the month at 5pm').rule,
    at('every last business day at 5pm').rule,
  )
  assert.equal(
    at('every other week on Monday and Friday at 1pm').rule,
    at('every 2 weeks on Monday and Friday at 1pm').rule,
  )
})
test('multi-day anchors also cover fortnightly groups and weeks crossing a year', () => {
  assert.deepEqual(sequence('every Monday, Wednesday and Friday at 7:30am'), [
    '2027-01-04 07:30',
    '2027-01-06 07:30',
    '2027-01-08 07:30',
  ])
  assert.deepEqual(sequence('every 2 weeks on Tuesday and Thursday at noon'), [
    '2027-01-12 12:00',
    '2027-01-14 12:00',
    '2027-01-26 12:00',
  ])
  assert.deepEqual(sequence('weekdays at 3pm until January 4'), [
    '2027-01-01 15:00',
    '2027-01-04 15:00',
    null,
  ])
  assert.deepEqual(sequence('every Monday and Friday at 9am starting 2027-03-12'), [
    '2027-03-12 09:00',
    '2027-03-15 09:00',
    '2027-03-19 09:00',
  ])
  assert.equal(
    parseOneLine('Bring forms every third Friday at 3pm').when,
    'every third Friday at 3pm',
  )
})
test('ordinal and last dates including February, a missing fifth weekday and business day', () => {
  assert.deepEqual(sequence('every third Friday at 9am'), [
    '2027-01-15 09:00',
    '2027-02-19 09:00',
    '2027-03-19 09:00',
  ])
  assert.deepEqual(sequence('last business day of each month at 4pm'), [
    '2027-01-29 16:00',
    '2027-02-26 16:00',
    '2027-03-31 16:00',
  ])
  assert.deepEqual(sequence('every fifth Monday at 4pm'), [
    '2027-03-29 16:00',
    '2027-05-31 16:00',
    '2027-08-30 16:00',
  ])
  assert.deepEqual(
    sequence('every last day of each month at 11am', 2, Date.parse('2028-01-14T00:00:00Z')),
    ['2028-01-31 11:00', '2028-02-29 11:00'],
  )
})
test('window endpoints are inclusive, snoozes do not move them, no duplicate autumn hour', () => {
  const s = 'every 2 hours between 9am and 9pm on weekdays'
  assert.deepEqual(sequence(s, 6), [
    '2027-01-01 13:00',
    '2027-01-01 15:00',
    '2027-01-01 17:00',
    '2027-01-01 19:00',
    '2027-01-01 21:00',
    '2027-01-04 09:00',
  ])
  const window = 'every hour between 12am and 4am'
  assert.deepEqual(sequence(window, 4, Date.parse('2027-03-14T04:59:00Z')), [
    '2027-03-14 00:00',
    '2027-03-14 01:00',
    '2027-03-14 03:00',
    '2027-03-14 04:00',
  ])
  assert.deepEqual(sequence(window, 4, Date.parse('2027-11-07T03:59:00Z')), [
    '2027-11-07 00:00',
    '2027-11-07 01:00',
    '2027-11-07 02:00',
    '2027-11-07 03:00',
  ])
  assert.throws(() => at('every 3 minutes between 9am and 7pm'))
  assert.throws(() => at('every 2 hours between 9pm and 9am'))
  assert.throws(() => at('weekdays at noon until 2026-12-31'))
  assert.throws(() => unpack('r1.weeks.0.135.-1.-1.'))
  assert.throws(() => unpack('r1.weeks.2.155.-1.-1.'))
  assert.throws(() => unpack('r1.month.3.2.-1.-1.2027-02-30'))
})
test('manual preview, exact pinning and labels survive round trip without exposing grammar', () => {
  for (const input of [
    'every Monday and Thursday at noon',
    'every 2 hours between 9am and 9pm',
    'every 30 days after I mark it done',
    'weekdays at 5pm until March 15',
    'every 90 minutes',
  ]) {
    const r = at(input)
    const m = parseWhen(r.exact, zone, r.rule, now)
    assert.equal(r.rule, m.rule)
    assert.equal(r.due, m.due)
    assert.doesNotMatch(repeatLabel(r.rule), /r1\.|undefined/)
  }
})
test('completion schedules wait, use actual completion and support undo', (t) => {
  let ref = now
  const p = planner(':memory:', randomBytes(32), () => ref)
  t.after(() => p.db.close())
  const uid = p.enter('110000000000000001', true)
  p.preferences(uid, { zone })
  const item = p.create(uid, {
    when: 'every 30 days after I mark it done',
    phone: false,
    note: 'Replace filter',
  })
  assert.equal(item.next, null)
  ref = item.due + 4 * DAY + HOUR
  p.advance()
  const done = p.change(uid, { id: item.id, version: 1, action: 'done' })
  assert.equal(done.due, ref + 30 * DAY)
  const [undo] = p.undo(uid, { id: item.id, version: 2 })
  assert.equal(undo.due, item.due)
  assert.equal(undo.next, null)
})
test('last date survives an outage, completion closes cleanly and can be undone', (t) => {
  let ref = now
  const p = planner(':memory:', randomBytes(32), () => ref)
  t.after(() => p.db.close())
  const uid = p.enter('110000000000000001', true)
  p.preferences(uid, { zone })
  const m = p.create(uid, { when: 'weekdays at 5pm until January 15', phone: false, note: 'Check' })
  ref = Date.parse('2027-01-16T16:00Z')
  p.advance()
  const last = p.list(uid)[0]
  assert.equal(fmt(last.due), '2027-01-15 17:00')
  assert.equal(last.next, null)
  assert.equal(p.change(uid, { id: m.id, version: last.version, action: 'done' }), null)
  const [undo] = p.undo(uid, { id: m.id, version: last.version + 1 })
  assert.equal(fmt(undo.due), fmt(last.due))
})
test('LLM normalization uses a dedicated strict schema. A wrong frequency, day or missing end is rejected', async (t) => {
  const phrase = 'every Monday and Wednesday a little after lunch until March 15'
  const pattern = 'every Monday Wednesday at 13:15 until 2027-03-15'
  const request = JSON.parse(prompt({ phrase, clock: 'Wed 2026-12-30 15:52:00' }))
  assert.equal(request.text.format.name, 'bellmark_series')
  assert.equal(request.store, false)
  const fixture = {
    model: MODEL,
    status: 'completed',
    output: [
      {
        type: 'message',
        role: 'assistant',
        content: [
          {
            type: 'output_text',
            text: JSON.stringify({ patterns: [{ pattern, approximate: true }] }),
          },
        ],
      },
    ],
  }
  const rig = clockRig(t, async () => ({
    times: extract(fixture, { series: true }),
    status: 'answer',
  }))
  const response = await rig.slash(phrase).finish()
  assert.ok(pick(response))
  assert.equal(rig.p.list(rig.uid).length, 0)
  rig.press(pick(response))
  const m = rig.p.list(rig.uid)[0]
  assert.equal(m.repeatLabel, 'Mon, Wed through Mar 15, 2027')
  assert.equal(rig.calls.length, 1)
  for (const bad of [
    'every Monday Wednesday at 13:15',
    'every Monday Friday at 13:15 until 2027-03-15',
    'every Monday Wednesday at 13:15 until 2027-04-15',
  ])
    assert.equal(confirmedSeries(phrase, bad, zone, now), null)
  assert.equal(
    confirmedSeries(
      'every 2 hours between 9am and 9pm',
      'every 3 hours between 9am and 9pm',
      zone,
      now,
    ),
    null,
  )
})
