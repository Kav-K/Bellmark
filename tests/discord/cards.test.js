'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { clockRig, option, controls, other } = require('../support/time')
const { APP } = require('../../src/shared/constants')
const { messenger } = require('../../src/discord/messages')
const { intake } = require('../../src/discord/intake')
const { prepare } = require('../../src/discord/manage')
const { plan, MODEL } = require('../../src/assistant/management')
const { timing } = require('../../src/discord/review')
const { plain, delivery } = require('../../src/discord/components')
const { present, colors } = require('../../src/discord/embeds')

const base = { note: 'Blue notebook', when: '2027-01-06T16:00', phone: false }
const op = (action, row = 1, extra = {}) => ({
  action,
  row,
  note: '',
  repeat: 'keep',
  priority: 'keep',
  at: '',
  ...extra,
})
const packet = (actions, question = '') => ({ plan: { actions, question } })
const ephemeral = () => ({
  flags: 64,
  author: { id: APP },
  get content() {
    throw Error('Message read')
  },
})

function demo(t, ...steps) {
  const { interaction, key, p, uid } = clockRig(t)
  const history = []
  const bot = messenger(
    p,
    {
      post: async (path, { body, auth }) => history.push({ body, auth, path }),
      patch: async (path, { body, auth }) => history.push({ body, auth, path }),
    },
    key,
  )
  const sessions = []
  p.timeClient.manage = async (data) => {
    sessions.push(data.session)
    return steps.shift()
  }
  const event = async (type, data, message, who) => {
    const raw = interaction(type, data, who)
    if (message) raw.message = message
    const before = history.length
    await bot.dispatch(intake(raw))
    assert.ok(history.length > before)
    return history.slice(before).map((e) => e.body)
  }
  const start = async (value = 'Move the blue notebook') =>
    (await event(2, { type: 1, name: 'manage', options: [{ name: 'request', value }] }))[0]
  const press = (custom_id, source = ephemeral(), who) => event(3, { custom_id }, source, who)
  return { p, uid, history, sessions, event, start, press }
}
function validEmbed(body) {
  assert.equal(body.embeds.length, 1)
  const [card] = body.embeds
  assert.ok(card.color > 0 && card.color <= 0xffffff)
  assert.ok(card.author.name.length > 0 && card.author.name.length <= 256)
  assert.ok(!card.title || card.title.length <= 256)
  assert.ok(!card.description || card.description.length <= 4096)
  assert.ok(!card.footer || card.footer.text.length <= 2048)
  assert.ok((card.fields?.length || 0) <= 25)
  const parts = [card.title, card.description, card.author.name, card.footer?.text]
  for (const f of card.fields || []) {
    assert.ok(f.name.length > 0 && f.name.length <= 256)
    assert.ok(f.value.length > 0 && f.value.length <= 1024)
    parts.push(f.name, f.value)
  }
  assert.ok(parts.join('').length <= 6000)
  assert.equal(parts.join('').isWellFormed(), true)
  assert.doesNotMatch(JSON.stringify(card), /icon_url|https:\/\/discord.com\/channels|@everyone/)
  assert.deepEqual(body.allowed_mentions.parse, [])
  assert.ok(
    body.components.length <= 5 &&
      body.components.every((r) => r.components.length <= 5 && r.components.length),
  )
  return card
}
test('Discord sends one compact private embed, then updates the same card for skip, Undo and cancellation', async (t) => {
  const d = demo(t)
  const [saved] = await d.event(2, {
    type: 1,
    name: 'remind',
    options: [
      { name: 'thing', value: 'Blue notebook' },
      { name: 'when', value: 'today at midnight' },
      { name: 'repeat', value: 'weekly' },
    ],
  })
  const card = validEmbed(saved.data)
  assert.equal(saved.data.flags, 64)
  assert.equal(saved.data.content, '')
  assert.equal(card.title, 'Blue notebook')
  assert.match(card.author.name, /Scheduled.*Every week/)
  assert.match(card.description, /12:00 AM EST.*<t:\d+:R>[\s\S]*Midnight between/)
  const [details] = await d.press(option(saved, 'item'))
  assert.equal(details.type, 7)
  assert.equal(option(details, 'done'), undefined)
  assert.match(validEmbed(details.data).description, /Next .*<t:\d+:f>/)
  const [skipped] = await d.press(option(details, 'skip'))
  assert.match(validEmbed(skipped.data).author.name, /Skipped/)
  const [restored] = await d.press(option(skipped, 'undo'))
  assert.equal(validEmbed(restored.data).color, colors.restored)
  const [question] = await d.press(option(restored, 'confirm'))
  assert.equal(validEmbed(question.data).color, colors.cancel)
  const [removed] = await d.press(option(question, 'cancel'))
  assert.match(validEmbed(removed.data).description, /Undo expires <t:\d+:R>/)
  const [recent] = await d.press('recent:0')
  assert.match(validEmbed(recent.data).fields[0].value, /Series cancelled.*\nUndo expires/)
  const [back] = await d.press(option(recent, 'undo'))
  assert.match(validEmbed(back.data).author.name, /Series restored/)
  assert.ok(d.history.every((e) => !Object.hasOwn(e.body, 'embed')))
})
test('The list and all delivery stages handle long escaped notes, emoji, priority, dates and live countdowns', async (t) => {
  const d = demo(t)
  for (let i = 0; i < 5; i++) {
    const item = d.p.create(d.uid, {
      when: i + 1 + 'h',
      note: '@everyone ' + '*'.repeat(50) + '📗'.repeat(90),
      important: i === 0,
      rule: 'daily',
      phone: false,
    })
    for (const kind of ['dm', 'again1', 'again2']) {
      const c = validEmbed(delivery(item, kind))
      assert.match(c.description, /<t:\d+:R>/)
      assert.equal(c.color, i === 0 ? colors.important : colors.due)
      assert.ok(c.description.includes('📗'.repeat(90)))
      assert.match(c.description, /Next/)
    }
  }
  const [list] = await d.press('list:0')
  assert.equal(validEmbed(list.data).description.split('\n\n').length, 4)
  assert.equal(list.data.embeds[0].fields, undefined)
  assert.equal(list.data.content, '')
  assert.match(list.data.embeds[0].footer.text, /Page 1 of 2/)
  const [next] = await d.press('list:1')
  assert.equal(validEmbed(next.data).description.split('\n\n').length, 1)
  assert.ok(controls(next).some((b) => b.label === 'Refresh'))
})
test('Guilds without Embed Links get plain cards and never a partial approval', (t) => {
  const { p, uid, interaction, press } = clockRig(t)
  p.create(uid, base)
  const raw = interaction(3, { custom_id: 'list:0' })
  raw.guild_id = '350000000000000001'
  raw.app_permissions = '2048'
  const fallback = present(press('list:0'), intake(raw).textOnly)
  assert.match(fallback.data.content, /Blue notebook/)
  assert.equal(fallback.data.embeds, undefined)
  raw.app_permissions = '18432'
  validEmbed(present(press('list:0'), intake(raw).textOnly).data)
  const review = {
    type: 4,
    data: {
      flags: 64,
      content: '',
      embeds: [{ fields: Array(5).fill({ name: 'Note', value: 'a'.repeat(500) }) }],
      components: [{}],
    },
  }
  assert.deepEqual(present(review, true).data.components, [])
})
test('One private card covers consent, clarification, edit, and a dated receipt without a reply chain', async (t) => {
  const d = demo(
    t,
    packet([], 'What day and time?'),
    packet([op('edit', 1, { at: '2027-01-07T14:00' })]),
  )
  const initial = d.p.create(d.uid, base)
  const first = await d.start()
  assert.equal(first.type, 4)
  assert.equal(first.data.flags, 64)
  const consent = first.data.embeds[0].description
  assert.match(consent, /OpenAI/)
  assert.match(consent, /1 active reminder \(notes, times, repeats, priority\)/)
  assert.ok(consent.length < 135)
  assert.doesNotMatch(JSON.stringify(first.data), /Blue notebook|Move the blue|Review your request/)
  assert.equal(controls(first).length, 2)
  assert.equal(d.sessions.length, 0)
  const [waiting, question] = await d.press(option(first, 'mgrrun'))
  assert.equal(waiting.type, 7)
  assert.equal(waiting.data.flags, undefined)
  assert.deepEqual(waiting.data.components, [])
  assert.equal(question.embeds[0].description, 'What day and time?')
  assert.equal(d.sessions.length, 1)
  const [modal] = await d.press(option({ data: question }, 'mgrreply'))
  assert.equal(modal.type, 9)
  const [second, review] = await d.event(
    5,
    {
      custom_id: modal.data.custom_id,
      components: [{ component: { custom_id: 'answer', value: 'Jan 7 at 2pm' } }],
    },
    ephemeral(),
  )
  assert.equal(second.type, 7)
  assert.deepEqual(d.sessions[1].turns, [
    'Move the blue notebook',
    'What day and time?',
    'Jan 7 at 2pm',
  ])
  assert.equal(review.content, '')
  assert.deepEqual(review.embeds[0].fields, [
    { name: base.note, value: 'Wed, Jan 6 · 4 PM\n→ **Thu, Jan 7, 2027 · 2 PM EST**' },
  ])
  assert.deepEqual(
    review.components[0].components.map((b) => b.label),
    ['Move reminder', 'Discard'],
  )
  assert.equal(d.p.list(d.uid)[0].version, 1)
  const [saved] = await d.press(option({ data: review }, 'mgrapply'))
  assert.equal(saved.type, 7)
  assert.equal(saved.data.embeds.length, 1)
  assert.match(saved.data.embeds[0].author.name, /Saved/)
  assert.match(saved.data.embeds[0].description, /2:00 PM EST[\s\S]*January 7, 2027/)
  assert.equal(d.p.list(d.uid)[0].version, 2)
  const undo = option(saved, 'undo')
  assert.ok(undo)
  const [restored] = await d.press(undo)
  assert.equal(restored.type, 7)
  assert.match(restored.data.embeds[0].author.name, /Edit undone/)
  assert.equal(option(restored, 'undo'), undefined)
  assert.deepEqual(d.p.list(d.uid)[0], { ...initial, version: 3 })
  assert.equal(d.sessions.length, 2)
  for (const e of d.history) {
    assert.equal(e.auth, false)
    assert.ok(!Object.hasOwn(e.body, 'finish'))
    if (e.body.type !== 9)
      assert.deepEqual((e.body.data || e.body).allowed_mentions, { parse: [], replied_user: false })
    if (!e.body.type) assert.ok(e.path.endsWith('/messages/@original'))
  }
})
test('Regular DMs and unconfirmed private parent metadata never receive a card update', async (t) => {
  const d = demo(t)
  d.p.create(d.uid, base)
  for (const source of [
    null,
    { author: { id: APP }, flags: 0 },
    { flags: 64, author: { id: other } },
    { flags: 64, author: { id: APP }, interaction_metadata: { user: { id: other } } },
  ]) {
    const [result] = await d.event(3, { custom_id: 'list:0' }, source)
    assert.equal(result.type, 4)
    assert.equal(result.data.flags, 64)
  }
  const entry = await d.start()
  const [denied] = await d.press(option(entry, 'mgrrun'), ephemeral(), other)
  assert.match(denied.data.content, /expired/)
  assert.equal(d.sessions.length, 0)
  const [stopped] = await d.press(option(entry, 'mgrcancel'))
  assert.equal(stopped.type, 7)
  assert.deepEqual(stopped.data.components, [])
  assert.deepEqual(stopped.data.embeds, [])
  assert.equal(d.sessions.length, 0)
  const [list] = await d.press('list:0')
  assert.equal(list.type, 7)
  const [detail] = await d.event(
    3,
    { custom_id: 'choose', values: [list.data.components[0].components[0].options[0].value] },
    ephemeral(),
  )
  assert.equal(detail.type, 7)
  assert.ok(option(detail, 'move'))
  assert.ok(option(detail, 'edit'))
  assert.ok(option(detail, 'confirm'))
})
test('Compact cards preserve changed delivery, series scope, rename, read-only and duplicate warnings', (t) => {
  const { p, uid } = clockRig(t)
  p.create(uid, { ...base, phone: true, rule: 'weekly' })
  function review(...actions) {
    return prepare({ actions }, { zone: p.member(uid).zone, items: p.list(uid) }, p.clock())
  }
  const cancel = review(op('cancel'))
  assert.equal(cancel.primary, 'Cancel series')
  assert.ok(cancel.hasCancel)
  assert.match(cancel.lines[0].value, /All occurrences · Every week/)
  assert.equal(review(op('done')).primary, 'Complete once')
  assert.match(review(op('done')).lines[0].value, /Series continues/)
  const nap = review(op('snooze', 1, { at: '2027-01-06T17:00' }))
  assert.match(nap.lines[0].value, /4 PM → \*\*5 PM EST\*\*\nThis occurrence only/)
  const edit = review(
    op('edit', 1, { note: 'Blue *binder* @everyone', priority: 'important', repeat: 'once' }),
  )
  assert.ok(edit.lines[0].value.includes(plain('Blue *binder* @everyone')))
  assert.match(edit.lines[0].value, /Every week → .*Once/)
  assert.match(edit.lines[0].value, /Calls if enabled/)
  assert.match(edit.lines[0].value, /Follow-up DMs/)
  assert.ok(review(op('show')).showing)
  const added = review(op('create', 0, { note: base.note, at: base.when }))
  assert.match(added.lines[0].value, /Discord only\n⚠ Possible duplicate/)
  assert.match(added.primary, /keep both/)
})
test('Unchanged entries are left alone, not written again or used to abort unrelated edits', async (t) => {
  const d = demo(
    t,
    packet([op('edit', 1, { priority: 'important' }), op('edit', 2, { priority: 'important' })]),
  )
  const existing = d.p.create(d.uid, { ...base, important: true, escalate: false })
  d.p.create(d.uid, { ...base, note: 'Green notebook', when: '2027-01-07T14:00' })
  const [, card] = await d.press(option(await d.start('Flag both notebooks'), 'mgrrun'))
  assert.equal(card.embeds[0].fields.length, 1)
  assert.equal(card.embeds[0].fields[0].name, 'Green notebook')
  await d.press(option({ data: card }, 'mgrapply'))
  assert.deepEqual(d.p.list(d.uid)[0], existing)
  assert.equal(d.p.list(d.uid)[1].important, true)
})
test('A truncated provider response cannot be applied as a complete batch', (t) => {
  const { p, uid } = clockRig(t)
  const actions = Array.from({ length: 10 }, (_, i) => {
    p.create(uid, { ...base, note: 'Paper ' + i })
    return op('cancel', i + 1)
  })
  const decode = (matched) =>
    plan({
      status: 'completed',
      model: MODEL,
      output: [
        {
          type: 'message',
          role: 'assistant',
          content: [
            { type: 'output_text', text: JSON.stringify({ matched, actions, question: '' }) },
          ],
        },
      ],
    })
  assert.equal(decode(12).actions.length, 0)
  assert.ok(decode(12).question)
  assert.equal(decode(10).actions.length, 10)
  assert.equal(decode(undefined), null)
  const review = () =>
    prepare({ actions }, { zone: p.member(uid).zone, items: p.list(uid) }, p.clock())
  assert.equal(review().changes.length, 10)
  p.create(uid, { ...base, note: 'Paper 11' })
  assert.throws(review, /smaller group/)
  assert.equal(p.list(uid).length, 11)
})
test('Time pairs keep distinct UTC offsets and include a new year at the boundary', () => {
  const zone = timing('America/Toronto', Date.parse('2026-12-30T17:00Z'))
  const fold = zone.move(Date.parse('2027-11-07T05:30Z'), Date.parse('2027-11-07T06:30Z'))
  assert.match(fold, /UTC-04:00.*UTC-05:00/)
  const crossing = zone.move(Date.parse('2026-12-31T21:00Z'), Date.parse('2027-01-01T20:00Z'))
  assert.match(crossing, /2026.*\n→ .*2027/)
})

test('A single AI addition has a direct path to opt into phone alerts, without enabling them by default', async (t) => {
  const d = demo(t, packet([op('create', 0, { note: base.note, at: base.when })]))
  const [, preview] = await d.press(option(await d.start('Add blue notebook'), 'mgrrun'))
  const [saved] = await d.press(option({ data: preview }, 'mgrapply'))
  const [item] = d.p.list(d.uid)
  assert.equal(item.phone, false)
  assert.equal(option(saved, 'edit'), 'edit:' + item.id + ':' + item.version)
  const [modal] = await d.press(option(saved, 'edit'))
  assert.equal(modal.type, 9)
  assert.equal(modal.data.components.at(-1).component.default, false)
  assert.deepEqual(d.p.list(d.uid), [item])
  assert.equal(d.sessions.length, 1)
})
test('An explicit group of ten can follow a larger request without a clarification loop', (t) => {
  const { p, uid } = clockRig(t)
  for (let n = 1; n <= 12; n++) p.create(uid, { ...base, note: 'Box ' + n })
  const actions = Array.from({ length: 10 }, (_, i) => op('edit', i + 1, { priority: 'important' }))
  const preview = (answer) =>
    prepare({ actions }, { zone: p.member(uid).zone, items: p.list(uid) }, p.clock(), answer)
  for (const scope of ['The first ten', '1–10', 'items 1 through 10'])
    assert.equal(preview(scope).changes.length, 10)
  for (const scope of [
    'All twelve',
    'Everything for the next 10 days',
    'Move all to 10 AM',
    '1 to 12',
  ])
    assert.throws(() => preview(scope), /smaller group/)
  assert.ok(p.list(uid).every((m) => !m.important))
})
