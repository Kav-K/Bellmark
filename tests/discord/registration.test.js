'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { install } = require('../../src/discord/registration')
const { commands } = require('../../src/discord/commands')
const { APP } = require('../../src/shared/constants')
const base = '/applications/' + APP + '/commands'

function harness() {
  let id = 210000000000000000n
  const next = () => String(++id)
  const rows = structuredClone(commands)
    .map((c) => ({
      ...c,
      application_id: APP,
      id: next(),
      version: next(),
      contexts: [1, 2, 0],
      dm_permission: true,
      nsfw: false,
      default_member_permissions: null,
      name_localizations: null,
      description_localizations: null,
      description: c.description || '',
      options: (c.options || []).map((o) => ({
        ...o,
        required: o.required || false,
        autocomplete: o.autocomplete || false,
        name_localizations: null,
        description_localizations: null,
        choices: (o.choices || []).map((k) => ({ ...k, name_localizations: null })),
      })),
    }))
    .reverse()
  const me = { name: 'Bellmark', id: APP, bot_public: true }
  const writes = []
  const api = {
    get: async (path) => {
      if (path === '/oauth2/applications/@me') return me
      assert.equal(path, base + '?with_localizations=true')
      return structuredClone(rows)
    },
    patch: async (path, { body }) => {
      const row = rows.find((c) => path === base + '/' + c.id)
      assert.ok(row)
      writes.push(['patch', row.name, structuredClone(body)])
      Object.assign(row, structuredClone(body), { version: next() })
      return structuredClone(row)
    },
    post: async (path, { body }) => {
      assert.equal(path, base)
      assert.ok(!rows.some((c) => c.name === body.name))
      writes.push(['post', body.name])
      const row = { ...structuredClone(body), id: next(), application_id: APP, version: next() }
      rows.push(row)
      return structuredClone(row)
    },
  }
  return { me, api, rows, writes, remind: rows.find((c) => c.name === 'remind') }
}
test('unchanged deployments never write to Discord, even on repeated explicit syncs', async () => {
  const { api, rows, writes } = harness()
  const before = structuredClone(rows)
  for (let i = 0; i < 6; i++) {
    const { names, changed } = await install(api, { apply: i % 2 === 1 })
    assert.equal(names.length, commands.length)
    assert.deepEqual(changed, [])
  }
  assert.deepEqual(rows, before)
  assert.deepEqual(writes, [])
})
test('drift fails the read-only check and an explicit sync patches only the changed command in place', async () => {
  const { api, remind, rows, writes } = harness()
  const previous = remind.id
  const version = remind.version
  remind.options.find((o) => o.name === 'thing').max_length = 92
  const others = structuredClone(rows.filter((c) => c.id !== previous))
  await assert.rejects(install(api), /differ/)
  assert.deepEqual(writes, [])
  assert.deepEqual((await install(api, { apply: true })).changed, ['remind'])
  assert.deepEqual(writes, [
    ['patch', 'remind', { options: commands.find((c) => c.name === 'remind').options }],
  ])
  assert.equal(remind.id, previous)
  assert.notEqual(remind.version, version)
  assert.deepEqual(
    rows.filter((c) => c.id !== previous),
    others,
  )
  await install(api, { apply: true })
  assert.equal(writes.length, 1)
})
test('one missing command and one incorrect description do not disturb the remaining commands', async () => {
  const { api, rows, writes } = harness()
  rows.splice(
    rows.findIndex((c) => c.name === 'today'),
    1,
  )
  rows.find((c) => c.name === 'manage').description = 'Out of date'
  await assert.rejects(install(api), /differ/)
  await install(api, { apply: true })
  assert.deepEqual(writes, [
    ['patch', 'manage', { description: commands.find((c) => c.name === 'manage').description }],
    ['post', 'today'],
  ])
  await install(api)
  assert.equal(writes.length, 2)
})
test('type, scope, choices, translated content and ownership checks precede any write', async () => {
  for (const tamper of [
    (x) => (x.me.bot_public = false),
    (x) => (x.me.id = 'other'),
    (x) => (x.me.name = 'another app'),
    (x) => x.rows.push({ ...x.remind }),
    (x) => (x.rows[0].application_id = 'other'),
    (x) => (x.rows[0].name = 'foreign'),
    (x) => (x.rows[0].type = 2),
    (x) => (x.rows[0].id = x.remind.id),
    (x) => (x.rows[0].version = 'missing'),
    (x) => (x.remind.default_member_permissions = '4'),
    (x) => (x.remind.nsfw = true),
    (x) => (x.remind.options[0].description_localizations = { de: 'Nur lesen' }),
    (x) =>
      (x.remind.options.find((o) => o.name === 'repeat').choices[0].name_localizations = {
        fr: 'Une fois',
      }),
  ]) {
    const x = harness()
    x.remind.description = 'changed'
    tamper(x)
    await assert.rejects(install(x.api, { apply: true }))
    assert.deepEqual(x.writes, [])
  }
  for (const tamper of [
    (c) => c.contexts.pop(),
    (c) => (c.integration_types = [0]),
    (c) => c.options.reverse(),
    (c) => (c.options[0].required = false),
    (c) => (c.options[1].autocomplete = false),
    (c) => c.options[2].choices.reverse(),
    (c) => (c.options[2].choices[0].value = 'wrong'),
    (c) => (c.options[0].min_length = 0),
  ]) {
    const x = harness()
    tamper(x.remind)
    await assert.rejects(install(x.api), /differ/)
    assert.deepEqual(x.writes, [])
    await install(x.api, { apply: true })
    assert.equal(x.writes.length, 1)
    await install(x.api)
  }
})
test('concurrent registration and partial provider responses stop the sync', async () => {
  const x = harness()
  x.remind.description = 'old'
  const get = x.api.get
  let calls = 0
  x.api.get = async (path) => {
    if (path.startsWith(base) && ++calls === 2) x.remind.version = '210000000000000109'
    return get(path)
  }
  await assert.rejects(install(x.api, { apply: true }), /during registration/)
  assert.deepEqual(x.writes, [])
  const y = harness()
  y.remind.description = 'old'
  y.api.patch = async () => y.remind
  await assert.rejects(install(y.api, { apply: true }), /could not be verified/)
  const z = harness()
  z.remind.description = 'old'
  const patch = z.api.patch
  z.api.patch = async (...args) => {
    z.rows[0].version = '210000000000000117'
    return patch(...args)
  }
  await assert.rejects(install(z.api, { apply: true }), /ID or version/)
})
