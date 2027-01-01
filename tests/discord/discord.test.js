'use strict'

const { commands } = require('../../src/discord/commands')
const { delivery } = require('../../src/discord/components')
const { interact } = require('../../src/discord/interactions')
const { messenger } = require('../../src/discord/messages')
const { planner } = require('../../src/reminders/planner')
const { scheduler } = require('../../src/reminders/worker')
const { APP, MIN } = require('../../src/shared/constants')

const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  crypto = require('node:crypto')
let seq = 100000000000000000n
const alice = '200000000000000001',
  bob = '200000000000000002',
  chan = '300000000000000003',
  mid = '400000000000000004'
function interaction(type, data, who = alice, extra = {}) {
  return {
    id: String(seq++),
    application_id: APP,
    user: { id: who },
    channel_id: chan,
    context: 2,
    type,
    data,
    token: 'fake',
    authorizing_integration_owners: { 1: who },
    ...extra,
  }
}
function rig(t) {
  let now = Date.parse('2026-12-30T15:30:00Z')
  const key = crypto.randomBytes(32),
    p = planner(':memory:', key, () => now)
  t.after(() => p.db.close())
  const i = (...a) => interact(p, interaction(...a))
  const slash = (name, options = {}, who = alice) =>
    i(2, { name, options: Object.entries(options).map(([name, value]) => ({ name, value })) }, who)
  const button = (custom_id, who = alice) => i(3, { custom_id }, who)
  const submit = (custom_id, fields, who = alice) =>
    i(
      5,
      {
        custom_id,
        components: Object.entries(fields).map(([custom_id, v]) => ({
          type: 18,
          component: { custom_id, ...(Array.isArray(v) ? { values: v } : { value: v }) },
        })),
      },
      who,
    )
  const a = p.uidFor(alice),
    b = p.uidFor(bob)
  return {
    i,
    p,
    slash,
    button,
    submit,
    a,
    b,
    key,
    hop: (ms) => {
      now += ms
    },
  }
}
test('personal commands are global on all 3 surfaces. No bot permissions requested', () => {
  assert.equal(commands.length, 10)
  assert.ok(commands.find((c) => c.name === 'chat'))
  assert.ok(commands.find((c) => c.name === 'today'))
  assert.ok(commands.find((c) => c.name === 'phone' && !c.options))
  assert.ok(commands.find((c) => c.name === 'manage' && c.options[0].required === false))
  for (const c of commands) {
    assert.deepEqual(c.integration_types, [1])
    assert.deepEqual(c.contexts, [0, 1, 2])
  }
  assert.equal(commands.find((c) => c.name === 'Remind me').type, 3)
})
test('context modal and selection work across DM and guild contexts without saving the message', (t) => {
  const { p, i, slash, submit, button, a, b } = rig(t)
  slash('setup', { timezone: 'Toronto' })
  for (const guild of [undefined, '201000000000000037']) {
    const m = i(
      2,
      {
        name: 'Remind me',
        type: 3,
        target_id: mid,
        resolved: { messages: { [mid]: { content: 'PRIVATE ORIGINAL' } } },
      },
      alice,
      { guild_id: guild, context: guild ? 0 : 2 },
    )
    assert.equal(m.type, 9)
    assert.equal(m.data.components.length, 5)
    assert.equal(m.data.components.at(-1).component.type, 23)
    const fields = {
      when: 'next Friday at 4pm',
      choice: ['10m'],
      repeat: ['weekly'],
      note: 'Respond to <@123> @everyone',
      important: true,
    }
    assert.match(submit(m.data.custom_id, fields, bob).data.content, /expired/)
    assert.equal(p.list(b).length, 0)
    const done = submit(m.data.custom_id, fields)
    assert.equal(done.data.flags, 64)
    assert.deepEqual(done.data.allowed_mentions.parse, [])
    assert.equal(done.data.content.includes('PRIVATE ORIGINAL'), false)
    const mm = p.list(a).find((u) => u.jump.includes(guild || '@me'))
    assert.ok(mm.important && mm.escalate)
    assert.equal(
      mm.jump,
      'https://discord.com/channels/' + (guild || '@me') + '/' + chan + '/' + mid,
    )
    assert.equal(mm.due, Date.parse('2027-01-08T21:00:00Z'))
    assert.equal(mm.rule, 'weekly')
    const buttons = delivery(mm, 'dm').components[0].components
    assert.deepEqual(
      buttons.map((x) => x.label),
      ['Done this time', 'Snooze', 'Reschedule', 'Jump to message'],
    )
    assert.match(button(buttons[0].custom_id, bob).data.content, /removed/)
    assert.ok(p.read(a, mm.id))
    assert.match(submit(m.data.custom_id, fields).data.content, /expired/)
  }
})
test('onboarding, private calendar fallback and free text, manage, snooze, move and complete', (t) => {
  const { p, i, slash, button, submit, a } = rig(t)
  const unknown = slash('remind', { thing: 'Make lunch', when: 'tomorrow at noon' })
  assert.ok(unknown.data.content.includes('time zone'))
  assert.equal(p.list(a).length, 0)
  assert.equal(slash('timezone', { timezone: 'America/Toronto' }).data.flags, 64)
  slash('remind', { thing: 'budget review every friday at 4pm' })
  let m = p.list(a)[0]
  assert.equal(m.note, 'budget review')
  assert.equal(m.rule, 'weekly')
  const list = slash('reminders')
  assert.equal(list.data.flags, 64)
  const detail = i(3, {
    custom_id: 'choose',
    values: [list.data.components[0].components[0].options[0].value],
  })
  let nap = button(detail.data.components[0].components[1].custom_id)
  assert.equal(nap.type, 9)
  submit(nap.data.custom_id, { when: '', choice: ['1h'] })
  m = p.list(a)[0]
  assert.equal(m.version, 2)
  const move = button('move:' + m.id + ':2')
  submit(move.data.custom_id, {
    when: 'in 45 minutes',
    note: 'Reviewed',
    repeat: ['once'],
    important: false,
  })
  m = p.list(a)[0]
  assert.equal(m.note, 'Reviewed')
  assert.equal(m.version, 3)
  button('done:' + m.id + ':3')
  assert.deepEqual(p.list(a), [])
  const modal = button('new')
  const result = submit(modal.data.custom_id, {
    choice: ['picker'],
    repeat: ['once'],
    note: 'Review',
    important: false,
  })
  assert.ok(result.data.components[0].components[0].url.includes('#draft='))
  assert.equal(p.list(a).length, 0)
})
test('autocomplete displays localized times and refuses someone else’s authorization', (t) => {
  const { p, i, slash, a } = rig(t)
  slash('setup', { timezone: 'Toronto' })
  assert.match(
    i(4, {
      name: 'remind',
      options: [{ name: 'when', focused: true, value: 'next Friday at 4pm' }],
    }).data.choices[0].name,
    /4:00 PM/,
  )
  assert.equal(
    i(4, { name: 'setup', options: [{ name: 'timezone', focused: true, value: 'vancouver' }] }).data
      .choices[0].value,
    'America/Vancouver',
  )
  assert.match(
    i(2, { name: 'reminders' }, bob, { authorizing_integration_owners: { 1: alice } }).data.content,
    /own account/,
  )
  assert.equal(p.list(a).length, 0)
})
test('DM delivery addresses the owner only and removes only bot copies after Done', async (t) => {
  const { p, slash, a, key, hop } = rig(t),
    sent = [],
    deleted = []
  const rest = {
    async post(path, { body }) {
      if (path === '/users/@me/channels') {
        assert.equal(body.recipient_id, alice)
        return { id: chan, type: 1 }
      }
      assert.equal(path, '/channels/' + chan + '/messages')
      assert.equal(body.enforce_nonce, true)
      assert.deepEqual(body.allowed_mentions.parse, [])
      sent.push(body)
      return { channel_id: chan, id: String(seq++), author: { id: APP } }
    },
    async delete(url) {
      assert.ok(!url.endsWith(mid))
      deleted.push(url)
    },
  }
  const gw = { ...messenger(p, rest, key), status: () => ({ connected: true }) }
  const worker = scheduler(p, gw, {
    send: async () => {
      throw Error('No phone intended')
    },
  })
  slash('remind', { thing: 'take a break', when: '10m', phone: false, important: true })
  hop(10 * MIN)
  await Promise.all([worker.tick(), worker.tick()])
  assert.equal(sent.length, 1)
  hop(5 * MIN)
  await worker.tick()
  assert.equal(sent.length, 2)
  let m = p.list(a)[0]
  p.change(a, { id: m.id, version: m.version, action: 'done' })
  hop(10 * MIN)
  await worker.tick()
  await worker.sweep()
  assert.equal(sent.length, 2)
  assert.equal(deleted.length, 2)
  assert.equal(p.one('select count(*) n from receipts').n, 0)
})
test('DM denial and duplicate interaction do not cause reposts', async (t) => {
  const { p, key } = rig(t)
  let n = 0,
    callbacks = 0
  const rest = {
    post: async (path) => {
      if (path.startsWith('/interactions/')) {
        callbacks++
        return
      }
      n++
      throw Object.assign(Error(), { code: 50007 })
    },
    patch: async () => {},
  }
  const gw = messenger(p, rest, key)
  const i = interaction(3, { custom_id: 'test' })
  await gw.dispatch(i)
  await gw.dispatch(i)
  assert.equal(n, 1)
  assert.equal(callbacks, 1)
  assert.equal(p.member(p.uidFor(alice)).dmState, 'blocked')
})
