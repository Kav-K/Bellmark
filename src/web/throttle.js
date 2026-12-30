'use strict'

// Limit requests by a keyed network tag. Raw addresses never enter the phone ledger.

const { MIN } = require('../shared/constants')
const { vault } = require('../shared/crypto')
const { check } = require('../shared/validation')

const { isIP } = require('node:net')
function createThrottle(planner, key) {
  const storage = vault(key),
    ips = new Map()
  function network(req) {
    const supplied = req.headers['x-remind-ip']
    let ip = typeof supplied === 'string' && isIP(supplied) ? supplied : req.socket.remoteAddress
    if (isIP(ip) === 6) ip = ip.split(':').slice(0, 4).join(':')
    return storage.tag('network', ip)
  }
  function rate(req, group, max) {
    const k = network(req) + ':' + group,
      now = planner.clock()
    if (ips.size > 5000) {
      for (const [i, r] of ips) if (r.start <= now - MIN) ips.delete(i)
    }
    if (!ips.has(k) || ips.get(k).start <= now - MIN) {
      check(ips.size < 8000, 'Please try again shortly.', 429)
      ips.set(k, { start: now, n: 0 })
    }
    check(++ips.get(k).n <= max, 'Please wait a minute before trying again.', 429)
  }
  return { network, rate }
}

module.exports = { createThrottle }
