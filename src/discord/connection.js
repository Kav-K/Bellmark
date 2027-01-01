'use strict'

// Gateway outages never own the lifetime of the website or delivery worker.
// Allow the Discord library to resume a disconnected shard before replacing it.
const { APP, MIN } = require('../shared/constants')
const { check } = require('../shared/validation')
const { vault } = require('../shared/crypto')
const { publicKey } = require('./events')

function connection(p, key, identify, makeSocket, dispatch) {
  const store = vault(key)
  const name = 'gateway-event-key/' + APP
  let cached = null,
    eventKey = null,
    active = null,
    stopped = false,
    failures = 0,
    after = 0
  // A service restart during a gateway outage must still accept signed revocations.
  // Cache the verified application's PUBLIC verification key, never the bot credential.
  try {
    const row = p.one('SELECT verification FROM gateway_identity WHERE app=?', APP)
    if (row) {
      const hex = store.open(name, row.verification)
      eventKey = publicKey(hex)
      cached = hex
    }
  } catch {
    p.inc('event_key_unavailable')
  }
  const own = (s) => s === active && !stopped && !s.failed
  function status() {
    const connected = !!active?.up && p.clock() - active.lastAck < 2 * MIN
    return { connected, readyAt: active?.readyAt ?? null, lastAck: active?.lastAck ?? null }
  }
  async function retire(s) {
    if (!s?.socket || s.retiring) return
    s.retiring = true
    try {
      await s.socket.destroy()
    } catch {
      if (!stopped) p.inc('gateway_close_error')
    }
  }
  async function connect(s, prior) {
    try {
      await retire(prior)
      if (!own(s)) return
      const app = await identify()
      if (!own(s)) return
      check(app.id === APP)
      const verification = publicKey(app.verify_key)
      if (app.verify_key !== cached) {
        p.run(
          'INSERT INTO gateway_identity(app,verification) VALUES(?,?) ON CONFLICT(app) DO UPDATE SET verification=excluded.verification',
          APP,
          store.seal(name, app.verify_key),
        )
        cached = app.verify_key
      }
      eventKey = verification
      s.identified = true
      const socket = makeSocket()
      s.socket = socket
      const on = (event, fn) =>
        socket.on(event, (...values) => {
          if (own(s)) fn(...values)
        })
      function live(metric) {
        failures = 0
        s.up = true
        s.readyAt = s.lastAck = p.clock()
        p.inc(metric)
      }
      on('ready', ({ data }) => {
        if (data.user.id === APP) live('gateway_ready')
      })
      on('resumed', () => live('gateway_resumed'))
      on('heartbeat', () => {
        if (s.up) s.lastAck = p.clock()
      })
      on('closed', () => {
        s.up = false
        p.inc('disconnect')
      })
      on('error', () => p.inc('gateway_error'))
      on('dispatch', ({ data }) => {
        if (!['MESSAGE_CREATE', 'INTERACTION_CREATE'].includes(data.t)) return
        try {
          Promise.resolve(dispatch(data)).catch(() => {
            if (own(s)) p.inc('dispatch_error')
          })
        } catch {
          p.inc('dispatch_error')
        }
      })
      await socket.connect()
    } catch {
      if (!own(s)) return
      p.inc('gateway_connect_error')
      s.up = false
      s.failed = true
      after = p.clock() + Math.min(5 * MIN, 15000 * 2 ** Math.min(failures++, 5))
      await retire(s)
    }
  }
  function maintain() {
    if (stopped || p.clock() < after) return
    const previous = active
    if (previous && !previous.failed && p.clock() - (previous.lastAck ?? previous.began) < 5 * MIN)
      return
    if (previous && !previous.failed) p.inc('gateway_stall')
    active = { began: p.clock(), identified: false, up: false }
    return connect(active, previous)
  }
  return {
    status,
    maintain,
    eventKey: () => eventKey,
    requireIdentity: () =>
      check(
        !stopped && active?.identified && !active.failed,
        'Discord is reconnecting. Try again shortly.',
        503,
      ),
    async stop() {
      stopped = true
      const previous = active
      active = null
      await retire(previous)
    },
  }
}
module.exports = { connection }
