'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { clockRig, option, other } = require('../support/time')
const { messenger } = require('../../src/discord/messages')
const { managementBody } = require('../../src/assistant/management')
const { APP, MIN } = require('../../src/shared/constants')
const channel = '330000000000000003'
function action(action, row, extra = {}) {
  return {
    actions: [{ action, row, note: '', at: '', repeat: 'keep', priority: 'keep', ...extra }],
  }
}
const proposal = () => action('create', 0, { note: 'Riverside return', at: '2027-01-02T13:00' })
function rig(t, ...plans) {
  const r = clockRig(t)
  const { p, uid, key } = r
  const user = p.who(uid)
  let sn = 450000000000000001n
  const model = [],
    sent = [],
    requests = [],
    removed = []
  p.timeClient.manage = async (data) => {
    model.push(JSON.parse(JSON.parse(managementBody(data.session)).input))
    return { plan: await plans.shift() }
  }
  const rest = {
    post: async (path, { body } = {}) => {
      requests.push(path)
      if (path === '/users/@me/channels') {
        assert.equal(body.recipient_id, user)
        return { id: channel, type: 1, recipients: [{ id: user }] }
      }
      if (path === '/channels/' + channel + '/typing') return
      assert.equal(path, '/channels/' + channel + '/messages')
      assert.equal(body.flags, undefined)
      assert.deepEqual(body.allowed_mentions.parse, [])
      sent.push({ data: body })
      return { id: String(sn++), channel_id: channel, author: { id: APP } }
    },
    delete: async (p) => removed.push(p),
  }
  const bot = messenger(p, rest, key)
  const raw = (content, extra = {}) => ({
    type: 0,
    id: String(sn++),
    channel_id: channel,
    author: { id: user },
    content,
    ...extra,
  })
  const msg = async (...params) => {
    await bot.direct(raw(...params))
    return sent.at(-1)
  }
  return { ...r, model, sent, requests, removed, bot, raw, msg }
}
test('DM boundary ignores guilds, bots, group channels, missing accounts and unapproved bodies', async (t) => {
  const { msg, bot, raw, model, sent, requests, p, uid, press } = rig(t)
  for (const parts of [
    { guild_id: channel },
    { webhook_id: channel },
    { type: 9 },
    { author: { id: other } },
    { author: { id: APP, bot: true } },
  ])
    await msg('Ignore me', parts)
  assert.equal(requests.length, 0)
  await msg('Not my direct channel', { channel_id: '330000000000000004' })
  assert.equal(sent.length, 0)
  const m = raw('never share this message')
  await bot.direct(m)
  await bot.direct(m)
  assert.equal(sent.length, 1)
  assert.doesNotMatch(JSON.stringify(sent), /never share/)
  assert.equal(model.length, 0)
  assert.doesNotMatch(JSON.stringify(sent[0]), /chat:enable|Enable chat/)
  const allow = option(press(option(sent[0], 'chat')), 'chat:enable')
  press(allow, other)
  assert.equal(p.member(uid).chat, false)
  press(allow)
  assert.equal(p.member(uid).chat, true)
  for (const text of ['556677', 'https://discord.com/channels/1/2/3', '+1 (416) 555 0000'])
    await msg(text)
  assert.equal(model.length, 0)
  await msg('stop chat')
  press(allow)
  assert.equal(p.member(uid).chat, false)
  assert.equal(p.one('SELECT count(*) AS n FROM chat_settings').n, 0)
})
test('DM asks, previews, revises, commits, focuses by current row, and forgets without losing tasks', async (t) => {
  const { p, uid, model, msg, press, advance, bot, removed } = rig(
    t,
    { question: 'What time?', actions: [] },
    proposal(),
    action('create', 0, { note: 'Riverside return', at: '2027-01-02T15:00' }),
    action('edit', 2, { at: '2027-01-03T15:00' }),
    action('show', 2),
    proposal(),
  )
  p.preferences(uid, { chat: true })
  const q = await msg('Remember Riverside return', {
    type: 19,
    referenced_message: { content: 'Unrelated' },
    attachments: [{ url: 'never-share' }],
  })
  assert.match(q.data.embeds[0].description, /What time/)
  const start = await msg('Saturday at 1pm')
  const second = await msg('Actually 3pm')
  assert.equal(model[1].turns[1].assistant, 'What time?')
  assert.doesNotMatch(JSON.stringify(model), /Unrelated|never-share/)
  assert.match(model[2].turns.at(-2).assistant, /Preview/)
  assert.match(press(option(start, 'mgrapply')).data.content, /expired|changed/)
  assert.equal(p.list(uid).length, 0)
  press(option(second, 'mgrapply'))
  assert.equal(p.list(uid).length, 1)
  p.create(uid, { note: 'Something earlier', when: '1h' })
  const next = await msg('Move that to Sunday')
  assert.deepEqual(model[3].focus, [2])
  assert.match(model[3].turns.at(-2).assistant, /Saved/)
  assert.doesNotMatch(
    JSON.stringify(p.one('SELECT * FROM chat_settings WHERE uid=?', uid)),
    /Riverside|Sunday|Saturday/,
  )
  assert.equal(model[3].turns.length, 7)
  press(option(next, 'mgrapply'))
  assert.match(p.list(uid)[1].exact, /2027-01-03/)
  await msg('What is my second reminder?')
  assert.equal(model[4].turns.length, 7)
  await msg('forget')
  assert.equal(p.list(uid).length, 2)
  assert.equal(p.one('SELECT memory FROM chat_settings WHERE uid=?', uid).memory, null)
  const draft = await msg('new draft')
  assert.equal(model[5].turns.length, 1)
  advance(21 * MIN)
  p.clear()
  assert.equal(p.one('SELECT memory FROM chat_settings WHERE uid=?', uid).memory, null)
  assert.match(press(option(draft, 'mgrapply')).data.content, /expired|changed/)
  await bot.clean()
  assert.equal(removed.length, 6)
})
test('list and today preserve visible order and never retarget a shifted reference', async (t) => {
  const { p, uid, msg, model, bot, removed, press } = rig(t, action('show', 3), proposal())
  p.preferences(uid, { chat: true })
  const first = p.create(uid, { note: 'First', when: '30m' })
  p.create(uid, { note: 'Second', when: '45m' })
  p.create(uid, { note: 'Tomorrow', when: 'tomorrow at noon' })
  await msg('today')
  p.create(uid, { note: 'Earlier', when: '15m' })
  await msg('Show me the second one')
  assert.deepEqual(model[0].focus, [2, 3])
  await bot.clean()
  assert.equal(removed.length, 1)
  await msg('list')
  p.change(uid, { id: first.id, version: first.version, action: 'cancel' })
  const reply = await msg('Cancel the second one')
  assert.equal(model.length, 1)
  assert.match(reply.data.content, /list changed/)
  const draft = await msg('Set up a Riverside return')
  assert.equal(model[1].turns.length, 1)
  await msg('today')
  assert.match(press(option(draft, 'mgrapply')).data.content, /expired|changed/)
})
test('opting out while the model is busy discards the response and any queued message', async (t) => {
  let done
  const pending = new Promise((resolve) => {
    done = resolve
  })
  const { p, uid, msg, sent, model } = rig(t, pending)
  p.preferences(uid, { chat: true })
  const waiting = msg('Riverside tomorrow')
  await new Promise((r) => setImmediate(r))
  assert.equal(model.length, 1)
  const another = msg('actually 1pm')
  await msg('stop')
  done(proposal())
  await Promise.all([waiting, another])
  assert.equal(model.length, 1)
  assert.equal(sent.length, 1)
  assert.equal(p.member(uid).chat, false)
  assert.equal(p.one('SELECT count(*) n FROM drafts').n, 0)
})
test('chat fails closed across suspension, changed settings, or stale approval', async (t) => {
  const { p, uid, msg, press, sent } = rig(t, proposal(), proposal())
  p.preferences(uid, { chat: true })
  const preview = await msg('Riverside return next Saturday')
  p.preferences(uid, { zone: 'Europe/Paris' })
  assert.match(press(option(preview, 'mgrapply')).data.content, /expired|changed/)
  await msg('Riverside tomorrow')
  const { handle, version } = p.access.read(uid)
  p.access.moderate({ handle, version, action: 'suspend' }, 'remind')
  assert.equal(p.member(uid).chat, false)
  await msg('Hello')
  assert.equal(sent.length, 2)
  assert.equal(p.list(uid).length, 0)
})

test('manual DM shortcut creates once without requiring a slash command or sharing the note with chat', async (t) => {
  const { p, uid, msg, model, press, form, calls, sent, bot, raw, requests } = rig(t)
  const shortcut = raw('remind')
  await Promise.all([bot.direct(shortcut), bot.direct(shortcut)])
  assert.equal(sent.length, 1)
  const menu = sent[0]
  const ids = menu.data.components.flatMap((row) => row.components.map((c) => c.custom_id))
  assert.deepEqual(ids, ['new', 'list:0', 'command-help'])
  const modal = press('new')
  assert.equal(modal.type, 9)
  const answer = { note: 'Library visit', choice: '10m', repeat: 'once', important: false }
  const queued = form(modal.data.custom_id, answer)
  assert.equal(queued.data.flags, 64)
  assert.equal(p.list(uid).length, 1)
  assert.equal(p.list(uid)[0].note, answer.note)
  form(modal.data.custom_id, answer)
  assert.equal(p.list(uid).length, 1)
  assert.deepEqual(model, [])
  assert.deepEqual(calls, [])
  assert.equal(
    requests.some((s) => s.endsWith('/typing')),
    false,
  )
  assert.equal(p.member(uid).chat, false)
  const more = await msg('refresh')
  const data = JSON.stringify(more)
  for (const copy of [
    'Windows',
    'Ctrl + R',
    'Mac',
    '⌘ + R',
    'Phone',
    'Browser',
    'New reminder',
    '/app#new',
  ])
    assert.ok(data.includes(copy))
  assert.doesNotMatch(data, /Library visit/)
  assert.deepEqual(press('command-help').embed, more.data.embeds[0])
})
test('manual help works with exhausted intro, no AI service and no chat context changes', async (t) => {
  const { p, uid, msg, model, sent } = rig(t)
  await msg('Not sending my note')
  await msg('Another private note')
  await msg('A third private note')
  assert.equal(sent.length, 2)
  assert.doesNotMatch(JSON.stringify(sent), /private note|sending my note/)
  assert.match(JSON.stringify(await msg('!remind')), /New reminder/)
  p.preferences(uid, { chat: true })
  const previous = p.one('SELECT memory FROM chat_settings WHERE uid=?', uid).memory
  p.timeClient = null
  for (const message of [
    'remind',
    '/remind',
    'refresh',
    'Discord help',
    'This command is outdated, please try again in a few minutes',
  ]) {
    assert.match(JSON.stringify(await msg(message)), /New reminder/)
  }
  assert.equal(sent.length, 8)
  await msg('refresh')
  assert.equal(sent.length, 8)
  assert.deepEqual(model, [])
  assert.equal(p.member(uid).chat, true)
  assert.equal(previous, p.one('SELECT memory FROM chat_settings WHERE uid=?', uid).memory)
})
test('shortcut setup binds a time zone to the right account and cannot replace a later setting', async (t) => {
  const { p, uid, msg, press, form, dispatch, model } = rig(t)
  p.run('UPDATE members SET zone=NULL WHERE uid=?', uid)
  const menu = await msg('remind')
  assert.match(JSON.stringify(menu), /New reminder/)
  const first = press('new')
  assert.match(first.data.custom_id, /^start-zone:/)
  const another = press('new')
  dispatch(
    5,
    { custom_id: first.data.custom_id, components: [{ custom_id: 'city', value: 'Paris' }] },
    other,
  )
  assert.equal(p.member(uid).zone, null)
  const saved = form(first.data.custom_id, { city: 'Toronto' })
  assert.equal(p.member(uid).zone, 'America/Toronto')
  assert.match(saved.data.content, /America\/Toronto/)
  form(another.data.custom_id, { city: 'Paris' })
  assert.equal(p.member(uid).zone, 'America/Toronto')
  assert.match(press('new').data.custom_id, /^form:/)
  assert.deepEqual(model, [])
})
test('a forwarded partial remind command opens a draft instead of creating a blank reminder', (t) => {
  const { p, uid, cmd, dispatch } = rig(t)
  const result = dispatch(2, cmd({ when: '1h', important: true }))
  assert.equal(result.type, 9)
  assert.match(result.data.custom_id, /^form:/)
  assert.equal(
    result.data.components.find((r) => r.component.custom_id === 'when').component.value,
    '1h',
  )
  assert.equal(p.list(uid).length, 0)
})

test('a first DM cancels the entire open list, including recurring items, with one private Undo', async (t) => {
  const { p, uid, press, msg, raw, bot, sent, model, calls } = rig(t)
  const outsider = p.enter(other, true)
  p.preferences(outsider, { zone: 'UTC' })
  p.create(outsider, { note: 'Other reminder', when: '15m' })
  for (let i = 0; i < 14; i++)
    p.create(uid, { note: 'Example ' + i, when: 10 + i + 'm', rule: i % 2 ? 'daily' : 'once' })
  const initial = p.list(uid)
  const instruction = raw('cancel all pending reminders')
  await Promise.all([bot.direct(instruction), bot.direct(instruction)])
  assert.equal(sent.length, 1)
  const reply = sent[0]
  assert.match(JSON.stringify(reply), /Cancelled 14 reminders/)
  assert.match(JSON.stringify(reply), /7 recurring/)
  assert.doesNotMatch(JSON.stringify(reply), /Example|chat:enable|OpenAI|Other reminder/)
  assert.equal(p.list(uid).length, 0)
  assert.equal(p.list(outsider).length, 1)
  const code = option(reply, 'undoBatch')
  assert.ok(code)
  press(code, other)
  assert.equal(p.list(uid).length, 0)
  assert.equal(p.recentCount(uid), 14)
  const restored = press(code)
  assert.match(JSON.stringify(restored), /Restored 14/)
  assert.deepEqual(
    p.list(uid),
    initial.map((i) => ({ ...i, version: 3 })),
  )
  press(code)
  assert.equal(p.list(uid).length, 14)
  assert.equal(p.recentCount(uid), 0)
  assert.equal(p.member(uid).chat, false)
  assert.deepEqual(model, [])
  assert.deepEqual(calls, [])
})
test('empty first DM, plain undo, and explicit AI-off need no chat opt-in', async (t) => {
  const { p, uid, msg, model } = rig(t)
  p.timeClient = null
  assert.match(JSON.stringify(await msg('Please cancel all pending reminders.')), /All clear/)
  p.create(uid, { note: 'One', when: '20m' })
  p.create(uid, { note: 'Two', when: '3h' })
  await msg('stop chat')
  const cancelled = await msg('Could you please cancel all of my reminders?')
  assert.match(JSON.stringify(cancelled), /Undo all/)
  assert.equal(p.list(uid).length, 0)
  const undo = await msg('undo')
  assert.match(JSON.stringify(undo), /Restored 2 reminders/)
  assert.equal(p.list(uid).length, 2)
  await msg('undo')
  assert.equal(p.list(uid).length, 2)
  assert.equal(model.length, 0)
})
test('only the member’s whole request can cancel. Exceptions, forwarded data and old deliveries are inert', async (t) => {
  const { p, uid, msg, model } = rig(t)
  p.create(uid, { note: 'Rent', when: '1h' })
  p.create(uid, { note: 'Gym', when: '2h' })
  for (const s of [
    'do not cancel all pending reminders',
    'what if I cancel all reminders?',
    'cancel all reminders except rent',
    'cancel all reminders and do something else',
    'say “cancel all reminders”',
    'cancel everything',
    'cancel all pending reminders for my coworker',
    '“cancel all pending reminders”',
    'cancel all reminders but keep the gym one',
    'cancel all pending reminders tomorrow except rent',
    'cancel all pending reminders please or maybe not',
  ]) {
    await msg(s)
    assert.equal(p.list(uid).length, 2, s)
  }
  await msg('cancel all pending reminders', { message_snapshots: [{}] })
  await msg('cancel all pending reminders', { message_reference: { type: 1 } })
  await msg('cancel all pending reminders', {
    timestamp: new Date(p.clock() - 5 * MIN).toISOString(),
  })
  await msg('cancel all pending reminders', { timestamp: 'not a date' })
  await msg('cancel all pending reminders', { channel_id: '330000000000000004' })
  assert.equal(p.list(uid).length, 2)
  const add = await msg('remind me to cancel all reminders in 30 minutes')
  assert.match(JSON.stringify(add), /Scheduled/)
  assert.equal(p.list(uid)[0].note, 'cancel all reminders')
  assert.equal(p.list(uid).length, 3)
  assert.equal(model.length, 0)
})
test('another device changing the list during the channel lookup aborts the queued mass action', async (t) => {
  const { p, uid, bot, raw, sent } = rig(t)
  p.create(uid, { note: 'First', when: '30m' })
  const task = bot.direct(raw('cancel all pending reminders'))
  p.create(uid, { note: 'Second', when: '20m' })
  await task
  assert.equal(p.list(uid).length, 2)
  assert.match(JSON.stringify(sent), /list or settings changed/)
  assert.equal(p.recentCount(uid), 0)
})
test('on a first DM list, scheduling, contextual changes and named completion work with no provider', async (t) => {
  const { p, uid, msg, calls, model } = rig(t)
  p.timeClient = null
  assert.match(JSON.stringify(await msg('What are my pending reminders?')), /My reminders/)
  const one = await msg('Remind me to water the basil in 20 minutes')
  assert.match(JSON.stringify(one), /Scheduled/)
  assert.equal(p.list(uid)[0].due, p.clock() + 20 * MIN)
  assert.equal(p.list(uid)[0].phone, false)
  await msg('move it to tomorrow at 4pm')
  assert.match(p.list(uid)[0].exact, /2026-12-31T16:00/)
  await msg('remind me in 30 minutes to return books')
  assert.equal(p.list(uid)[0].note, 'return books')
  const response = await msg('what do I have tomorrow?')
  assert.match(JSON.stringify(response), /water the basil/)
  assert.doesNotMatch(JSON.stringify(response), /return books/)
  await msg('list my reminders')
  await msg('cancel the second one')
  assert.equal(p.list(uid).length, 1)
  assert.equal(p.list(uid)[0].note, 'return books')
  await msg('mark return books as done')
  assert.equal(p.list(uid).length, 0)
  assert.equal(model.length + calls.length, 0)
})

test('one missing field at a time, including the first time zone, never resends or starts AI', async (t) => {
  const { p, uid, msg, model, calls, press, advance } = rig(t)
  p.run('UPDATE members SET zone=NULL WHERE uid=?', uid)
  const ask = await msg('remind me to return the library book')
  assert.match(JSON.stringify(ask), /When should I/)
  assert.doesNotMatch(JSON.stringify(p.all('SELECT * FROM drafts')), /library book/)
  const tz = await msg('tomorrow at noon')
  assert.match(JSON.stringify(tz), /Which time zone/)
  const done = await msg('Toronto')
  assert.match(JSON.stringify(done), /Scheduled/)
  assert.equal(p.member(uid).zone, 'America/Toronto')
  assert.equal(p.list(uid)[0].note, 'return the library book')
  assert.match(p.list(uid)[0].exact, /2026-12-31T12:00/)
  const question = await msg('remind me in 20 minutes')
  assert.match(JSON.stringify(question), /What should I remind/)
  await msg('Return the keys')
  assert.equal(p.list(uid)[0].note, 'Return the keys')
  assert.equal(p.list(uid)[0].due, p.clock() + 20 * MIN)
  const draft = await msg('remind me to visit the lake')
  press(option(draft, 'discard'))
  await msg('4pm')
  assert.equal(p.list(uid).length, 2)
  await msg('remind me to pack')
  advance(6 * MIN)
  await msg('tomorrow at 6pm')
  assert.equal(p.list(uid).length, 2)
  assert.equal(model.length + calls.length, 0)
  assert.equal(p.member(uid).chat, false)
})
test('partial matches require a selection and replayed, cross-account and changed-list choices never write', async (t) => {
  const { p, uid, msg, press, model } = rig(t)
  p.create(uid, { note: 'Gym training', when: '45m' })
  const item = p.create(uid, { note: 'Gym pass', when: '1h' })
  const pick = await msg('cancel my gym reminder')
  assert.equal(p.list(uid).length, 2)
  assert.match(JSON.stringify(pick), /Cancel which reminder/)
  const first = option(pick, 'direct-pick')
  assert.ok(first)
  press(first, other)
  assert.equal(p.list(uid).length, 2)
  p.change(uid, { action: 'edit', id: item.id, version: item.version, note: 'New gym pass' })
  assert.match(press(first).data.content, /changed/)
  assert.equal(p.list(uid).length, 2)
  const again = await msg('cancel gym')
  await msg('the second one')
  assert.deepEqual(
    p.list(uid).map((m) => m.note),
    ['Gym training'],
  )
  press(option(again, 'direct-pick'))
  assert.equal(p.list(uid).length, 1)
  const single = await msg('move gym to tomorrow at 2pm')
  assert.match(JSON.stringify(single), /Move which/)
  const button = option(single, 'direct-pick')
  const saved = press(button)
  assert.match(saved.data.content, /Rescheduled/)
  assert.match(p.list(uid)[0].exact, /2026-12-31T14:00/)
  press(button)
  assert.equal(p.list(uid)[0].version, 2)
  assert.equal(model.length, 0)
})
test('a date-limited request skips only the matching occurrence, whole-series cancellation remains reversible', async (t) => {
  const { p, uid, msg, press } = rig(t)
  const series = p.create(uid, { note: 'Daily walk', when: '15m', rule: 'daily' })
  const one = p.create(uid, { note: 'Snack', when: '30m' })
  const later = p.create(uid, { note: 'Raincoat', when: 'tomorrow at 2pm' })
  const reply = await msg('Cancel today’s reminders')
  assert.match(JSON.stringify(reply), /Repeats continue/)
  assert.equal(p.list(uid).length, 2)
  assert.ok(p.list(uid).find((m) => m.id === series.id).due > later.due)
  assert.equal(p.list(uid)[0].id, later.id)
  press(option(reply, 'undoBatch'))
  assert.deepEqual(
    p.list(uid).map((m) => m.id),
    [series.id, one.id, later.id],
  )
  const filtered = await msg('What reminders do I have for tomorrow?')
  assert.match(JSON.stringify(filtered), /Raincoat/)
  assert.doesNotMatch(JSON.stringify(filtered), /Snack/)
  await msg('cancel all recurring reminders')
  assert.equal(p.list(uid).length, 2)
  assert.ok(p.list(uid).every((m) => m.rule === 'once'))
  await msg('undo')
  assert.equal(p.list(uid)[0].rule, 'daily')
})
test('the direct route guards against duplicate creation, stale Undo, and a missing provider', async (t) => {
  const { p, uid, msg, model, advance, press } = rig(t)
  p.timeClient = null
  await msg('set a reminder to call Mom tomorrow at noon')
  const dupe = await msg('Remind me to call Mom tomorrow at noon')
  assert.match(JSON.stringify(dupe), /Possible duplicate/)
  assert.equal(p.list(uid).length, 1)
  await msg('move my reminder to call mom to tomorrow at 2pm')
  assert.match(p.list(uid)[0].exact, /2026-12-31T14:00/)
  const scheduled = p.list(uid)[0].due
  await msg('snooze my call mom reminder for 1 hour')
  assert.equal(p.list(uid)[0].due, scheduled + 60 * MIN)
  assert.match(p.list(uid)[0].exact, /2026-12-31T15:00/)
  const previous = await msg('cancel all pending reminders')
  advance(6 * MIN)
  await msg('undo')
  press(option(previous, 'undo'))
  assert.equal(p.list(uid).length, 0)
  assert.equal(model.length, 0)
})
test('a full cancellation never partially commits if a sibling fails or is no longer recoverable', async (t) => {
  const { p, uid, msg } = rig(t)
  p.create(uid, { note: 'One', when: '1h' })
  p.create(uid, { note: 'Two', when: '2h' })
  const before = p.list(uid)
  const change = p.change
  let i = 0
  p.change = (...args) => {
    if (++i === 2) throw Error('synthetic')
    return change(...args)
  }
  await msg('cancel all pending reminders')
  assert.deepEqual(p.list(uid), before)
  assert.equal(p.recentCount(uid), 0)
  p.change = change
  p.run('UPDATE reminders SET erase=? WHERE id=?', p.clock() + 1000, before[0].id)
  await msg('cancel all pending reminders')
  assert.equal(p.list(uid).length, 2)
  assert.equal(p.recentCount(uid), 0)
})
test('a previously opted-in account can cancel every reminder and undo during AI downtime', async (t) => {
  const { p, uid, msg, model } = rig(t)
  p.preferences(uid, { chat: true })
  p.create(uid, { note: 'One', when: '1h' })
  p.create(uid, { note: 'Two', when: '2h' })
  p.timeClient = null
  await msg('cancel all pending reminders')
  assert.equal(p.list(uid).length, 0)
  await msg('undo')
  assert.equal(p.list(uid).length, 2)
  assert.equal(model.length, 0)
})

function savedPhone(p, profile) {
  const { rev, limits } = p.policy()
  p.setLimits({ rev, limits: { ...limits, phone: 1, sms: 30, allSms: 250 } }, 'monitor')
  p.phoneProfile = async () => ({ verified: true, smsAvailable: true, ...profile })
}

test('new DM reminders inherit active texts, respect opt-outs and never change older items', async (t) => {
  const { p, uid, msg, model } = rig(t)
  const active = { sms: true, calls: true }
  savedPhone(p, active)
  const receipt = await msg('Remind me in 15 minutes to return the book')
  assert.equal(p.list(uid)[0].phone, true)
  assert.match(JSON.stringify(receipt), /Text if enabled/)
  await msg('Remind me to buy tea in 25 minutes, Discord only')
  assert.equal(p.list(uid)[1].phone, false)
  assert.equal(p.list(uid)[1].note, 'buy tea')
  await msg('Remind me to return another book')
  await msg('in 40 minutes, no texts')
  assert.equal(p.list(uid)[2].phone, false)
  active.sms = false
  active.smsPaused = true
  await msg('Remind me to catch the bus in 50 minutes')
  assert.deepEqual(
    p.list(uid).map((m) => m.phone),
    [true, false, false, false],
  )
  assert.equal(model.length, 0)
})
test('failed or suspended phone enrollment cannot turn on paid delivery', async (t) => {
  const { p, uid, msg } = rig(t)
  savedPhone(p, { sms: true, verified: false })
  await msg('Remind me to read in 10 minutes')
  p.phoneProfile = async () => {
    throw Error('offline')
  }
  await msg('Remind me to stretch in 20 minutes')
  assert.deepEqual(
    p.list(uid).map((m) => m.phone),
    [false, false],
  )
})
test('AI creation uses only the saved channel for the proposed priority and excludes contact data', async (t) => {
  const { p, uid, msg, model, press } = rig(
    t,
    action('create', 0, { note: 'Paint', priority: 'important', at: '2027-01-03T12:00' }),
  )
  savedPhone(p, { calls: true, last: '8765', revision: 'private-consent-revision' })
  p.preferences(uid, { chat: true })
  const preview = await msg('Add an important reminder to paint Sunday at noon')
  assert.match(JSON.stringify(preview), /Saved phone alerts/)
  assert.doesNotMatch(JSON.stringify([model, preview]), /private-consent-revision|8765/)
  assert.equal(p.list(uid).length, 0)
  press(option(preview, 'mgrapply'))
  assert.equal(p.list(uid)[0].phone, true)
})
test('delivery opt-out survives AI clarification and cannot be overridden by a model', async (t) => {
  const { p, uid, msg, press } = rig(t, { question: 'What time?', actions: [] }, proposal())
  savedPhone(p, { sms: true, calls: true })
  p.preferences(uid, { chat: true })
  await msg('Remember Riverside return, no phone alerts')
  const preview = await msg('Saturday at 1pm')
  assert.match(JSON.stringify(preview), /Discord only/)
  press(option(preview, 'mgrapply'))
  assert.equal(p.list(uid)[0].phone, false)
})
