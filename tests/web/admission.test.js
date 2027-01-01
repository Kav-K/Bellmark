'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { admission } = require('../../src/web/admission')

function exercise(t) {
  let time = 10,
    refused = 0
  const gate = admission({ now: () => time, onBusy: () => refused++ })
  t.after(gate.stopWaiting)
  const order = []
  function enqueue(number, path = '/companion/v1/action', method = 'POST') {
    const req = {
      method,
      socket: {},
      resume() {
        this.drained = true
      },
    }
    const res = Object.assign(new EventEmitter(), {
      headers: {},
      setHeader(k, v) {
        this.headers[k] = v
      },
      end(data) {
        this.body = JSON.parse(data)
        this.writableEnded = true
        this.emit('finish')
      },
    })
    gate.enter(req, res, path, () => order.push(number))
    return { req, res, number }
  }
  function hold(n = 120, path) {
    return Array.from({ length: n }, (_, i) => enqueue(i, path))
  }
  return {
    enqueue,
    order,
    hold,
    stop: gate.stopWaiting,
    count: () => refused,
    advance: (ms) => (time += ms),
  }
}

test('An HTTP burst waits in order and a finished connection returns its slot exactly once', (t) => {
  const { hold, order, count } = exercise(t)
  const jobs = hold(256)
  assert.equal(order.length, 120)
  for (const { res, number } of jobs) {
    assert.equal(order[number], number)
    res.emit('finish')
    res.emit('close')
    assert.equal(order.length, Math.min(256, 121 + number))
    assert.equal(res.listenerCount('close'), 0)
  }
  assert.equal(count(), 0)
})

test('A full queue fails before dispatch and a released slot skips disconnected clients', (t) => {
  const { hold, enqueue, order, count } = exercise(t)
  const jobs = hold(296)
  const { req, res } = enqueue(296)
  assert.equal(res.statusCode, 503)
  assert.equal(res.headers['Retry-After'], '2')
  assert.equal(res.headers['Cache-Control'], 'private, no-store')
  assert.equal(res.headers.Connection, 'close')
  assert.equal(req.drained, true)
  assert.deepEqual(Object.keys(res.body), ['error'])
  jobs[120].res.destroyed = true
  jobs[120].res.emit('close')
  jobs[121].req.socket.destroyed = true
  jobs[122].req.aborted = true
  assert.equal(enqueue(297).res.statusCode, undefined)
  jobs[0].res.emit('close')
  assert.equal(order.length, 121)
  assert.equal(order.at(-1), 123)
  assert.equal(count(), 1)
})

test('Discord events and keypad callbacks keep reserved capacity without trusting lookalike routes', (t) => {
  const { hold, enqueue, order, advance } = exercise(t)
  hold(120)
  enqueue(120, '/discord/events', 'GET')
  enqueue(121, '/twilio/keypad/short')
  enqueue(122, '/discord/events')
  enqueue(123, '/twilio/keypad/' + 'a'.repeat(43))
  assert.deepEqual(order.slice(120), [122, 123])
  const current = hold(6, '/discord/events')
  const waiting = hold(16, '/discord/events')
  assert.equal(enqueue(140, '/discord/events').res.statusCode, 503)
  advance(750)
  current[0].res.emit('finish')
  assert.ok(waiting.every(({ res }) => res.statusCode === 503))
  assert.equal(order.length, 128)
})

test('Stale requests cannot start after a delayed timer and shutdown refuses pending changes', (t) => {
  const { hold, enqueue, order, advance, count, stop } = exercise(t)
  const jobs = hold(122)
  advance(2000)
  jobs[5].res.emit('finish')
  assert.equal(jobs[120].res.statusCode, 503)
  assert.equal(jobs[121].res.statusCode, 503)
  assert.equal(order.length, 120)
  enqueue(122)
  const last = enqueue(123)
  stop()
  assert.equal(last.res.statusCode, 503)
  assert.equal(enqueue(124).res.statusCode, 503)
  jobs[6].res.emit('finish')
  assert.equal(order.length, 121)
  assert.equal(count(), 2)
  assert.equal(last.res.listenerCount('close'), 0)
})

test('The queue timer rejects a stalled request even when no handler finishes', async (t) => {
  const { hold, enqueue, order, count } = exercise(t)
  const active = hold(8, '/discord/events')
  const { res } = enqueue(8, '/discord/events')
  await new Promise((resolve) => res.once('finish', resolve))
  assert.equal(res.statusCode, 503)
  active[0].res.emit('finish')
  assert.equal(order.length, 8)
  assert.equal(count(), 1)
  assert.equal(res.listenerCount('close'), 0)
})
