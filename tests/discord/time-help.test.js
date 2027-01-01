'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const {
  other,
  clockRig,
  limits,
  phrase,
  answer,
  controls,
  pick,
  option,
} = require('../support/time')
const { messenger } = require('../../src/discord/messages')
const { MIN } = require('../../src/shared/constants')

test('the repeat rule and last date fit in mobile suggestions without changing the submitted time', (t) => {
  const { dispatch, calls } = clockRig(t)
  const value = 'every Monday Wednesday Friday at 2pm until January 20'
  const [choice] = dispatch(4, {
    name: 'remind',
    options: [{ name: 'when', value, focused: true }],
  }).data.choices
  assert.match(choice.name, /^Mon, Wed, Fri through Jan 20, 2027 .*2:00 PM EST$/)
  assert.ok(choice.name.length <= 100)
  assert.equal(choice.value, value)
  assert.equal(calls.length, 0)
})
test('mobile autocomplete and /remind show a private, editable, correctly dated midnight without AI', (t) => {
  const { dispatch, slash, p, uid, calls, press } = clockRig(t)
  for (const value of ['today at midnight', phrase]) {
    const r = dispatch(4, { name: 'remind', options: [{ name: 'when', value, focused: true }] })
    assert.equal(r.type, 8)
    assert.ok(r.data.choices.length)
    assert.ok(r.data.choices.every((c) => c.name.length <= 100))
    if (value !== phrase) assert.match(r.data.choices[0].name, /Dec 31.*12:00 AM/)
  }
  const r = slash('today at midnight')
  assert.equal(r.data.flags, 64)
  assert.match(r.data.content, /Thursday, December 31, 2026/)
  assert.match(r.data.content, /12:00 AM EST/)
  assert.match(r.data.content, /Midnight between Wed, Dec 30 and Thu, Dec 31/)
  assert.equal(press(option(r, 'move')).type, 9)
  assert.equal(p.list(uid)[0].due, Date.parse('2026-12-31T05:00Z'))
  assert.equal(calls.length, 0)
})
test('a deferred response cannot schedule, change delivery, or disclose the note and account', async (t) => {
  const { slash, p, uid, calls, press } = clockRig(t)
  const ack = slash(phrase, { important: true, phone: false, escalate: false })
  assert.equal(ack.type, 5)
  assert.deepEqual(ack.data, { flags: 64 })
  assert.equal(calls.length, 0)
  const r = await ack.finish()
  assert.equal(r.data.flags, 64)
  assert.match(r.data.content, /OpenAI/)
  assert.deepEqual(calls, [{ limits, time: { phrase, clock: 'Wed 2026-12-30 15:52:00' } }])
  assert.equal(r.data.embeds[0].fields[0].name, 'Tuesday, January 5, 2027')
  assert.match(r.data.embeds[0].fields[0].value, /3:00 PM EST/)
  assert.equal(p.list(uid).length, 0)
  assert.equal(p.one('SELECT count(*) n FROM queue').n, 0)
  assert.ok(controls(r).every((c) => c.label.length <= 80))
  assert.match(press(pick(r), other).data.content, /expired/)
  assert.equal(p.list(uid).length, 0)
  const saved = press(pick(r))
  assert.match(saved.data.content, /Scheduled/)
  const [item] = p.list(uid)
  assert.equal(item.note, 'Private sample')
  assert.equal(item.phone, false)
  assert.equal(item.important, true)
  assert.deepEqual(Object.keys(item.state), ['dm'])
  assert.match(press(pick(r)).data.content, /expired/)
  assert.equal(p.list(uid).length, 1)
  assert.equal(p.summary().maxTimeRequests, 1)
})
test('a message reminder strips source content and metadata before AI and preserves its jump link', async (t) => {
  const { dispatch, form, calls, p, press, uid } = clockRig(t)
  const m = dispatch(2, {
    name: 'Remind me',
    type: 3,
    target_id: '440000000000000004',
    resolved: { messages: { private: 'do not copy' } },
  })
  const card = await form(m.data.custom_id, { when: phrase, note: 'Private comment' }).finish()
  assert.deepEqual(Object.keys(calls[0].time).sort(), ['clock', 'phrase'])
  assert.equal(calls[0].time.phrase, phrase)
  assert.doesNotMatch(JSON.stringify(calls), /do not copy|Private comment|3300000|4400000|discord/)
  assert.equal(p.list(uid).length, 0)
  press(pick(card))
  const item = p.list(uid)[0]
  assert.match(item.jump, /330000000000000003\/440000000000000004/)
  assert.equal(item.note, 'Private comment')
})
test('one-line commands, personal wording and manual-only settings show the time before a request', async (t) => {
  const { slash, p, uid, calls, press, dispatch, cmd } = clockRig(t)
  const raw = dispatch(2, cmd({ thing: 'Review proofs a little after lunch next Tuesday' }))
  assert.match(raw.data.content, /after lunch next Tuesday/)
  assert.doesNotMatch(raw.data.content, /Review proofs/)
  assert.ok(option(raw, 'assist'))
  const free = slash('a little after my flight next Tuesday')
  assert.ok(option(free, 'assist'))
  p.preferences(uid, { timeHelp: false })
  const r = slash()
  assert.equal(calls.length, 0)
  assert.ok(option(r, 'assist'))
  assert.ok(pick(await press(option(r, 'assist')).finish()))
  assert.equal(calls.length, 1)
  assert.match(press(option(r, 'assist')).data.content, /expired/)
  const blocked = slash('meet at https://example.org at 4pm')
  assert.equal(option(blocked, 'assist'), undefined)
  assert.equal(calls.length, 1)
})
test('a stale, discarded, expired or cross-zone choice never creates a reminder', async (t) => {
  const { slash, p, uid, press, advance } = clockRig(t)
  const a = await slash().finish()
  assert.match(press(option(a, 'discard')).data.content, /discarded/)
  assert.match(press(pick(a)).data.content, /expired/)
  const b = await slash().finish()
  advance(21 * MIN)
  assert.match(press(pick(b)).data.content, /expired/)
  const c = await slash().finish()
  p.preferences(uid, { zone: 'Asia/Tokyo' })
  assert.match(press(pick(c)).data.content, /zone changed/)
  assert.equal(p.list(uid).length, 0)
})
test('repeated hours expose exact choices and the later button commits its actual offset', (t) => {
  const { slash, p, uid, calls, press } = clockRig(t)
  const r = slash('2027-11-07T01:30')
  const fields = r.data.embeds[0].fields
  assert.match(fields[0].value, /First occurrence/)
  assert.match(fields[1].value, /Second occurrence/)
  const b = press(pick(r, 1))
  assert.match(b.data.content, /Second occurrence/)
  assert.equal(p.list(uid)[0].due, Date.parse('2027-11-07T06:30Z'))
  assert.equal(calls.length, 0)
})
test('snooze and reschedule suggestions leave the existing item untouched until a choice', async (t) => {
  const { slash, p, uid, form, press } = clockRig(t, async ({ time }) =>
    time.phrase === phrase ? answer() : answer('2027-01-06T15:00'),
  )
  slash('in 1h', { repeat: 'daily', phone: false })
  const first = p.list(uid)[0]
  const nap = press('snooze:' + first.id + ':' + first.version)
  const r = await form(nap.data.custom_id, { when: phrase }).finish()
  assert.equal(p.list(uid)[0].due, first.due)
  assert.match(press(pick(r)).data.content, /Snoozed/)
  const second = p.list(uid)[0]
  assert.equal(second.rule, 'daily')
  assert.equal(second.exact, '2027-01-05T15:00:00')
  const change = press('move:' + second.id + ':' + second.version)
  const moved = await form(change.data.custom_id, {
    when: 'a little after lunch next Wednesday',
    note: 'Revised title',
    repeat: 'weekly',
  }).finish()
  assert.equal(p.list(uid)[0].version, second.version)
  assert.match(press(pick(moved)).data.content, /Rescheduled/)
  const [final] = p.list(uid)
  assert.equal(final.exact, '2027-01-06T15:00:00')
  assert.equal(final.note, 'Revised title')
  assert.equal(final.rule, 'weekly')
  assert.equal(final.phone, false)
  assert.equal(final.id, first.id)
})
test('a missing context, an unrelated date or cadence and a failed request all preserve a draft', async (t) => {
  let next
  const { slash, p, uid } = clockRig(t, async () => next)
  for (next of [
    answer('2027-01-08T10:00'),
    answer(undefined, 'daily'),
    { status: 'empty', times: [] },
    { status: 'unavailable', times: [] },
  ]) {
    const r = await slash().finish()
    assert.equal(pick(r), undefined)
    assert.ok(option(r, 'retry'))
    assert.equal(p.list(uid).length, 0)
  }
})
test('Discord must acknowledge the ephemeral callback before the provider can be used', async (t) => {
  const { interaction, cmd, calls, p, key } = clockRig(t)
  const events = []
  let fail = true
  const bot = messenger(
    p,
    {
      post: async (path, { body, auth }) => {
        assert.equal(auth, false)
        events.push(['ack', body, calls.length])
        if (fail) throw Error('Mock Discord failure')
      },
      patch: async (path, { body }) => {
        assert.match(path, /messages\/@original$/)
        events.push(['answer', body, calls.length])
      },
    },
    key,
  )
  const event = () => interaction(2, cmd({ thing: 'Example', when: phrase }))
  await bot.dispatch(event())
  assert.equal(calls.length, 0)
  fail = false
  const i = event()
  await bot.dispatch(i)
  await bot.dispatch(i)
  assert.equal(calls.length, 1)
  assert.deepEqual(events[1], ['ack', { type: 5, data: { flags: 64 } }, 0])
  assert.equal(events.length, 3)
  assert.equal(events[2][2], 1)
  assert.deepEqual(events[2][1].allowed_mentions.parse, [])
  assert.equal(events[2][1].embeds.length, 1)
})

test('both spoken clock choices are actionable and a range requires a decision', (t) => {
  const { slash, press, p, uid, calls } = clockRig(t)
  const two = slash('tomorrow at 8 or 9 in the morning')
  assert.equal(two.data.embeds[0].fields.length, 2)
  assert.match(press(pick(two, 1)).data.content, /9:00 AM/)
  const range = slash('tomorrow after 3 but before 4pm')
  assert.match(range.data.embeds[0].fields[0].value, /3:30 PM/)
  assert.equal(p.list(uid).length, 1)
  const soft = slash('tomorrow around 7 in the evening')
  assert.match(press(pick(soft)).data.content, /7:00 PM/)
  assert.equal(calls.length, 0)
})
test('AI may not change a repeat frequency or invent a bounded series', async (t) => {
  const { slash, press, calls, p, uid } = clockRig(t, async () => answer(undefined, 'daily'))
  const wrong = await slash('every other Tuesday around late afternoon').finish()
  assert.equal(pick(wrong), undefined)
  const bounded = await slash('every 17 minutes for the next two days').finish()
  assert.match(bounded.data.content, /repeat pattern/)
  assert.equal(calls.length, 1)
  assert.equal(p.list(uid).length, 0)
  assert.equal(press(option(bounded, 'retry')).type, 9)
})
test('a personal AI limit and opt-out leave local reminders working, and expire with the account', async (t) => {
  const { slash, p, uid, calls, advance } = clockRig(t)
  p.setLimits({ rev: 2, limits: { ...p.policy().limits, ai: 1 } }, 'monitor')
  await slash().finish()
  assert.equal(calls.length, 1)
  assert.match((await slash().finish()).data.content, /later/)
  assert.equal(calls.length, 1)
  assert.match(slash('today at midnight').data.content, /Scheduled/)
  advance(24 * 60 * MIN + 1)
  await slash().finish()
  assert.equal(calls.length, 2)
  p.preferences(uid, { timeHelp: false })
  p.purge(uid)
  assert.equal(p.one('SELECT count(*) n FROM manual_time_help').n, 0)
  assert.equal(p.one('SELECT count(*) n FROM drafts').n, 0)
})
test('a preference change mid-response requires a fresh decision', async (t) => {
  const x = clockRig(t, async () => {
    x.p.preferences(x.uid, { timeHelp: false })
    return answer()
  })
  const response = await x.slash().finish()
  assert.match(response.data.content, /settings changed/)
  assert.equal(pick(response), undefined)
  assert.equal(x.p.list(x.uid).length, 0)
})

test('a date selected in autocomplete cannot roll over when the command arrives late', (t) => {
  const { dispatch, slash, p, uid, calls, advance } = clockRig(t)
  const r = dispatch(4, {
    name: 'remind',
    options: [{ name: 'when', value: 'today at midnight', focused: true }],
  })
  const { value } = r.data.choices[0]
  assert.equal(value, '2026-12-31T00:00:00')
  advance(489 * MIN)
  const response = slash(value)
  assert.equal(response.data.flags, 64)
  assert.match(response.data.content, /future time|past|passed|different time/i)
  assert.equal(p.list(uid).length, 0)
  assert.equal(calls.length, 0)
})
test('shared daypart estimates in Discord remain drafts until selected and use no model', (t) => {
  const { dispatch, p, uid, cmd, calls, press } = clockRig(t)
  const raw = dispatch(2, cmd({ thing: 'Review notes halfway through next Tuesday afternoon' }))
  assert.equal(p.list(uid).length, 0)
  assert.match(raw.data.embeds[0].fields[0].value, /3:00 PM EST/)
  assert.match(press(pick(raw)).data.content, /Scheduled/)
  const [item] = p.list(uid)
  assert.equal(item.note, 'Review notes')
  assert.equal(item.due, Date.parse('2027-01-05T20:00:00Z'))
  assert.equal(calls.length, 0)
})
