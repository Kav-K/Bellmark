'use strict'

// The proxy can reuse a connection between requests. Count actual work
// separately so idle sockets cannot consume the whole application budget.
const { performance } = require('node:perf_hooks')
const { json } = require('../shared/rpc')

function admission({ now = () => performance.now(), onBusy = () => {} } = {}) {
  const lane = (capacity, backlog, ms) => ({
    capacity,
    backlog,
    ms,
    running: 0,
    waiting: new Set(),
  })
  const ordinary = lane(120, 176, 2000)
  const callbacks = lane(8, 16, 750)
  let stopping = false

  function busy(req, res) {
    if (res.destroyed || res.writableEnded) return
    req.resume()
    res.setHeader('Connection', 'close')
    res.setHeader('Retry-After', '2')
    json(res, 503, { error: 'Bellmark is busy. Please try again in a moment.' })
    if (!stopping) onBusy()
  }
  function enter(req, res, path, run) {
    const priority =
      req.method === 'POST' &&
      (path === '/discord/events' || /^\/twilio\/keypad\/[\w-]{43}$/.test(path))
    const queue = priority ? callbacks : ordinary
    const { waiting } = queue
    const expired = () => req.aborted || res.destroyed || res.writableEnded || req.socket?.destroyed
    if (expired()) return
    if (stopping || waiting.size >= queue.backlog) return busy(req, res)
    function start() {
      queue.running++
      function release() {
        res.off('finish', release)
        res.off('close', release)
        queue.running--
        // A timer or disconnect may already have made the oldest request stale.
        while (!stopping && waiting.size && queue.running < queue.capacity) {
          waiting.values().next().value(true)
        }
      }
      res.once('finish', release)
      res.once('close', release)
      run()
    }
    if (queue.running < queue.capacity) return start()
    // Keep the request stream paused. No credentials are resolved, request
    // bodies parsed, or transactions started until the request is admitted.
    const deadline = now() + queue.ms
    const timeout = setTimeout(() => settle(false), queue.ms)
    const abandon = () => settle(false)
    function settle(granted) {
      if (!waiting.delete(settle)) return
      clearTimeout(timeout)
      res.off('close', abandon)
      if (expired()) return
      if (granted && !stopping && now() < deadline) start()
      else busy(req, res)
    }
    waiting.add(settle)
    res.once('close', abandon)
  }
  function stopWaiting() {
    stopping = true
    for (const lane of [ordinary, callbacks]) for (const settle of lane.waiting) settle(false)
  }
  return { enter, stopWaiting }
}

module.exports = { admission }
