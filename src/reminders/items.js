'use strict'

// Create, change and advance a reminder. Write its version and delivery jobs in the same transaction.

const { sourceUrl } = require('../discord/links')
const { textAllowed } = require('./limits')
const { stamp } = require('./interpretation')
const { DT, nextAfter, options, parseWhen, snoozeTime } = require('./time')
const { DAY, MIN } = require('../shared/constants')
const { id } = require('../shared/crypto')
const { bool, check, dict, text, validId } = require('../shared/validation')

function createItems({ sql, clock, v: storage, member, policy, hit, inc, claim, guard }) {
  const { one, all, run, tx } = sql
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
    const { note, src } = details(reminder)
    const statuses = all(
      'SELECT kind,state,at FROM queue WHERE rid=? AND version=?',
      reminder.id,
      reminder.version,
    )
    const state = Object.fromEntries(statuses.map((s) => [s.kind, s.state]))
    return {
      id: reminder.id,
      version: reminder.version,
      note,
      jump: sourceUrl(src),
      exact: stamp(DT(reminder.due, reminder.zone)),
      due: reminder.due,
      next: reminder.next,
      zone: reminder.zone,
      rule: reminder.rule,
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
  function write(reminder, created = false) {
    // Competing actions use an occurrence version. Old buttons never consume the next occurrence.
    const next = nextAfter(reminder, reminder.due),
      erase = reminder.rule === 'once' ? reminder.due + 7 * DAY : reminder.due + 3660 * DAY
    if (created)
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
    if (reminder.escalate) {
      put('again1', 5)
      put('again2', 15)
    }
    if (reminder.phone) {
      if (textAllowed(policy().limits)) put('sms', 0)
      if (reminder.important) put('call', member(reminder.uid).callDelay)
    }
    return project(read(reminder.uid, reminder.id))
  }
  function create(uid, input, src = null, submission) {
    guard(uid)
    dict(input, ['note', 'when', 'rule', 'important', 'escalate', 'phone'])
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
    const body = storage.seal('reminder/' + uid + '/' + key, { note, src })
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
      check(
        one('SELECT count(*) n FROM reminders WHERE uid=?', uid).n < limits.active,
        'You’ve reached your active reminder limit. Remove a reminder first.',
        429,
      )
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
        true,
      )
      inc('created')
      return item
    })
  }
  function change(uid, input) {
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
    ])
    const { action, id: key, version } = input
    check(
      ['done', 'cancel', 'snooze', 'reschedule', 'edit'].includes(action) &&
        Number.isInteger(version),
      'Choose an action on the latest reminder.',
    )
    return tx(() => {
      const reminder = read(uid, key, version),
        now = clock()
      inc(action)
      // A stale edit form must not keep a second copy of a completed note.
      for (const draft of all('SELECT id,body FROM drafts WHERE uid=?', uid)) {
        const form = storage.open('draft/' + uid + '/' + draft.id, draft.body)
        if (form.edit?.id === key || form.nap?.id === key)
          run('DELETE FROM drafts WHERE uid=? AND id=?', uid, draft.id)
      }
      if (action === 'cancel' || (action === 'done' && reminder.rule === 'once')) {
        run('DELETE FROM reminders WHERE id=?', key)
        run('DELETE FROM drafts WHERE uid=? AND expires<=?', uid, now)
        return null
      }
      if (action === 'done') reminder.due = nextAfter(reminder, Math.max(reminder.due, now))
      else {
        check(
          hit(uid, 'change', policy().limits.change),
          'Too many changes in 24 hours. You can still complete or cancel reminders.',
          429,
        )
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
              check(Object.hasOwn(options, input.rule), 'Invalid repeat option.')
              reminder.rule = input.rule
              reminder.anchor = reminder.due
            }
          }
          if (edit) {
            const draft = details(reminder)
            if (input.note !== undefined) {
              draft.note = text(input.note, 240, !!draft.src) || 'Return to this message'
              reminder.body = storage.seal('reminder/' + uid + '/' + key, draft)
            }
            reminder.important = +bool(input.important, !!reminder.important)
            reminder.escalate = +bool(input.escalate, !!reminder.escalate)
            reminder.phone = +bool(input.phone, !!reminder.phone)
            check(reminder.due > now, 'Set a future time when editing a due reminder.')
          }
        }
      }
      reminder.version++
      return write(reminder)
    })
  }
  function advance() {
    const now = clock()
    for (const start of all('SELECT * FROM reminders WHERE next<=? ORDER BY next LIMIT 150', now)) {
      const reminder = { ...start }
      let due = reminder.next
      if (nextAfter(reminder, due) <= now) {
        // Collapse missed repeats to one current occurrence after a long outage.
        let lo = due,
          hi = now
        while (hi - lo > 1) {
          let mid = Math.floor((lo + hi) / 2)
          if (nextAfter(reminder, mid) <= now) lo = mid
          else hi = mid
        }
        due = nextAfter(reminder, lo)
      }
      reminder.due = due
      reminder.version++
      tx(() => {
        write(reminder)
        inc('advanced')
      })
    }
  }
  return { read, details, project, list, create, change, advance }
}

module.exports = { createItems }
