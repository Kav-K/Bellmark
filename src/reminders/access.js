'use strict'

// A personal pause and an operator suspension are independent. Changing
// access invalidates sessions and proposals without editing a reminder.
const { DAY } = require('../shared/constants')
const { check, dict } = require('../shared/validation')

function createAccess({ sql, clock, inc }) {
  const { one, run, tx } = sql
  const read = (uid) =>
    one('SELECT handle,version,suspended,changed,via FROM account_access WHERE uid=?', uid)
  function guard(uid) {
    const access = read(uid)
    check(access, 'Sign in again.', 401)
    check(
      !access.suspended,
      'Your Bellmark account is suspended. Visit the calendar for help or to remove your account.',
      403,
    )
    return access
  }
  function sessionVersion(uid) {
    const row = read(uid)
    return row ? row.handle + '.' + row.version : null
  }
  // Keep at most the existing one-day abuse window after removal. No
  // profile or moderation notes survive account deletion.
  function beforeRemoval(uid) {
    if (read(uid)?.suspended) run("INSERT INTO hits VALUES(?, 'suspension', ?)", uid, clock())
  }
  function onJoin(uid) {
    if (
      one(
        "SELECT 1 FROM hits WHERE uid=? AND kind='suspension' AND at>? LIMIT 1",
        uid,
        clock() - DAY,
      )
    )
      run("UPDATE account_access SET suspended=1,changed=?,via='rejoin' WHERE uid=?", clock(), uid)
  }
  function moderate(input, via) {
    dict(input, ['handle', 'version', 'action'])
    const { handle, version, action } = input
    check(
      typeof handle === 'string' &&
        /^[a-f0-9]{32}$/.test(handle) &&
        Number.isSafeInteger(version) &&
        version > 0,
      'Choose an account again.',
    )
    check(
      ['suspend', 'restore'].includes(action) && ['monitor', 'remind'].includes(via),
      'Choose suspend or restore.',
    )
    return tx(() => {
      const row = one('SELECT uid,version,suspended FROM account_access WHERE handle=?', handle)
      check(row, 'This account no longer exists. Refresh the list.', 404)
      const suspended = action === 'suspend',
        now = clock()
      check(
        row.version === version && !!row.suspended !== suspended,
        'Access changed in another tab. Refresh before continuing.',
        409,
      )
      run(
        'UPDATE account_access SET version=version+1,suspended=?,changed=?,via=? WHERE uid=?',
        +suspended,
        now,
        via,
        row.uid,
      )
      if (!suspended) run("DELETE FROM hits WHERE uid=? AND kind='suspension'", row.uid)
      run('DELETE FROM chat_settings WHERE uid=?', row.uid)
      run('DELETE FROM drafts WHERE uid=?', row.uid)
      run('DELETE FROM recent_edits WHERE rid IN (SELECT id FROM reminders WHERE uid=?)', row.uid)
      run('DELETE FROM recent_closed WHERE uid=?', row.uid)
      // Cancel leases, retries and late follow-ups for the entire occurrence.
      // Future occurrences remain eligible only after an explicit restore.
      run(
        `UPDATE queue SET state='paused',lease=NULL
           WHERE state IN ('waiting','working') AND rid IN (
             SELECT id FROM reminders r WHERE r.uid=? AND (r.due<=? OR queue.state='working')
           )`,
        row.uid,
        now,
      )
      inc('access_' + action)
      return { handle, version: version + 1, suspended }
    })
  }
  return { read, guard, sessionVersion, beforeRemoval, onJoin, moderate }
}

module.exports = { createAccess }
