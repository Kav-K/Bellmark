'use strict'

const { MIN, DAY } = require('../shared/constants')

// Only use this after an explicit provider refusal. A lost connection
// after a POST is ambiguous and must not be replayed.
function retryAfter(header, now, minimum = 0) {
  let delay = minimum
  if (typeof header === 'string') {
    const s = header.trim()
    if (/^\d+$/.test(s)) delay = Math.max(delay, Math.min(DAY, Number(s) * 1000))
    else if (/GMT$/i.test(s) && Number.isFinite(Date.parse(s))) {
      delay = Math.max(delay, Math.min(DAY, Date.parse(s) - now))
    }
  }
  return delay ? { retryAt: now + delay } : 'retry'
}

// Jitter reduces the second spike after a synchronized rate limit.
function retryTime(result, tries, now) {
  const floor = Math.max(
    now + (tries === 1 ? MIN : 2 * MIN),
    Number.isSafeInteger(result?.retryAt) ? result.retryAt : 0,
  )
  return floor + Math.floor(Math.random() * 6000)
}
module.exports = { retryAfter, retryTime }
