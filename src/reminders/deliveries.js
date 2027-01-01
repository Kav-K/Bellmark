'use strict'

// The log describes transport outcomes. It does not imply a person saw a DM
// or answered a call. Local account and broker handles never cross the API.
const { DAY, MIN } = require('../shared/constants')
const { check } = require('../shared/validation')
const { id } = require('../shared/crypto')
const issues = new Set([
  'uncertain',
  'blocked',
  'failed',
  'limit',
  'expired',
  'missed',
  'undelivered',
  'no-answer',
  'canceled',
  'busy',
])
const confirmed = new Set(['sent', 'completed', 'delivered'])
const pending = new Set(['accepted', 'queued', 'ringing', 'in-progress', 'sending', 'scheduled'])
const channel = ['dm', 'nudge', 'again1', 'again2', 'sms', 'call', 'briefing', 'push']
function outcome(state) {
  if (issues.has(state)) return 'issue'
  if (confirmed.has(state)) return 'sent'
  return pending.has(state) ? 'pending' : 'skipped'
}
function deliveries({ sql, clock }) {
  const { one, run, all, tx } = sql
  function record({ job = id(), uid, kind, at = clock(), tries = 1 }, state) {
    const now = clock()
    const poll =
      ['sms', 'call'].includes(kind) && ['sent', 'accepted', 'uncertain', 'failed'].includes(state)
        ? now + 10000
        : null
    run(
      `INSERT OR IGNORE INTO delivery_log(uid,job,kind,due,at,tries,state,outcome,changed,poll)
       SELECT ?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM members WHERE uid=?)`,
      uid,
      job,
      kind,
      at,
      now,
      tries,
      state,
      outcome(state),
      now,
      poll,
      uid,
    )
  }
  function expired(r) {
    for (const job of all(
      "SELECT * FROM queue WHERE rid=? AND at<=? AND state IN ('working','waiting')",
      r.id,
      clock(),
    ))
      record({ ...job, uid: r.uid }, job.state === 'working' ? 'uncertain' : 'missed')
    for (const job of all(
      "SELECT job,at,state,tries FROM push_jobs WHERE rid=? AND version=? AND at<=? AND state IN ('working','waiting')",
      r.id,
      r.version,
      clock(),
    ))
      record({ ...job, uid: r.uid, kind: 'push' }, job.state === 'working' ? 'uncertain' : 'missed')
  }
  async function sync(phone) {
    const now = clock()
    const due = all(
      'SELECT job,state,at FROM delivery_log WHERE poll<=? ORDER BY poll LIMIT 64',
      now,
    )
    if (!due.length || !phone.outcomes) return
    const reports = await phone.outcomes(due.map((x) => x.job))
    tx(() => {
      for (const row of due) {
        const result = reports.find((v) => v.job === row.job)
        const age = now - row.at
        let state = result?.state ?? row.state
        if (!issues.has(state) && !confirmed.has(state) && !pending.has(state)) state = row.state
        if (pending.has(state) && age > 30 * MIN) state = 'uncertain'
        const again = age < 2 * DAY && (result ? result.more : age < 10 * MIN)
        const next = again
          ? now + (age < 2 * MIN ? 15000 : age < 60 * MIN ? 2 * MIN : 30 * MIN)
          : null
        run(
          `UPDATE delivery_log SET changed=CASE WHEN state<>? THEN ? ELSE changed END,
           reviewed=CASE WHEN state<>? THEN NULL ELSE reviewed END,
           state=?,outcome=?,poll=? WHERE job=?`,
          state,
          now,
          state,
          state,
          outcome(state),
          next,
          row.job,
        )
      }
    })
  }
  function summary() {
    const now = clock()
    const stat = one(
      `SELECT count(*) AS total, count(*) FILTER(WHERE outcome='issue') AS failed,
      count(*) FILTER(WHERE outcome='issue' AND reviewed IS NULL) AS unreviewed,
      count(*) FILTER(WHERE outcome='pending') AS pending, count(*) FILTER(WHERE outcome='sent') AS sent,
      max(changed) FILTER(WHERE outcome='issue') AS latest FROM delivery_log WHERE at>?`,
      now - DAY,
    )
    return {
      ...stat,
      byChannel: all(
        "SELECT kind,count(*) n FROM delivery_log WHERE at>? AND outcome='issue' AND reviewed IS NULL GROUP BY kind ORDER BY n DESC,kind",
        now - DAY,
      ),
    }
  }
  function history(input) {
    const { filter = 'all', kind = 'all', before = 0, review } = input
    check(
      ['all', 'issue', 'pending', 'sent', 'skipped', 'new'].includes(filter) &&
        ['all', ...channel].includes(kind),
      'Invalid filter.',
    )
    check(Number.isSafeInteger(before) && before >= 0, 'Invalid page.')
    if (review !== undefined) {
      check(
        Array.isArray(review) &&
          review.length > 0 &&
          review.length <= 20 &&
          review.every((x) => Number.isSafeInteger(x?.seq) && Number.isSafeInteger(x?.changed)),
        'Invalid receipt.',
      )
      tx(() => {
        for (const r of review)
          run(
            "UPDATE delivery_log SET reviewed=? WHERE seq=? AND changed=? AND outcome='issue' AND reviewed IS NULL",
            clock(),
            r.seq,
            r.changed,
          )
      })
    }
    const rows = all(
      `SELECT seq,kind,due,at,tries,state,outcome,changed,reviewed FROM delivery_log
      WHERE at>? AND (?=0 OR seq<?) AND (?='all' OR kind=?) AND
      (?='all' OR outcome=? OR (?='new' AND outcome='issue' AND reviewed IS NULL))
      ORDER BY seq DESC LIMIT 21`,
      clock() - 7 * DAY,
      before,
      before,
      kind,
      kind,
      filter,
      filter,
      filter,
    )
    return { summary: summary(), entries: rows.slice(0, 20), more: rows.length > 20 }
  }
  return { record, expired, sync, summary, history }
}
module.exports = { deliveries }
