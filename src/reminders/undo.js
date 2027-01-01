'use strict'

// Restore the immediately preceding schedule, never an old job or a delivered alert.
const { advanced, describeRule } = require('./recurrence')
const { MIN } = require('../shared/constants')
const { check, dict, validId } = require('../shared/validation')

const unavailable = 'Undo expired or the reminder changed. No changes made.'
const context = (uid, row) =>
  [row.kind || 'edit', uid, row.rid, row.version, row.expires, row.batch || '-'].join('/')
const receipt = (row) =>
  row && { id: row.rid, version: row.version, undoUntil: row.expires, undoKind: row.kind }
const removed = "uid=? AND expires>? AND kind IN ('done','cancel','series')"
const pageSize = 4

function createUndo({ sql, storage, clock, guard, inc, restore, details }) {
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
  function close(before, kind, group, liveDue = null) {
    const {
      uid,
      id: rid,
      version,
      created,
      body,
      due,
      anchor,
      zone,
      rule,
      important,
      escalate,
      phone,
    } = before
    run('DELETE FROM recent_closed WHERE rid=?', rid)
    const now = clock()
    const expires = Math.min(now + 5 * MIN, before.erase, liveDue ?? Infinity)
    if (expires <= now) return
    // Even a removed item consumes a version. A stale Undo edit button must
    // never restore the cancellation that superseded it.
    const row = { rid, version: version + 1, kind, expires, batch: group?.id ?? null }
    const prior = storage.seal(context(uid, row), {
      fields: { created, body, due, anchor, zone, rule, important, escalate, phone },
      count: group?.count ?? 1,
      liveDue,
      armed: due > now && untouched(rid, version),
    })
    run(
      'INSERT INTO recent_closed VALUES(?,?,?,?,?,?,?)',
      rid,
      uid,
      row.version,
      kind,
      expires,
      row.batch,
      prior,
    )
  }
  function closed(uid, rid, version) {
    return receipt(
      one(
        'SELECT rid,version,expires,kind FROM recent_closed WHERE uid=? AND rid=? AND version=? AND expires>?',
        uid,
        rid,
        version,
        clock(),
      ),
    )
  }
  // Only fetch removed notes on explicit request. Never include them in the
  // active list, model context, daily briefing or the account directory.
  function recentCount(uid, now = clock()) {
    return one('SELECT count(*) n FROM recent_closed WHERE ' + removed, uid, now).n
  }
  function recent(uid, page = 0) {
    guard(uid)
    check(Number.isSafeInteger(page) && page >= 0)
    const now = clock()
    const total = recentCount(uid, now)
    const pages = Math.ceil(total / pageSize)
    page = Math.min(page, Math.max(0, pages - 1))
    const rows = all(
      'SELECT * FROM recent_closed WHERE ' +
        removed +
        ' ORDER BY expires DESC,rowid DESC LIMIT ? OFFSET ?',
      uid,
      now,
      pageSize,
      page * pageSize,
    )
    const items = rows.map((row) => {
      const { fields } = storage.open(context(uid, row), row.prior)
      const { note } = details({ uid, id: row.rid, body: fields.body })
      return {
        ...receipt(row),
        note,
        due: fields.due,
        rule: fields.rule,
        ...(advanced(fields.rule) && { repeatLabel: describeRule(fields.rule) }),
      }
    })
    return { items, page, pages, total, asOf: now }
  }
  function record(current, before, group, kind) {
    run('DELETE FROM recent_edits WHERE rid=?', current.id)
    if (kind) return close(before, kind, group, current.due)
    run('DELETE FROM recent_closed WHERE rid=?', current.id)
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
      const filter = grouped ? 'e.batch=?' : 'e.rid=? AND e.version=?'
      const args = grouped ? [target.batch] : [target.id, target.version]
      const rows = all(
        `SELECT e.* FROM recent_edits e JOIN reminders r ON r.id=e.rid AND r.version=e.version
         WHERE r.uid=? AND e.expires>? AND r.due>? AND ` + filter,
        uid,
        now,
        now,
        ...args,
      )
      rows.push(
        ...all(
          'SELECT e.* FROM recent_closed e WHERE uid=? AND expires>? AND ' + filter,
          uid,
          now,
          ...args,
        ),
      )
      check(rows.length, unavailable, 409)
      const changes = rows.map((row) => {
        const { fields, count, liveDue, armed } = storage.open(context(uid, row), row.prior)
        // An edited or removed sibling invalidates Undo for the whole group.
        check(!grouped || count === rows.length, unavailable, 409)
        if (row.kind) {
          const active = one('SELECT uid,version,due FROM reminders WHERE id=?', row.rid)
          if (liveDue === null) check(!active, unavailable, 409)
          else
            check(
              active?.uid === uid &&
                active.version === row.version &&
                active.due === liveDue &&
                liveDue > now &&
                untouched(row.rid, row.version),
              unavailable,
              409,
            )
          return { row, fields, reinsert: liveDue === null, armed }
        }
        check(fields.due > now && untouched(row.rid, row.version), unavailable, 409)
        return { row, fields }
      })
      const items = changes.map(({ row, fields, reinsert, armed }) => {
        if (row.kind) run('DELETE FROM recent_closed WHERE rid=? AND uid=?', row.rid, uid)
        return restore(uid, row.rid, row.version, fields, reinsert, armed)
      })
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
  return { record, until, close, closed, recentCount, recent, undo }
}

module.exports = { createUndo }
