'use strict'

// Create, change and advance a reminder. Write its version and delivery jobs in the same transaction.

const { sourceUrl } = require('../discord/links')
const { textAllowed } = require('./limits')
const { stamp } = require('./interpretation')
const { DT, nextAfter, options, parseWhen, snoozeTime } = require('./time')
const { advanced, afterCompletion, describeRule, unpack } = require('./recurrence')
const { interval } = require('./persistence')
const { createUndo } = require('./undo')
const { DAY, MIN } = require('../shared/constants')
const { id } = require('../shared/crypto')
const { bool, check, dict, text, validId } = require('../shared/validation')

function createItems({ delivery, sql, clock, v: storage, member, policy, hit, inc, claim, guard }) {
  const { one, all, run, tx } = sql
  const history = createUndo({ sql, storage, clock, guard, inc, restore, details })
  function read(uid, rid, version) {
    const reminder = validId(rid) && one('SELECT * FROM reminders WHERE id=? AND uid=?', rid, uid)
    check(reminder, 'That reminder has already been removed.', 404)
    check(
      version === undefined || reminder.version === version,
      'This reminder has changed. Open /reminders for its latest time.',
      409,
    )
    return reminder
  }
  function details(reminder) {
    return storage.open('reminder/' + reminder.uid + '/' + reminder.id, reminder.body)
  }
  function project(reminder) {
    const { note, src, persistent = 0 } = details(reminder)
    const statuses = all(
      'SELECT kind,state,at FROM queue WHERE rid=? AND version=?',
      reminder.id,
      reminder.version,
    )
    const state = Object.fromEntries(statuses.map((s) => [s.kind, s.state]))
    const canUndo =
      reminder.version > 1 && statuses.length && statuses.every((s) => s.state === 'waiting')
    const undoUntil = canUndo && history.until(reminder)
    return {
      id: reminder.id,
      version: reminder.version,
      ...(undoUntil
        ? { undoUntil }
        : canUndo && history.closed(reminder.uid, reminder.id, reminder.version)),
      note,
      ...(persistent && {
        persistent,
        nudgeAt: statuses.find((s) => s.kind === 'nudge' && s.state === 'waiting')?.at || null,
      }),
      jump: sourceUrl(src),
      exact: stamp(DT(reminder.due, reminder.zone)),
      due: reminder.due,
      next: reminder.next,
      zone: reminder.zone,
      rule: reminder.rule,
      ...(advanced(reminder.rule) && { repeatLabel: describeRule(reminder.rule) }),
      important: !!reminder.important,
      escalate: !!reminder.escalate,
      phone: !!reminder.phone,
      state,
      callAt: statuses.find((job) => job.kind === 'call')?.at ?? null,
      erase: reminder.erase,
    }
  }
  function list(uid) {
    return all('SELECT * FROM reminders WHERE uid=? AND erase>? ORDER BY due,id', uid, clock()).map(
      project,
    )
  }
  function write(reminder, { insert, before, group, kind, quiet, skipPhone } = {}) {
    // Competing actions use an occurrence version. Old buttons never consume the next occurrence.
    const next = nextAfter(reminder, reminder.due),
      erase =
        reminder.due +
        (reminder.rule === 'once' || (!next && !reminder.rule.startsWith('r1.done.')) ? 7 : 3660) *
          DAY
    if (insert)
      run(
        'INSERT INTO reminders VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        reminder.id,
        reminder.uid,
        reminder.body,
        reminder.version,
        reminder.created,
        reminder.due,
        reminder.anchor,
        reminder.zone,
        reminder.rule,
        next,
        +reminder.important,
        +reminder.escalate,
        +reminder.phone,
        erase,
      )
    else {
      history.record(reminder, before, group, kind)
      run('DELETE FROM queue WHERE rid=?', reminder.id)
      run(
        'UPDATE reminders SET version=?,due=?,anchor=?,zone=?,rule=?,next=?,important=?,escalate=?,phone=?,body=?,erase=? WHERE id=? AND uid=?',
        reminder.version,
        reminder.due,
        reminder.anchor,
        reminder.zone,
        reminder.rule,
        next,
        +reminder.important,
        +reminder.escalate,
        +reminder.phone,
        reminder.body,
        erase,
        reminder.id,
        reminder.uid,
      )
    }
    // Restoring an elapsed or already attempted occurrence puts it back on
    // the list without replaying any messages, calls, or follow-ups.
    if (quiet) return project(read(reminder.uid, reminder.id))
    const put = (kind, delay) => {
      const at = reminder.due + delay * MIN
      run(
        "INSERT INTO queue(job,rid,version,kind,at,ready,state) VALUES (?,?,?,?,?,?,'waiting')",
        id(),
        reminder.id,
        reminder.version,
        kind,
        at,
        at,
      )
    }
    put('dm', 0)
    if (reminder.escalate && !details(reminder).persistent) {
      put('again1', 5)
      put('again2', 15)
    }
    if (reminder.phone && !skipPhone) {
      if (textAllowed(policy().limits)) put('sms', 0)
      if (reminder.important) put('call', member(reminder.uid).callDelay)
    }
    return project(read(reminder.uid, reminder.id))
  }
  function checkCapacity(uid) {
    check(
      one('SELECT count(*) n FROM reminders WHERE uid=?', uid).n < policy().limits.active,
      'You’ve reached your active reminder limit. Remove a reminder first.',
      429,
    )
  }
  function create(uid, input, src = null, submission) {
    guard(uid)
    dict(input, ['note', 'when', 'rule', 'important', 'escalate', 'phone', 'persistent'])
    const preferences = member(uid)
    check(
      preferences.installed,
      'Use /setup in Discord to connect your personal installation first.',
      409,
    )
    const now = clock(),
      key = id(),
      time = parseWhen(input.when, preferences.zone, input.rule, now)
    const jump = sourceUrl(src),
      note = text(input.note ?? '', 240, !!jump) || 'Return to this message'
    const important = bool(input.important),
      escalate = bool(input.escalate, important)
    const body = storage.seal('reminder/' + uid + '/' + key, {
      note,
      src,
      persistent: interval(input.persistent),
    })
    return tx(() => {
      // A lost HTTP reply must never queue two deliveries. Claim the form and
      // consume its optional draft in the same transaction as the new jobs.
      if (submission) {
        check(
          claim('web/' + uid + '/' + submission.once),
          'Already submitted. Refresh your list.',
          409,
        )
        if (submission.draft)
          check(
            run('DELETE FROM drafts WHERE uid=? AND id=?', uid, submission.draft).changes,
            'That form expired. Reopen the message or use /reminders.',
            404,
          )
      }
      const limits = policy().limits
      checkCapacity(uid)
      check(
        hit(uid, 'create', limits.create),
        'You’ve reached your rolling 24-hour reminder limit.',
        429,
      )
      const item = write(
        {
          uid,
          id: key,
          created: now,
          version: 1,
          body,
          ...time,
          important,
          escalate,
          phone: bool(input.phone, true),
        },
        { insert: true },
      )
      inc('created')
      return item
    })
  }
  function dropDrafts(uid, key) {
    // A stale edit form must not keep a second copy of the replaced note.
    for (const draft of all('SELECT id,body FROM drafts WHERE uid=?', uid)) {
      const form = storage.open('draft/' + uid + '/' + draft.id, draft.body)
      if (form.edit?.id === key || form.nap?.id === key)
        run('DELETE FROM drafts WHERE uid=? AND id=?', uid, draft.id)
    }
  }
  function restore(uid, key, version, fields, insert, armed) {
    if (insert) checkCapacity(uid)
    const current = insert ? { uid, id: key } : read(uid, key, version)
    dropDrafts(uid, key)
    // A new occurrence version keeps both generations of old buttons stale.
    const reminder = { ...current, ...fields, version: version + 1 }
    const now = clock()
    const quiet = armed === false || reminder.due <= now
    if (quiet && reminder.rule !== 'once') {
      // A cancelled series may cross its next slot during the grace period.
      const next = nextAfter(reminder, reminder.due)
      if (next != null && next <= now) reminder.due = latestDue(reminder, next, now)
    }
    return write(reminder, { insert, quiet })
  }
  function change(uid, input, group, fromKeypad = false) {
    guard(uid)
    dict(input, [
      'id',
      'version',
      'action',
      'note',
      'when',
      'rule',
      'important',
      'escalate',
      'phone',
      'persistent',
    ])
    const { action, id: key, version } = input
    check(
      ['done', 'skip', 'cancel', 'snooze', 'reschedule', 'edit'].includes(action) &&
        Number.isInteger(version),
      'Choose an action on the latest reminder.',
    )
    return tx(() => {
      const before = read(uid, key, version),
        reminder = { ...before },
        now = clock()
      dropDrafts(uid, key)
      if (action === 'cancel' || (action === 'done' && reminder.rule === 'once')) {
        history.close(before, reminder.rule === 'once' ? action : 'series', group)
        inc(action)
        run('DELETE FROM reminders WHERE id=?', key)
        run('DELETE FROM drafts WHERE uid=? AND expires<=?', uid, now)
        return null
      }
      let kind
      if (action === 'done' || action === 'skip') {
        if (action === 'skip')
          check(
            reminder.rule !== 'once' && reminder.due > now,
            'Open your reminders to check the current occurrence.',
            409,
          )
        kind = reminder.due > now ? 'skip' : 'complete'
        const following = reminder.rule.startsWith('r1.done.')
          ? afterCompletion(reminder, now, kind === 'skip')
          : nextAfter(reminder, Math.max(reminder.due, now))
        if (following === null) {
          history.close(before, 'done', group)
          inc(action)
          run('DELETE FROM reminders WHERE id=?', key)
          return null
        }
        reminder.due = following
      } else {
        const edit = action === 'edit'
        if (action === 'snooze') {
          reminder.due = snoozeTime(
            input.when,
            member(uid).zone || reminder.zone,
            reminder.due,
            now,
          ).due
        } else {
          if (input.when !== undefined && input.when !== '') {
            const t = parseWhen(
              input.when,
              member(uid).zone || reminder.zone,
              input.rule ?? reminder.rule,
              now,
            )
            Object.assign(reminder, t)
          } else {
            check(edit, 'Choose a new date or delay.')
            if (input.rule !== undefined && input.rule !== reminder.rule) {
              if (advanced(input.rule)) unpack(input.rule)
              else check(Object.hasOwn(options, input.rule), 'Invalid repeat option.')
              reminder.rule = input.rule
              reminder.anchor = reminder.due
            }
          }
          if (edit) {
            const draft = details(reminder)
            const note =
              input.note === undefined
                ? draft.note
                : text(input.note, 240, !!draft.src) || 'Return to this message'
            const persistent =
              input.persistent === undefined ? draft.persistent || 0 : interval(input.persistent)
            if (note !== draft.note || persistent !== (draft.persistent || 0))
              reminder.body = storage.seal('reminder/' + uid + '/' + key, {
                ...draft,
                note,
                persistent,
              })
            reminder.important = +bool(input.important, !!reminder.important)
            reminder.escalate = +bool(input.escalate, !!reminder.escalate)
            reminder.phone = +bool(input.phone, !!reminder.phone)
            check(reminder.due > now, 'Set a future time when editing a due reminder.')
          }
        }
        // Opening and saving an unchanged form must not consume the last real edit.
        if (Object.keys(before).every((k) => before[k] === reminder[k])) return project(before)
        check(
          hit(uid, 'change', policy().limits.change),
          'Too many changes in 24 hours. You can still complete or cancel reminders.',
          429,
        )
      }
      inc(action)
      reminder.version++
      return write(reminder, { before, group, kind, skipPhone: fromKeypad && action === 'snooze' })
    })
  }
  function latestDue(reminder, due, now) {
    const stillDue = (ms) => {
      const n = nextAfter(reminder, ms)
      return n !== null && n <= now
    }
    if (stillDue(due)) {
      // Collapse missed repeats to one current occurrence after a long outage.
      let lo = due,
        hi = now
      while (hi - lo > 1) {
        let mid = Math.floor((lo + hi) / 2)
        if (stillDue(mid)) lo = mid
        else hi = mid
      }
      due = nextAfter(reminder, lo)
    }
    return due
  }
  function advance() {
    const now = clock()
    for (const start of all('SELECT * FROM reminders WHERE next<=? ORDER BY next LIMIT 150', now)) {
      const reminder = { ...start }
      reminder.due = latestDue(reminder, reminder.next, now)
      reminder.version++
      tx(() => {
        delivery.expired(start)
        write(reminder)
        inc('advanced')
      })
    }
  }
  const { undo, closed, recent, recentCount } = history
  return {
    read,
    details,
    project,
    list,
    create,
    change,
    advance,
    undo,
    closed,
    recent,
    recentCount,
  }
}

module.exports = { createItems }
