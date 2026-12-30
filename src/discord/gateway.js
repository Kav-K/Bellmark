'use strict'

// No Gateway intents. Pass interactions through the allowlist before invoking any handler.

const { publicKey } = require('./events')
const { intake } = require('./intake')
const { classify, messenger } = require('./messages')
const { api } = require('./registration')
const { APP, MIN } = require('../shared/constants')
const { id } = require('../shared/crypto')
const { check, validSnow } = require('../shared/validation')

const { WebSocketManager } = require('@discordjs/ws')
function gateway(planner, token, key) {
  const rest = api(token),
    messages = messenger(planner, rest, key)
  const socket = new WebSocketManager({ rest, token, intents: 0, shardCount: 1 })
  let eventKey = null
  let up = false,
    readyAt = null,
    lastAck = null,
    started = Date.now(),
    stopped = false
  const live = () => {
    up = true
    readyAt = lastAck = Date.now()
  }
  socket.on('ready', ({ data }) => {
    if (data.user.id === APP) {
      live()
      planner.inc('gateway_ready')
    }
  })
  socket.on('resumed', () => {
    live()
    planner.inc('gateway_resumed')
  })
  socket.on('heartbeat', () => {
    lastAck = Date.now()
  })
  socket.on('closed', () => {
    up = false
    if (!stopped) planner.inc('disconnect')
  })
  socket.on('error', () => {
    if (!stopped) planner.inc('gateway_error')
  })
  socket.on('dispatch', ({ data }) => {
    if (data.t !== 'INTERACTION_CREATE') return
    try {
      void messages.dispatch(intake(data.d)).catch(() => planner.inc('dispatch_error'))
    } catch {
      planner.inc('dispatch_error')
    }
  })
  function status() {
    return { connected: up && Date.now() - lastAck < 120000, readyAt, lastAck }
  }
  return {
    status,
    // Look up only an existing member selected by the scheduler. Never
    // accept a Discord ID or arbitrary destination from a dashboard.
    async lookup(uid) {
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
      let state = 'sent',
        address
      try {
        address = await messages.send(
          uid,
          {
            content:
              '**Your Bellmark DMs work.**\nA reminder will arrive here at your chosen time. Manage it with /reminders.',
          },
          id(),
        )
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
    eventKey: () => eventKey,
    start: async () => {
      const application = await rest.get('/applications/@me')
      check(application.id === APP)
      eventKey = publicKey(application.verify_key)
      return socket.connect()
    },
    stop: () => {
      stopped = true
      return socket.destroy()
    },
    stalled: () => !stopped && Date.now() - (lastAck || started) > 5 * MIN,
  }
}

module.exports = { gateway }
