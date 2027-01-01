'use strict'

// At most one future follow-up per occurrence. A fresh nonce is assigned for
// the next interval, never for a retry of the current Discord delivery.
const { MIN } = require('../shared/constants')
const { id } = require('../shared/crypto')
const { check } = require('../shared/validation')

const cadence = new Map([
  [0, 'Off'],
  [15, 'Every 15 minutes'],
  [30, 'Every 30 minutes'],
  [60, 'Every hour'],
  [180, 'Every 3 hours'],
  [360, 'Every 6 hours'],
  [1440, 'Every day'],
])
function interval(value = 0) {
  check(cadence.has(value), 'Choose a follow-up interval.')
  return value
}

function followups({ sql, clock, details, member, policy }) {
  const { one, run } = sql
  function rearm(job, state) {
    if (
      !['dm', 'nudge'].includes(job.kind) ||
      !['sent', 'limit', 'missed', 'failed'].includes(state)
    )
      return
    const item = one(
      'SELECT * FROM reminders WHERE id=? AND version=? AND uid=?',
      job.rid,
      job.version,
      job.uid,
    )
    if (!item) return
    const minutes = interval(details(item).persistent)
    if (!minutes || !member(item.uid).follow || !policy().limits.repeats) return
    const at = clock() + minutes * MIN
    // Never let a late response carry over into a new occurrence.
    if (at >= item.erase || (item.next && at >= item.next)) return
    run(
      `INSERT INTO queue(job,rid,version,kind,at,ready,state) VALUES(?,?,?,'nudge',?,?,'waiting')
      ON CONFLICT(rid,version,kind) DO UPDATE SET job=excluded.job,at=excluded.at,ready=excluded.ready,tries=0,lease=NULL,state='waiting'`,
      id(),
      item.id,
      item.version,
      at,
      at,
    )
  }
  return rearm
}
module.exports = { cadence, interval, followups }
