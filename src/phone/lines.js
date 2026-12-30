'use strict'

// One broker controls *all* voice starts, including verification and test
// calls. Slot leases and the per-account start clock survive process restarts.
const { MIN } = require('../shared/constants')
const { check, Problem } = require('../shared/validation')

const PACE = 1000
// 18 seconds ringing + 30 connected, with a margin for carrier setup or a
// missing receipt. Each positive live status renews the lease.
const HOLD = 90 * 1000

class LinesBusy extends Problem {
  constructor() {
    super('The phone lines are busy. Try again shortly. No call was started.', 429)
  }
}

function createLines({ sql, clock, count }) {
  const { run, one, all } = sql
  check(count === 1 || count === 2)
  function occupied() {
    return new Set(
      all('SELECT slot FROM voice_routes WHERE busy_until>?', clock()).map((r) => r.slot),
    )
  }
  function claim(job) {
    // Must be inside the transaction that holds this attempt's budget.
    const now = clock()
    const gate = one('SELECT last_slot,next_start FROM voice_gate WHERE k=1')
    if (now < gate.next_start) throw new LinesBusy()
    const taken = occupied()
    for (let i = 1; i <= count; i++) {
      const slot = (gate.last_slot + i) % count
      if (taken.has(slot)) continue
      run('INSERT INTO voice_routes(job,slot,busy_until) VALUES(?,?,?)', job, slot, now + HOLD)
      run('UPDATE voice_gate SET last_slot=?,next_start=? WHERE k=1', slot, now + PACE)
      return slot
    }
    throw new LinesBusy()
  }
  function refused(job) {
    // Only for documented, explicit create rejections with no carrier SID.
    const row = one("SELECT kind FROM spend WHERE job=? AND state='reserved' AND sid IS NULL", job)
    if (!row || row.kind !== 'call') return false
    const gate = one('SELECT refusals FROM voice_gate WHERE k=1')
    const backoff = Math.min(20000, 3000 * 2 ** Math.min(gate.refusals, 3))
    run(
      'UPDATE voice_gate SET next_start=max(next_start,?),refusals=refusals+1 WHERE k=1',
      clock() + backoff,
    )
    run('DELETE FROM spend WHERE job=?', job)
    return true
  }
  function receipt(spend, result) {
    const route = one('SELECT busy_until FROM voice_routes WHERE job=?', spend.job)
    if (!route) return null
    if (spend.state === 'reserved' && result.sid) run('UPDATE voice_gate SET refusals=0 WHERE k=1')
    if (['sent', 'blocked', 'failed'].includes(result.state)) {
      // The line can be reused even if the final price has not posted.
      run('UPDATE voice_routes SET busy_until=0 WHERE job=?', spend.job)
      return null
    }
    if (result.state !== 'accepted' || !result.sid) return null
    const now = clock()
    run('UPDATE voice_routes SET busy_until=? WHERE job=?', now + HOLD, spend.job)
    return now + (now - spend.at < 2 * MIN ? 4500 : 30000)
  }
  function due() {
    return !!one(
      'SELECT 1 FROM spend s JOIN voice_routes v USING(job) WHERE s.next<=? AND v.busy_until>? LIMIT 1',
      clock(),
      clock(),
    )
  }
  function status() {
    return {
      capacity: count,
      occupied: occupied().size,
      backingOff: !!one('SELECT 1 FROM voice_gate WHERE refusals>0 AND next_start>?', clock()),
    }
  }
  return { claim, refused, receipt, due, status }
}
module.exports = { createLines, LinesBusy }
