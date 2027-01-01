'use strict'

// REST setup and guarded registration. Do not replace another app’s command set.

const { isDeepStrictEqual } = require('node:util')
const { commands } = require('./commands')
const { APP, ORIGIN } = require('../shared/constants')
const { check } = require('../shared/validation')

const { REST } = require('@discordjs/rest')
function api(token) {
  return new REST({
    version: '10',
    retries: 0,
    timeout: 8000,
    globalRequestsPerSecond: 30,
    userAgentAppendix: 'Bellmark/1.0',
  }).setToken(token)
}

const commandKey = (command) => JSON.stringify([command.type, command.name])
const identity = (s) => typeof s === 'string' && /^[1-9]\d{15,19}$/.test(s)

// Discord supplies optional false values, null localization maps and empty
// arrays on reads. Ignore those defaults, but preserve option and choice order.
// Do not import server-generated fields such as version into a write.
function normalize(part, level = 'command') {
  const value = { name: part.name }
  for (const field of ['name_localizations', 'description_localizations']) {
    if (part[field] && Object.keys(part[field]).length) value[field] = part[field]
  }
  if (level === 'choice') return { ...value, value: part.value }
  value.type = part.type
  value.description = part.description ?? ''
  if (part.options?.length) value.options = part.options.map((x) => normalize(x, 'option'))
  if (level === 'command') {
    value.contexts = [...(part.contexts || [])].sort()
    value.integration_types = [...(part.integration_types || [])].sort()
    value.default_member_permissions = part.default_member_permissions ?? null
    value.nsfw = part.nsfw ?? false
    if (part.default_permission === false) value.default_permission = false
    if (part.dm_permission === false) value.dm_permission = false
  } else {
    value.required = part.required ?? false
    value.autocomplete = part.autocomplete ?? false
    if (part.choices?.length) value.choices = part.choices.map((x) => normalize(x, 'choice'))
    if (part.channel_types?.length) value.channel_types = [...part.channel_types].sort()
    for (const key of ['min_length', 'max_length', 'min_value', 'max_value']) {
      if (part[key] != null) value[key] = part[key]
    }
  }
  return value
}

function safeIndex(rows) {
  const index = new Map(),
    ids = new Set()
  check(Array.isArray(rows), 'Could not read the global command list.')
  for (const item of rows) {
    check(
      item &&
        item.application_id === APP &&
        !item.guild_id &&
        identity(item.id) &&
        identity(item.version),
      'Invalid command owner or version.',
    )
    const key = commandKey(item)
    check(
      commands.some((c) => commandKey(c) === key) && !index.has(key) && !ids.has(item.id),
      'Duplicate or unrelated commands found. Registration halted.',
    )
    ids.add(item.id)
    index.set(key, item)
  }
  return index
}

// Never remove translations or silently change permissions in a schema update.
function translated(value) {
  return Boolean(
    value.name_localizations ||
    value.description_localizations ||
    value.options?.some(translated) ||
    value.choices?.some(translated),
  )
}
function differences(index) {
  return commands.flatMap((desired) => {
    const existing = index.get(commandKey(desired))
    if (!existing) return [{ desired }]
    const old = normalize(existing),
      next = normalize(desired)
    if (isDeepStrictEqual(old, next)) return []
    // Keep a manual gate on anything outside the schema Bellmark owns.
    check(
      !translated(old) &&
        old.default_member_permissions === null &&
        !old.nsfw &&
        old.default_permission !== false &&
        old.dm_permission !== false,
      'Check permissions or translations manually.',
    )
    const patch = {}
    for (const field of ['description', 'options', 'integration_types', 'contexts']) {
      if (!isDeepStrictEqual(old[field], next[field]))
        patch[field] = desired[field] ?? (field === 'options' ? [] : '')
    }
    return [{ desired, existing, patch }]
  })
}

// Ordinary releases are audit-only. Never bulk-overwrite the global list,
// delete and recreate an existing command, or refresh an unchanged version.
async function install(rest, { apply = false } = {}) {
  const me = await rest.get('/oauth2/applications/@me')
  check(
    me.id === APP && me.name === 'Bellmark' && me.bot_public !== false,
    'Wrong app or private bot.',
  )
  const base = '/applications/' + APP + '/commands'
  const read = async () => safeIndex(await rest.get(base + '?with_localizations=true'))
  const before = await read()
  const changes = differences(before)
  check(
    apply === true || !changes.length,
    'Discord definitions differ. Review the schema before running --apply.',
  )
  if (!changes.length) return { names: commands.map((c) => c.name), changed: [] }
  const changed = new Set()
  for (const { desired, existing, patch } of changes) {
    // A concurrent operator may have edited a command after our first read.
    // A POST with the same name can overwrite it. Stop and recompute instead.
    const latest = (await read()).get(commandKey(desired))
    check(
      existing?.id === latest?.id && existing?.version === latest?.version,
      'Command changed during registration. Check again.',
    )
    const result = existing
      ? await rest.patch(base + '/' + existing.id, { body: patch })
      : await rest.post(base, { body: desired })
    check(
      result?.application_id === APP &&
        commandKey(result) === commandKey(desired) &&
        (!existing || result.id === existing.id),
      'Unexpected command response.',
    )
    changed.add(commandKey(desired))
  }
  const after = await read()
  check(!differences(after).length, 'Command registration could not be verified.')
  for (const [key, row] of before) {
    const current = after.get(key)
    check(
      row.id === current?.id && (changed.has(key) || row.version === current.version),
      'Unexpected change to a command ID or version.',
    )
  }
  return { names: commands.map((c) => c.name), changed: changes.map((x) => x.desired.name) }
}

// Explicitly separate Discord's two installation events from both message
// access and command publication. Leave a working endpoint untouched.
async function installEvents(rest) {
  const url = ORIGIN + '/discord/events'
  const types = ['APPLICATION_DEAUTHORIZED', 'APPLICATION_AUTHORIZED']
  const route = '/applications/@me'
  const before = await rest.get(route)
  check(
    before.id === APP &&
      before.name === 'Bellmark' &&
      (!before.event_webhooks_url || before.event_webhooks_url === url) &&
      before.event_webhooks_status !== 3 &&
      (before.event_webhooks_types || []).every((x) => types.includes(x)),
    'Review the existing event subscriptions first.',
  )
  const both = (app) =>
    app.event_webhooks_types?.length === types.length &&
    types.every((t) => app.event_webhooks_types.includes(t))
  const body = {}
  if (before.event_webhooks_url !== url) body.event_webhooks_url = url
  if (before.event_webhooks_status !== 2) body.event_webhooks_status = 2
  if (!both(before)) body.event_webhooks_types = types
  if (Object.keys(body).length) await rest.patch(route, { body })
  const active = await rest.get(route)
  check(
    active.id === APP &&
      active.event_webhooks_url === url &&
      active.event_webhooks_status === 2 &&
      both(active),
    'Could not verify the installation events.',
  )
}
module.exports = { api, install, installEvents }
