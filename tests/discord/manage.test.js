'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { clockRig, option, other, pick } = require('../support/time')
const { mornings, morningItems, digest } = require('../../src/reminders/briefing')
const { matching } = require('../../src/reminders/duplicates')
const { DT } = require('../../src/reminders/time')
const { MIN, DAY } = require('../../src/shared/constants')
const { managementBody, MODEL, plan } = require('../../src/assistant/management')
const { prepare } = require('../../src/discord/manage')
const base = { note: 'Library books', when: '2027-01-01T13:00' }
const action = (action, row, extra = {}) => ({
  action,
  row,
  note: '',
  at: '',
  repeat: 'keep',
  priority: 'keep',
  ...extra,
})
function scenario(t, ...plans) {
  const rig = clockRig(t),
    seen = []
  rig.p.timeClient.manage = async (d) => {
    seen.push(d)
    return { plan: plans.shift() }
  }
  const start = (value = 'move my review') =>
    rig.dispatch(2, { type: 1, name: 'manage', options: [{ name: 'request', value }] })
  const run = async (value) => rig.press(option(start(value), 'mgrrun')).finish()
  return { ...rig, seen, start, run }
}
test('Private management asks, clarifies and previews before a single versioned apply', async (t) => {
  const { p, uid, seen, start, press, form } = scenario(
    t,
    { question: 'Which review?', actions: [] },
    { question: '', actions: [action('edit', 2, { at: '2027-01-08T15:00' })] },
  )
  const src = { guild: '@me', channel: '330000000000000003', message: '320000000000000001' }
  p.create(uid, { ...base, note: 'Book review', phone: true }, src)
  p.create(uid, { note: 'Design review', when: '2027-01-02T15:00' })
  const before = p.list(uid)
  const startCard = start()
  assert.match(startCard.data.content, /OpenAI/)
  assert.equal(seen.length, 0)
  const consent = option(startCard, 'mgrrun')
  assert.ok(consent)
  assert.equal(press(consent, other).finish, undefined)
  const defer = press(consent)
  assert.equal(defer.type, 5)
  assert.equal(defer.data.flags, 64)
  const ask = await defer.finish()
  assert.equal(press(consent).finish, undefined)
  const modal = press(option(ask, 'mgrreply'))
  assert.equal(modal.type, 9)
  const review = await form(modal.data.custom_id, { answer: 'Design, at 3 next Friday' }).finish()
  assert.match(review.data.content, /Review changes/)
  assert.deepEqual(p.list(uid), before)
  assert.deepEqual(seen[1].session.turns, [
    'move my review',
    'Which review?',
    'Design, at 3 next Friday',
  ])
  const body = JSON.parse(managementBody(seen[1].session))
  assert.equal(body.model, MODEL)
  assert.equal(body.store, false)
  assert.deepEqual(Object.keys(JSON.parse(body.input).rows[0]).sort(), [
    'due',
    'important',
    'note',
    'repeat',
    'row',
  ])
  for (const value of [
    uid,
    src.message,
    src.channel,
    before[0].id,
    'discord.com',
    'America/Toronto',
  ])
    assert.ok(!body.input.includes(value))
  const apply = option(review, 'mgrapply')
  assert.doesNotMatch(press(apply, other).data.content, /Saved/)
  assert.match(press(apply).data.content, /Saved 1/)
  assert.doesNotMatch(press(apply).data.content, /Saved/)
  assert.equal(p.list(uid)[1].due, Date.parse('2027-01-08T20:00:00Z'))
  assert.deepEqual(p.list(uid)[0], before[0])
})
test('Manage rejects stale or expired confirmations and old data during inference', async (t) => {
  const changes = { actions: [action('cancel', 1)] }
  const { p, uid, run, press, advance } = scenario(t, changes, changes)
  p.create(uid, base)
  const a = await run('cancel my library reminder')
  p.create(uid, { note: 'Park', when: '2027-01-04T07:00' })
  assert.match(press(option(a, 'mgrapply')).data.content, /changed/)
  const b = await run('cancel my library reminder')
  advance(21 * MIN)
  assert.match(press(option(b, 'mgrapply')).data.content, /expired/)
  p.timeClient.manage = async () => {
    p.preferences(uid, { zone: 'Europe/Paris' })
    return { plan: changes }
  }
  assert.match((await run()).data.content, /changed/)
  assert.equal(p.list(uid).length, 2)
})
test('A failed second action rolls back cancellation, queue and review consumption', async (t) => {
  const { p, uid, run, press } = scenario(t, {
    actions: [action('cancel', 1), action('create', 0, { note: 'Visit', at: '2026-12-30T15:54' })],
  })
  p.create(uid, base)
  const before = p.list(uid)
  const card = await run()
  const key = option(card, 'mgrapply')
  assert.ok(key, card.data.content)
  const jobs = p.all('SELECT * FROM queue')
  const original = p.create
  p.create = () => {
    throw Error('simulated write failure')
  }
  assert.doesNotMatch(press(key).data.content, /Saved/)
  assert.deepEqual(p.list(uid), before)
  assert.deepEqual(p.all('SELECT * FROM queue'), jobs)
  p.create = original
  assert.match(press(key).data.content, /Saved 2/)
  assert.equal(p.list(uid)[0].note, 'Visit')
})
test('Show is read-only, duplicate creation warns, and confirmed creation is Discord-only', async (t) => {
  const { p, uid, run, press } = scenario(
    t,
    { actions: [action('show', 1)] },
    { actions: [action('create', 0, { at: base.when, note: base.note })] },
  )
  p.create(uid, base)
  assert.equal(option(await run('list my reminders'), 'mgrapply'), undefined)
  const card = await run('add my books again')
  assert.match(JSON.stringify(card.data.embeds), /duplicate/)
  assert.match(press(option(card, 'mgrapply')).data.content, /Saved/)
  assert.equal(p.list(uid).length, 2)
  assert.equal(p.list(uid).filter((x) => !x.phone).length, 1)
  assert.equal(
    p.one(
      "SELECT count(*) n FROM queue WHERE kind='sms' AND rid=? ",
      p.list(uid).find((x) => !x.phone).id,
    ).n,
    0,
  )
})
test('Invalid rows, ambiguous hours, unsupported operations and mixed responses fail closed', (t) => {
  const { p, uid } = clockRig(t)
  p.create(uid, base)
  const state = { items: p.list(uid), zone: p.member(uid).zone }
  for (const actions of [
    [action('cancel', 0)],
    [action('cancel', 1), action('done', 1)],
    [action('show', 1), action('create', 0, { note: 'Book', at: base.when })],
    [action('edit', 1, { at: '2027-11-07T01:30' })],
    [action('edit', 1, { at: '2027-03-14T02:30' })],
    [action('edit', 1, { phone: true })],
    [action('call', 1)],
  ]) {
    assert.throws(() => prepare({ actions }, state, p.clock()))
  }
  const msg = {
    status: 'completed',
    model: MODEL,
    output: [
      {
        type: 'message',
        role: 'assistant',
        content: [
          {
            type: 'output_text',
            text: JSON.stringify({ question: 'Which?', actions: [action('cancel', 1)] }),
          },
        ],
      },
    ],
  }
  assert.equal(plan(msg), null)
  assert.equal(p.list(uid).length, 1)
})
test('Duplicate warning is private and a retry cannot create another copy', (t) => {
  const { p, uid, slash, press } = clockRig(t)
  p.create(uid, base)
  const result = slash('2027-01-01T13:10', { thing: 'library   BOOKS!' })
  assert.match(result.data.content, /already have/)
  assert.equal(result.data.flags & 64, 64)
  const both = pick(result)
  assert.ok(both)
  assert.equal(p.list(uid).length, 1)
  press(both, other)
  assert.equal(p.list(uid).length, 1)
  press(both)
  press(both)
  assert.equal(p.list(uid).length, 2)
  const a = { id: 'a', jump: 'one', due: 123, note: 'Return to this message' }
  assert.equal(matching([a], { ...a, jump: 'two' }), undefined)
  assert.equal(matching([a], { ...a, note: 'different' }), a)
  assert.equal(matching([a], { ...a, due: a.due + 10 * MIN + 1 }), undefined)
})
test('Briefings use local boundaries, include upcoming repeats, and claim only once', async (t) => {
  const { p, uid, advance, dispatch } = clockRig(t)
  const calls = [],
    discord = {
      status: () => ({ connected: true }),
      briefing: async (u, body, nonce, ok, expires) => {
        calls.push({ u, body, nonce, ok: !!ok(), expires })
      },
    }
  const now = Date.parse('2026-12-31T13:00:01Z')
  p.create(uid, { note: 'Commute', when: '2026-12-30T17:30', rule: 'daily' })
  p.create(uid, { note: 'Today', when: '2026-12-31T23:59', important: true })
  p.create(uid, { note: 'Tomorrow', when: '2027-01-01T00:00' })
  p.create(uid, { note: 'Earlier', when: '2026-12-31T07:30' })
  advance(now - p.clock())
  await mornings(p, discord)
  assert.equal(calls.length, 0)
  dispatch(2, { type: 1, name: 'setup', options: [{ name: 'briefing', value: 8 }] })
  assert.equal(p.member(uid).briefing, 8)
  await Promise.all([mornings(p, discord), mornings(p, discord)])
  p.preferences(uid, { briefing: null })
  p.preferences(uid, { briefing: 8 })
  await mornings(p, discord)
  assert.equal(calls.length, 1)
  const { ok, u, body, expires } = calls[0]
  assert.ok(ok)
  assert.equal(u, uid)
  assert.match(body.content, /Commute[\s\S]*Today/)
  assert.doesNotMatch(body.content, /Tomorrow|Earlier/)
  assert.equal(expires, Date.parse('2027-01-01T05:00:00Z'))
  advance(DAY)
  await mornings(p, discord)
  assert.equal(calls.length, 2)
  p.preferences(uid, { briefing: null })
  advance(DAY)
  await mornings(p, discord)
  assert.equal(calls.length, 2)
})
test('Empty days are quiet, DST uses local midnight, lengthy notes stay inside Discord limits', async (t) => {
  const { p, uid, advance } = clockRig(t)
  p.preferences(uid, { briefing: 8 })
  let deliveries = 0
  const discord = { status: () => ({ connected: true }), briefing: async () => deliveries++ }
  const now = Date.parse('2027-03-14T12:00:05Z')
  advance(now - p.clock())
  await mornings(p, discord)
  assert.equal(deliveries, 0)
  p.create(uid, { note: 'Late', when: '2027-03-14T23:59' })
  p.create(uid, { note: 'Next', when: '2027-03-15T00:00' })
  assert.deepEqual(
    morningItems(p, uid, now, 'America/Toronto').map((x) => x.note),
    ['Late'],
  )
  const local = DT(now, 'America/Toronto')
  const report = digest(Array(15).fill({ note: '*'.repeat(240), at: now }), local)
  assert.ok(report.content.length < 2000)
  assert.match(report.content, /5 more/)
})
