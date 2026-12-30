'use strict'

const { intake } = require('../../src/discord/intake')
const { interact } = require('../../src/discord/interactions')
const { planner } = require('../../src/reminders/planner')
const { APP } = require('../../src/shared/constants')

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const who = '1255555555555555555',
  channel = '1222222222222222222',
  target = '1333333333333333333'
const actor = { id: who }
const core = {
  id: '1444444444444444444',
  type: 2,
  application_id: APP,
  token: 'synthetic-handle',
  context: 2,
  channel_id: channel,
  user: actor,
  authorizing_integration_owners: { 1: who },
}
const forbidden = () => {
  throw Error('Read unrelated data')
}
const denied = (keys) =>
  Object.fromEntries(keys.map((k) => [k, { get: forbidden, enumerable: true }]))
test('intake never reads the resolved message, selected author, embeds, files, guild, or private profile', (t) => {
  const p = planner(':memory:', randomBytes(32))
  t.after(() => p.db.close())
  const raw = {
    ...core,
    user: Object.defineProperties(
      { id: who },
      denied(['email', 'global_name', 'avatar', 'username']),
    ),
    data: { type: 3, name: 'Remind me', target_id: target },
  }
  Object.defineProperties(raw, denied(['message', 'channel', 'guild', 'attachments', 'tokenLog']))
  Object.defineProperties(
    raw.data,
    denied(['resolved', 'content', 'attachments', 'author', 'options', 'embeds']),
  )
  const i = intake(raw)
  assert.deepEqual(i.data, { type: 3, name: 'Remind me', target_id: target })
  const form = interact(p, i)
  assert.equal(form.type, 9)
  const uid = p.uidFor(who)
  const proposal = p.readDraft(uid, form.data.custom_id.split(':')[1])
  assert.deepEqual(proposal, { src: { guild: '@me', channel, message: target }, input: {} })
  const reply = intake({
    ...core,
    type: 5,
    id: '1455555555555555555',
    data: {
      custom_id: form.data.custom_id,
      components: [
        { component: { custom_id: 'when', value: 'in 2 hours' } },
        { component: { custom_id: 'note', value: 'Only the personal note' } },
        { component: { custom_id: 'important', value: true } },
        { component: { custom_id: 'unexpected', value: 'secret ignored' } },
      ],
    },
  })
  const result = interact(p, reply)
  assert.equal(result.data.flags, 64)
  const [saved] = p.list(uid)
  assert.equal(saved.note, 'Only the personal note')
  assert.equal(saved.important, true)
  assert.equal(saved.jump, 'https://discord.com/channels/@me/' + channel + '/' + target)
  assert.doesNotMatch(JSON.stringify(reply), /secret ignored/)
  for (const table of ['drafts', 'reminders', 'members', 'handled', 'queue']) {
    const rows = JSON.stringify(p.all('SELECT * FROM ' + table))
    for (const part of [target, who, channel, core.token, 'Only the personal note'])
      assert.equal(rows.includes(part), false)
  }
})
test('version and typing an autocomplete query do not enrol an account', (t) => {
  const p = planner(':memory:', randomBytes(32))
  t.after(() => p.db.close())
  p.measure = () => ({ checked: true, commit: '1'.repeat(40), bundleSHA256: '2'.repeat(64) })
  const r = interact(p, intake({ ...core, data: { name: 'version', type: 1 } }))
  assert.equal(r.data.flags, 64)
  assert.match(r.data.content, /1{40}/)
  const choice = interact(
    p,
    intake({
      ...core,
      id: '1555555555555555555',
      type: 4,
      data: {
        type: 1,
        name: 'remind',
        options: [
          { name: 'thing', value: 'private' },
          { name: 'when', value: 'in 45 minutes', focused: true },
        ],
      },
    }),
  )
  assert.equal(choice.type, 8)
  assert.ok(choice.data.choices.length > 0)
  assert.equal(p.all('SELECT * FROM members').length, 0)
})
test('component payloads drop any nested Discord message and irrelevant options', () => {
  const raw = {
    ...core,
    type: 3,
    data: { custom_id: 'list:0', values: ['ok'], resolved: { comments: 'unrelated' } },
    message: { content: 'unrelated' },
  }
  assert.doesNotMatch(JSON.stringify(intake(raw)), /unrelated/)
  const slash = intake({
    ...core,
    data: {
      type: 1,
      name: 'setup',
      options: [
        { name: 'anything_else', value: 'unrelated' },
        { name: 'timezone', value: 'Toronto' },
      ],
    },
  })
  assert.deepEqual(slash.data.options, [{ name: 'timezone', value: 'Toronto', focused: false }])
})
