'use strict'

// DIRECT_MESSAGES only. No guild messages or privileged message content intent.

const { connection } = require('./connection')
const { intake } = require('./intake')
const { classify, messenger } = require('./messages')
const { testDM } = require('./embeds')
const { api } = require('./registration')
const { id } = require('../shared/crypto')
const { check, validSnow } = require('../shared/validation')

const { WebSocketManager } = require('@discordjs/ws')
function gateway(planner, token, key) {
  const rest = api(token),
    messages = messenger(planner, rest, key)
  const link = connection(
    planner,
    key,
    () => rest.get('/applications/@me'),
    () => new WebSocketManager({ rest, token, intents: 1 << 12, shardCount: 1 }),
    (data) =>
      data.t === 'MESSAGE_CREATE' ? messages.direct(data.d) : messages.dispatch(intake(data.d)),
  )
  return {
    ...link,
    // Look up only an existing member selected by the scheduler. Never
    // accept a Discord ID or arbitrary destination from a dashboard.
    async lookup(uid) {
      link.requireIdentity()
      const discordId = planner.who(uid)
      check(validSnow(discordId))
      const user = await rest.get('/users/' + discordId)
      check(user?.id === discordId && !user.bot)
      return { username: user.username, display: user.global_name }
    },
    dm: messages.dm,
    briefing: messages.briefing,
    clean: messages.clean,
    async test(uid) {
      link.requireIdentity()
      let state = 'sent',
        address
      try {
        address = await messages.send(uid, testDM(), id())
      } catch (e) {
        state = classify(e) === 'blocked' ? 'blocked' : 'failed'
      }
      planner.run('UPDATE members SET dmState=? WHERE uid=?', state, uid)
      planner.inc('test_' + state)
      return {
        result: state,
        ...(address && {
          jump: 'https://discord.com/channels/@me/' + address.channel + '/' + address.message,
        }),
      }
    },
  }
}

module.exports = { gateway }
