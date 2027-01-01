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
  const allow = option(sent[0], 'chat:enable')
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
