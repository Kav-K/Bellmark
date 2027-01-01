'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { EventEmitter } = require('node:events')
const { APP, MIN } = require('../../src/shared/constants')
const { planner } = require('../../src/reminders/planner')
const { connection } = require('../../src/discord/connection')
const { publicKey } = require('../../src/discord/events')
function gatewayFixture(t) {
  let now = Date.parse('2027-01-01T02:00:00Z')
  const key = randomBytes(32)
  const p = planner(':memory:', key, () => now)
  t.after(() => p.db.close())
  const sockets = [],
    received = []
  const app = { id: APP, verify_key: randomBytes(32).toString('hex') }
  function connect(identify = async () => app, begin = async () => {}) {
    return connection(
      p,
      key,
      identify,
      () => {
        const socket = new EventEmitter()
        socket.connect = begin
        socket.destroy = async () => {
          socket.destroyed = true
        }
        sockets.push(socket)
        return socket
      },
      (payload) => received.push(payload.t),
    )
  }
  return { p, sockets, received, app, connect, elapse: (ms) => (now += ms) }
}
test('Cold start backs off, caches only a verified event key and fences retired shards', async (t) => {
  const { p, connect, app, sockets, received, elapse } = gatewayFixture(t)
  let requests = 0
  const discord = connect(async () => {
    requests++
    if (requests === 1) throw Error('temporary network failure')
    if (requests === 2) return { ...app, id: 'unrelated' }
    return app
  })
  await Promise.all([discord.maintain(), discord.maintain()])
  assert.equal(requests, 1)
  assert.equal(discord.eventKey(), null)
  assert.throws(() => discord.requireIdentity())
  elapse(14999)
  await discord.maintain()
  assert.equal(requests, 1)
  elapse(1)
  await discord.maintain()
  assert.equal(sockets.length, 0)
  assert.equal(discord.eventKey(), null)
  elapse(29999)
  await discord.maintain()
  assert.equal(requests, 2)
  elapse(1)
  await Promise.all([discord.maintain(), discord.maintain()])
  assert.equal(sockets.length, 1)
  assert.ok(discord.eventKey().equals(publicKey(app.verify_key)))
  assert.ok(
    !p.one('SELECT verification FROM gateway_identity').verification.includes(app.verify_key),
  )
  const first = sockets[0]
  first.emit('ready', { data: { user: { id: APP } } })
  assert.equal(discord.status().connected, true)
  elapse(MIN)
  first.emit('heartbeat')
  elapse(119999)
  assert.equal(discord.status().connected, true)
  elapse(1)
  assert.equal(discord.status().connected, false)
  await discord.maintain()
  assert.equal(sockets.length, 1)
  first.emit('closed')
  first.emit('resumed')
  assert.equal(discord.status().connected, true)
  elapse(5 * MIN)
  await discord.maintain()
  assert.equal(sockets.length, 2)
  assert.ok(first.destroyed)
  const deliver = (s) => s.emit('dispatch', { data: { t: 'INTERACTION_CREATE' } })
  first.emit('resumed')
  assert.equal(discord.status().connected, false)
  deliver(first)
  deliver(sockets[1])
  assert.deepEqual(received, ['INTERACTION_CREATE'])
  await discord.stop()
  deliver(sockets[1])
  await discord.maintain()
  assert.deepEqual(received, ['INTERACTION_CREATE'])
  assert.equal(sockets.length, 2)
  const restarted = connect(async () => {
    throw Error()
  })
  assert.ok(restarted.eventKey().equals(discord.eventKey()))
  await restarted.maintain()
  assert.throws(() => restarted.requireIdentity())
  assert.equal(restarted.status().connected, false)
  await restarted.stop()
})
test('A stalled handshake, connection failure or shutdown cannot start a second live shard', async (t) => {
  const { connect, app, elapse, sockets, received } = gatewayFixture(t)
  const stalled = Promise.withResolvers()
  let first = true
  const discord = connect(() => (first ? stalled.promise : app))
  const attempt = discord.maintain()
  await new Promise((r) => setImmediate(r))
  first = false
  elapse(5 * MIN)
  await discord.maintain()
  stalled.resolve(app)
  await attempt
  assert.equal(sockets.length, 1)
  await discord.stop()
  const failed = connect(undefined, async () => {
    throw Error('unavailable')
  })
  await failed.maintain()
  sockets.at(-1).emit('dispatch', { data: { t: 'MESSAGE_CREATE' } })
  assert.deepEqual(received, [])
  assert.equal(failed.status().connected, false)
  assert.throws(() => failed.requireIdentity())
  const pending = Promise.withResolvers()
  const stopped = connect(() => pending.promise)
  const last = stopped.maintain()
  await new Promise((r) => setImmediate(r))
  await stopped.stop()
  pending.resolve(app)
  await last
  assert.equal(sockets.length, 2)
})
