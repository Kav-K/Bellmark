'use strict'

// Mirror the reservation checks while keeping all contact references inside
// the broker. A person who has changed numbers still has one allowance.
const { DAY } = require('../shared/constants')

function rollingUsage(sql, now) {
  const rows = sql.all(
    'SELECT at,kind,ref,ph,held FROM spend WHERE at>? AND at<=? ORDER BY at',
    now - 2 * DAY,
    now,
  )
  const result = {}
  // Calculate the largest rolling window seen since yesterday, even when
  // the owner never had Monitor open. No extra history or IDs are stored.
  function measure(key, select, value) {
    const events = rows.filter(select)
    let sum = 0,
      start = 0,
      peak = 0
    function expire(at) {
      while (start < events.length && events[start].at <= at - DAY) sum -= value(events[start++])
    }
    for (const e of events) {
      if (e.at > now - DAY) peak = Math.max(peak, sum)
      expire(e.at)
      sum += value(e)
    }
    peak = Math.max(peak, sum)
    expire(now)
    const previous = result[key]
    result[key] = {
      used: Math.max(previous?.used || 0, sum),
      peak: Math.max(previous?.peak || 0, peak),
    }
  }
  measure(
    'dayCents',
    () => true,
    (e) => e.held,
  )
  for (const [kind, shared] of [
    ['call', 'allCall'],
    ['sms', 'allSms'],
    ['verify', 'allVerify'],
  ]) {
    const isKind = (e) => e.kind === kind
    measure(shared, isKind, () => 1)
    result[kind] = { used: 0, peak: 0 }
    const contacts = new Map()
    for (const { ref, ph } of rows.filter(isKind))
      if (ref && ph) contacts.set(ref + '.' + ph, { ref, ph })
    for (const { ref, ph } of contacts.values())
      measure(
        kind,
        (e) => isKind(e) && (e.ref === ref || e.ph === ph),
        () => 1,
      )
  }
  return result
}
module.exports = { rollingUsage }
