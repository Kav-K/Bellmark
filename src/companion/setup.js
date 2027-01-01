'use strict'

// A short FIFO for setup notifications only. Hold the HTTP response open,
// never a database transaction or a worker reserved for a due reminder.
const { performance } = require('node:perf_hooks')
const { DAY, HOUR } = require('../shared/constants')

const limits = [
  ['push-test', 4, HOUR],
  ['daily-push-test', 8, DAY],
]

function allowed(p, uid) {
  return limits.every((rule) => p.hit(uid, ...rule, false))
}

function setupGate(p, waitMs = 2400) {
  const lane = () => ({ active: 0, waiting: new Set() })
  const lanes = { ios: lane(), android: lane() }
  const pending = new Set()
  let closed = false

  function wait(waiting) {
    const deadline = performance.now() + waitMs
    return new Promise((resolve) => {
      function finish(granted) {
        clearTimeout(timer)
        waiting.delete(finish)
        resolve({ granted, deadline })
      }
      const timer = setTimeout(() => finish(false), waitMs)
      waiting.add(finish)
    })
  }

  async function run(d, valid, send) {
    if (closed || !valid()) return 'off'
    const channel = lanes[d.platform]
    // Even a full setup pool leaves 56 ordinary slots for other requests.
    // Revocation and keypad callbacks have their own reserved capacity.
    if (pending.has(d.id) || pending.size >= 64) return 'busy'
    if (channel.active >= 2 && !allowed(p, d.uid)) return 'limit'
    pending.add(d.id)
    let occupied = false
    try {
      if (channel.active < 2) {
        channel.active++
        occupied = true
      } else {
        const { granted, deadline } = await wait(channel.waiting)
        occupied = granted
        if (closed) return 'off'
        if (!granted || performance.now() >= deadline) return 'busy'
        if (!valid()) return 'off'
      }
      // Another phone on the same account may have taken the last slot.
      // Check both counters before changing either one.
      const admitted = p.tx(() => {
        if (!allowed(p, d.uid)) return false
        for (const rule of limits) p.hit(d.uid, ...rule)
        return true
      })
      return admitted ? await send() : 'limit'
    } finally {
      pending.delete(d.id)
      if (occupied) {
        const next = channel.waiting.values().next().value
        if (next) next(true)
        else channel.active--
      }
    }
  }
  return {
    run,
    get busy() {
      return pending.size > 0
    },
    stop() {
      closed = true
      for (const channel of Object.values(lanes))
        for (const cancel of channel.waiting) cancel(false)
    },
  }
}
module.exports = { setupGate }
