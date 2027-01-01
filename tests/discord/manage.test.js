'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { clockRig, controls, option, other, pick } = require('../support/time')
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
test('management cannot drop the end or turn a named monthly weekday into a fixed date', () => {
  const state = { zone: 'America/Toronto', items: [] },
    now = Date.parse('2027-01-01T12:00Z')
  for (const request of [
    'Every weekday at 2pm until March 15',
    'water the garden on the third Monday of each month at 2pm',
    'every Monday Wednesday and Friday at 2pm',
  ]) {
    const plan = {
      actions: [action('create', 0, { note: 'Water', repeat: 'monthly', at: '2027-01-04T14:00' })],
    }
    assert.throws(() => prepare(plan, state, now, request), /exact days/)
  }
  const plan = {
    actions: [
      action('create', 0, {
        note: 'Water',
        repeat: 'custom',
        at: 'every first and third Monday at 14:00',
      }),
    ],
  }
  const result = prepare(plan, state, now, 'Water every first and third Monday at 2pm')
  assert.match(result.changes[0].input.rule, /^r1\.ordinals\./)
})
test('Undo on a private batch receipt restores every schedule, once, without another AI request', async (t) => {
  const { p, uid, press, run, seen } = scenario(t, {
    actions: [
      action('edit', 1, { at: '2027-01-02T18:00' }),
      action('edit', 2, { note: 'New name', priority: 'important' }),
    ],
  })
  p.create(uid, base)
  p.create(uid, { note: 'Watch the swans', when: '2027-01-02T16:00' })
  const start = p.list(uid)
  const receipt = press(option(await run(), 'mgrapply'))
  const key = option(receipt, 'undoBatch')
  assert.match(key, /^undoBatch:[\w-]{22}$/)
  assert.equal(receipt.data.components[0].components[0].label, 'Undo 2 edits')
  const saved = p.list(uid)
  assert.doesNotMatch(press(key, other).data.content, /Undid|swans|Library/)
  assert.deepEqual(p.list(uid), saved)
  assert.match(press(key).data.content, /Undid 2 edits/)
  const restored = start.map((item) => ({ ...item, version: 3 }))
  assert.deepEqual(p.list(uid), restored)
  assert.match(press(key).data.content, /expired|changed/)
  assert.deepEqual(p.list(uid), restored)
  assert.equal(seen.length, 1)
})
test('a private mixed management receipt can undo edits, completions and entire series together', async (t) => {
  const { p, uid, press, run, seen } = scenario(t, {
    actions: [action('done', 1), action('cancel', 2), action('edit', 3, { note: 'Blue' })],
  })
  p.create(uid, base)
  p.create(uid, { note: 'Calendar', when: '2027-01-02T12:00', rule: 'daily' })
  p.create(uid, { note: 'Notebook', when: '2027-01-02T16:00' })
  const originals = p.list(uid)
  const reply = press(
    option(await run('Finish library, cancel calendar, rename notebook to Blue'), 'mgrapply'),
  )
  const key = option(reply, 'undoBatch')
  assert.equal(controls(reply)[0].label, 'Undo 3 changes')
  assert.equal(p.recentCount(uid), 2)
  assert.equal(p.list(uid)[0].note, 'Blue')
  assert.doesNotMatch(press(key, other).data.content, /Undid|Library|Calendar|Blue/)
  assert.match(press(key).data.content, /Undid 3/)
  assert.deepEqual(
    p.list(uid),
    originals.map((m) => ({ ...m, version: 3 })),
  )
  assert.equal(p.recentCount(uid), 0)
  assert.match(press(key).data.content, /expired|changed/)
  assert.equal(seen.length, 1)
})
test('a single management cancellation has its own restore action', async (t) => {
  const { p, uid, press, run } = scenario(t, { actions: [action('cancel', 1)] })
  const m = p.create(uid, { ...base, rule: 'weekly' })
  const reply = press(option(await run('Cancel library'), 'mgrapply'))
  assert.match(reply.data.content, /Series cancelled/)
  assert.equal(controls(reply)[0].label, 'Restore series')
  assert.match(press(option(reply, 'undo')).data.content, /Series restored/)
  assert.deepEqual(p.list(uid), [{ ...m, version: 3 }])
})
test('a newer sibling blocks group Undo without losing individual undo controls', async (t) => {
  const { p, uid, press, run } = scenario(t, {
    actions: [action('edit', 1, { note: 'Amber' }), action('edit', 2, { note: 'Teal' })],
  })
  const a = p.create(uid, base)
  const b = p.create(uid, { note: 'Green', when: '2027-01-02T16:00' })
  const key = option(press(option(await run(), 'mgrapply')), 'undoBatch')
  p.change(uid, { id: b.id, version: 2, action: 'edit', note: 'Blue' })
  const current = p.list(uid)
  assert.match(press(key).data.content, /changed/)
  assert.deepEqual(p.list(uid), current)
  const undo = option(press('item:' + a.id + ':2'), 'undo')
  assert.match(press(undo).data.content, /Edit undone/)
  assert.deepEqual(
    p.list(uid).map((m) => m.note),
    [base.note, 'Blue'],
  )
})
test('manual details, snooze and reschedule can be undone privately without any AI', (t) => {
  const { p, uid, press, form } = clockRig(t)
  p.timeClient = null
  p.preferences(uid, { enabled: false })
  const initial = p.create(uid, base, {
    guild: '@me',
    channel: '330000000000000003',
    message: '320000000000000001',
  })
  const input = { note: 'Notebook', repeat: 'weekly', important: true, escalate: true, phone: true }
  for (const [action, fields] of [
    ['edit', input],
    ['snooze', { when: '1h' }],
    ['move', { ...input, when: '2h' }],
  ]) {
    const before = p.list(uid)[0]
    const modal = press(action + ':' + initial.id + ':' + before.version)
    const card = form(modal.data.custom_id, fields)
    assert.equal(card.data.flags, 64)
    assert.ok(card.data.components.every((row) => row.components.length <= 5))
    const undo = option(card, 'undo')
    assert.ok(undo)
    assert.doesNotMatch(press(undo, other).data.content, /Library|Notebook|Undone/)
    assert.match(press(undo).data.content, /Edit undone/)
    assert.deepEqual(p.list(uid)[0], { ...before, version: before.version + 2 })
    assert.doesNotMatch(press(undo).data.content, /undone/)
  }
})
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
  assert.equal(review.data.content, '')
  assert.equal(review.data.components[0].components[0].label, 'Move reminder')
  const [diff] = review.data.embeds[0].fields
  assert.equal(diff.name, 'Design review')
  assert.match(diff.value, /Jan 2 .*3 PM.*\n→ .*Jan 8, 2027 .*3 PM EST/)
  assert.doesNotMatch(diff.value, /Once|unchanged|delivery|if enabled|Discord only/)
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
  assert.match(press(apply).data.content, /Saved.*Jan 8, 2027 .*3 PM EST/)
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
  const receipt = press(key)
  assert.match(receipt.data.content, /Saved 2/)
  assert.equal(option(receipt, 'undoBatch'), undefined)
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
            text: JSON.stringify({
              matched: 1,
              question: 'Which?',
              actions: [action('cancel', 1)],
            }),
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
  assert.match(body.embeds[0].description, /Commute[\s\S]*Today/)
  assert.doesNotMatch(body.embeds[0].description, /Tomorrow/)
  assert.match(body.embeds[0].description, /Still open[\s\S]*Earlier/)
  assert.doesNotMatch(body.embeds[0].description, /\*\*/)
  assert.equal(body.components[0].components[0].custom_id, 'choose')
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
  assert.ok(report.embeds[0].description.length < 2000)
  assert.match(report.embeds[0].description, /5 more/)
})

test('Manual management works with no AI, in both commands, for user DMs, bot DMs and servers', (t) => {
  const { p, uid, dispatch, press, form } = clockRig(t)
  p.timeClient = null
  const src = { guild: '@me', channel: '330000000000000003', message: '320000000000000001' }
  const original = p.create(uid, { ...base, rule: 'weekly', phone: false }, src)
  const manual = dispatch(2, { type: 1, name: 'manage', options: [] })
  assert.deepEqual(manual, dispatch(2, { type: 1, name: 'reminders' }))
  assert.equal(manual.data.flags, 64)
  const menu = manual.data.components[0].components[0]
  const card = dispatch(3, { custom_id: menu.custom_id, values: [menu.options[0].value] })
  const edit = option(card, 'edit')
  assert.ok(edit)
  const modal = press(edit)
  assert.equal(modal.type, 9)
  assert.deepEqual(
    modal.data.components.map((x) => x.component.custom_id),
    ['note', 'repeat', 'important', 'escalate', 'phone'],
  )
  assert.equal(modal.data.components.at(-1).component.default, false)
  assert.equal(press(edit, other).type, 4)
  const answers = {
    note: 'Revised note',
    repeat: 'weekly',
    important: true,
    escalate: false,
    phone: false,
  }
  const saved = form(modal.data.custom_id, answers)
  assert.match(saved.data.content, /time unchanged/)
  assert.match(saved.data.content, /Discord only/)
  const changed = p.list(uid)[0]
  assert.equal(changed.due, original.due)
  assert.equal(changed.next, original.next)
  assert.equal(changed.jump, original.jump)
  assert.equal(changed.important, true)
  assert.equal(changed.phone, false)
  assert.equal(changed.note, answers.note)
  assert.equal(changed.callAt, null)
  assert.equal(changed.escalate, false)
  assert.match(form(modal.data.custom_id, answers).data.content, /changed/)
  assert.equal(p.list(uid)[0].version, changed.version)
  assert.equal(p.one("SELECT count(*) n FROM hits WHERE kind='time-suggest'").n, 0)
})
test('An edit requires all settings, no changes leave the version alone, and keep-time survives a snooze', (t) => {
  const { p, uid, press, form } = clockRig(t)
  const first = p.create(uid, { ...base, rule: 'weekly', important: true, phone: true })
  const snoozed = p.change(uid, {
    action: 'snooze',
    id: first.id,
    version: first.version,
    when: '1h',
  })
  const mark = snoozed.id + ':' + snoozed.version
  const modal = press('edit:' + mark)
  const fields = { note: base.note, repeat: 'weekly', important: true, escalate: true }
  assert.match(form(modal.data.custom_id, fields).data.content, /missing/)
  assert.match(form(modal.data.custom_id, { ...fields, phone: true }).data.content, /No changes/)
  assert.equal(p.list(uid)[0].version, snoozed.version)
  const move = press('move:' + mark)
  assert.equal(move.data.components[0].component.options.find((o) => o.default).value, 'keep')
  const card = form(move.data.custom_id, { ...fields, note: 'Bring the books', choice: 'keep' })
  const item = p.list(uid)[0]
  assert.match(card.data.content, /time unchanged/)
  assert.equal(item.due, snoozed.due)
  assert.equal(item.next, first.next)
  assert.equal(item.phone, true)
  const disable = press(option(card, 'edit'))
  form(disable.data.custom_id, { ...fields, repeat: 'daily', phone: false, escalate: false })
  const last = p.list(uid)[0]
  assert.equal(last.rule, 'daily')
  assert.equal(last.phone, false)
  assert.equal(last.callAt, null)
  assert.equal(
    p.one(
      "SELECT count(*) n FROM queue WHERE rid=? AND version=? AND kind IN('call','sms','again1','again2')",
      last.id,
      last.version,
    ).n,
    0,
  )
})
test('Manual management honors installation ownership across guilds and bot DMs, including older components', (t) => {
  const { intake } = require('../../src/discord/intake')
  const { interact } = require('../../src/discord/interactions')
  const { p, uid, interaction } = clockRig(t)
  const item = p.create(uid, base)
  for (const context of [0, 1, 2]) {
    const call = (type, data, actor) => {
      const raw = interaction(type, data, actor)
      raw.context = context
      if (context === 0) raw.guild_id = '350000000000000001'
      if (context === 1 && type === 3) delete raw.authorizing_integration_owners
      return interact(p, intake(raw))
    }
    const r = call(2, { type: 1, name: 'manage' })
    const select = r.data.components[0].components[0]
    const data = { custom_id: 'choose', values: [select.options[0].value] }
    assert.doesNotMatch(call(3, data, other).data.content, /Library/)
    const card = call(3, data)
    assert.match(card.data.content, /Library books/)
    assert.equal(card.data.flags, 64)
    const confirm = call(3, { custom_id: option(card, 'confirm') })
    assert.match(confirm.data.content, /Library books/)
    const kept = call(3, { custom_id: option(confirm, 'item') })
    assert.ok(option(kept, 'edit'))
    assert.equal(p.list(uid)[0].id, item.id)
  }
})
test('Discord shows Done only when due and restores a one-off from an empty private list', (t) => {
  const { p, uid, press, slash, advance, dispatch } = clockRig(t)
  const saved = slash('1m', { thing: 'Notebook' })
  assert.equal(option(saved, 'done'), undefined)
  const key = option(saved, 'item')
  const upcoming = press(key)
  assert.match(upcoming.data.content, /Scheduled/)
  assert.ok(option(upcoming, 'edit'))
  assert.equal(option(upcoming, 'done'), undefined)
  assert.equal(option(upcoming, 'skip'), undefined)
  advance(MIN)
  const due = press(key)
  assert.match(due.data.content, /Due/)
  assert.equal(option(due, 'edit'), undefined)
  const done = press(option(due, 'done'))
  assert.equal(done.data.flags, 64)
  const undo = option(done, 'undo')
  assert.ok(undo)
  assert.deepEqual(p.list(uid), [])
  const list = dispatch(2, { type: 1, name: 'reminders' })
  assert.doesNotMatch(list.data.content, /Notebook/)
  const recent = press(option(list, 'recent'))
  assert.match(recent.data.content, /Notebook/)
  assert.deepEqual(recent.data.allowed_mentions.parse, [])
  assert.equal(recent.data.flags, 64)
  assert.equal(option(recent, 'undo'), undo)
  assert.doesNotMatch(press(undo, other).data.content, /Notebook|restored/)
  const restored = press(undo)
  assert.match(restored.data.content, /Reminder restored.*Notebook.*Snooze/s)
  assert.ok(option(restored, 'done'))
  assert.equal(p.claimJob(), null)
  assert.match(press(undo).data.content, /expired|changed/)
  assert.match(press(option(due, 'done')).data.content, /changed/)
  assert.equal(p.list(uid).length, 1)
})
test('Discord distinguishes skipping, finishing and cancelling a series, with Undo on each', (t) => {
  const { p, uid, press, advance } = clockRig(t)
  const m = p.create(uid, { ...base, rule: 'weekly', when: '1h' })
  const card = () => press('item:' + m.id + ':' + p.list(uid)[0].version)
  assert.equal(option(card(), 'done'), undefined)
  const skip = option(card(), 'skip')
  const skipped = press(skip)
  assert.match(skipped.data.content, /Skipped/)
  assert.equal(p.list(uid)[0].due, m.next)
  assert.equal(option(card(), 'undo'), option(skipped, 'undo'))
  assert.match(press(option(skipped, 'undo')).data.content, /Occurrence restored/)
  assert.equal(p.list(uid)[0].due, m.due)
  const confirmation = press(option(card(), 'confirm'))
  assert.match(confirmation.data.content, /all future/)
  const cancelled = press(option(confirmation, 'cancel'))
  assert.match(cancelled.data.content, /Series cancelled/)
  assert.equal(p.list(uid).length, 0)
  assert.match(press(option(cancelled, 'undo')).data.content, /Series restored/)
  advance(60 * MIN)
  const due = card()
  assert.equal(option(due, 'skip'), undefined)
  assert.ok(controls(due).some((c) => c.label === 'Done this time'))
  const complete = press(option(due, 'done'))
  assert.equal(p.list(uid)[0].due, m.next)
  assert.match(press(option(complete, 'undo')).data.content, /Occurrence restored/)
  assert.equal(p.list(uid)[0].due, m.due)
})
test('Recent removals stay private, paginated and bounded even for long notes', (t) => {
  const { p, uid, press, advance } = clockRig(t)
  for (let i = 0; i < 6; i++) {
    const m = p.create(uid, { note: 'Private' + i + ' @everyone ' + '*'.repeat(218), when: '1h' })
    p.change(uid, { action: 'cancel', id: m.id, version: 1 })
  }
  const first = press('recent:0')
  assert.match(first.data.content, /Page 1 of 2.*Private5/s)
  assert.doesNotMatch(first.data.content, /@everyone|Private0/)
  assert.ok(first.data.content.length <= 2000)
  assert.ok(first.data.components.every((row) => row.components.length <= 5))
  assert.doesNotMatch(press('recent:0', other).data.content, /Private/)
  const second = press('recent:1')
  assert.match(second.data.content, /Page 2 of 2.*Private0/s)
  advance(5 * MIN)
  assert.doesNotMatch(press('recent:0').data.content, /Private/)
  assert.match(press(option(first, 'undo')).data.content, /expired/)
})
test('Manual lists paginate and every button row and modal fits Discord component limits', (t) => {
  const { p, uid, press, dispatch } = clockRig(t)
  for (let i = 0; i < 8; i++)
    p.create(uid, { note: '*'.repeat(237) + i, when: '2027-01-01T1' + i + ':00', phone: false })
  let page = dispatch(2, { type: 1, name: 'manage' })
  for (let i = 1; i <= 2; i++) {
    assert.match(page.data.content, new RegExp('Page ' + i + ' of 2'))
    assert.ok(page.data.content.length <= 2000)
    assert.ok(page.data.components.every((row) => row.components.length <= 5))
    const menu = page.data.components[0].components[0]
    assert.ok(
      menu.options.every(
        (o) => o.label.length <= 100 && o.description.length <= 100 && o.value.length <= 100,
      ),
    )
    const card = dispatch(3, { custom_id: 'choose', values: [menu.options[0].value] })
    const modal = press(option(card, 'edit'))
    assert.equal(modal.data.components.length, 5)
    assert.ok(
      modal.data.components.every(
        (x) => x.label.length <= 45 && (!x.description || x.description.length <= 100),
      ),
    )
    if (i === 1) page = press('list:1')
  }
})
