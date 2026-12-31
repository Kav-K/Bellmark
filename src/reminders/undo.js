'use strict'

// Restore the immediately preceding schedule, never an old job or a delivered alert.
const { MIN } = require('../shared/constants')
const { check, dict, validId } = require('../shared/validation')

const unavailable = 'Undo expired or the reminder changed. No changes made.'
const context = (uid, row) =>
  ['edit', uid, row.rid, row.version, row.expires, row.batch || '-'].join('/')

function createUndo({ sql, storage, clock, guard, inc, restore }) {
  const { run, one, all, tx } = sql
  function untouched(rid, version) {
    // Fail closed even if the clock moved backwards after a lease or a retry.
    const row = one(
      `SELECT count(*) n, sum(kind='dm') dm,
        sum(state='waiting' AND tries=0 AND lease IS NULL) fresh
        FROM queue WHERE rid=? AND version=?`,
      rid,
      version,
    )
    return row.dm === 1 && row.n === row.fresh
  }
  function record(current, before, group) {
    run('DELETE FROM recent_edits WHERE rid=?', current.id)
    if (!before) return
    const now = clock()
    const expires = Math.min(now + 5 * MIN, before.due, current.due)
    if (expires <= now || !untouched(before.id, before.version)) return
    const row = { rid: current.id, version: current.version, expires, batch: group?.id ?? null }
    // The note and source stay in their original encrypted envelope. Only restore
    // editable fields. The writer recomputes next, retention and delivery policy.
    const { body, due, anchor, zone, rule, important, escalate, phone } = before
    const prior = storage.seal(context(current.uid, row), {
      fields: { body, due, anchor, zone, rule, important, escalate, phone },
      count: group?.count ?? 1,
    })
    run(
      'INSERT INTO recent_edits VALUES(?,?,?,?,?)',
      row.rid,
      row.version,
      expires,
      row.batch,
      prior,
    )
  }
  function until(reminder) {
    if (reminder.version < 2) return
    return one(
      'SELECT expires FROM recent_edits WHERE rid=? AND version=? AND expires>?',
      reminder.id,
      reminder.version,
      clock(),
    )?.expires
  }
  function undo(uid, target) {
    const grouped = Object.hasOwn(target, 'batch')
    dict(target, grouped ? ['batch'] : ['id', 'version'])
    check(
      grouped ? validId(target.batch) : validId(target.id) && Number.isSafeInteger(target.version),
    )
    return tx(() => {
      guard(uid)
      const now = clock()
      const rows = all(
        `SELECT e.* FROM recent_edits e JOIN reminders r ON r.id=e.rid AND r.version=e.version
         WHERE r.uid=? AND e.expires>? AND r.due>? AND ` +
          (grouped ? 'e.batch=?' : 'e.rid=? AND e.version=?'),
        uid,
        now,
        now,
        ...(grouped ? [target.batch] : [target.id, target.version]),
      )
      check(rows.length, unavailable, 409)
      const changes = rows.map((row) => {
        const { fields, count } = storage.open(context(uid, row), row.prior)
        // An edited or removed sibling invalidates Undo for the whole group.
        check(!grouped || count === rows.length, unavailable, 409)
        check(fields.due > now && untouched(row.rid, row.version), unavailable, 409)
        return { row, fields }
      })
      const items = changes.map(({ row, fields }) => restore(uid, row.rid, row.version, fields))
      // A group can cross its earliest due time during the transaction.
      const finished = clock()
      check(
        rows.every((row) => row.expires > finished),
        unavailable,
        409,
      )
      inc('undo', items.length)
      return items
    })
  }
  return { record, until, undo }
}

module.exports = { createUndo }
