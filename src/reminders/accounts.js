'use strict'

// Keep Discord identity separate from the opaque phone reference. Pausing cancels due work.

const { zone } = require('./time')
const { HOUR, MIN } = require('../shared/constants')
const { bool, check, dict, validSnow } = require('../shared/validation')

function createAccounts({ sql, v: storage, clock, access }) {
  const { one, run, tx } = sql
  const uidFor = (discordId) => {
    check(validSnow(discordId), 'Discord account required.', 401)
    return storage.tag('member', discordId)
  }
  const phoneRef = (uid) => storage.tag('phone', uid)
  const get = (uid) => one('SELECT * FROM members WHERE uid=?', uid)
  function enter(discordId, installed = false, granted = false) {
    const uid = uidFor(discordId),
      now = clock()
    check(
      !one('SELECT 1 FROM erase_phone WHERE uid=?', uid),
      'Removal is in progress. Try again shortly.',
      409,
    )
    const old = get(uid)
    if (!old)
      run(
        'INSERT INTO members(uid,identity,installed,created,seen) VALUES(?,?,?,?,?)',
        uid,
        storage.seal('identity/' + uid, discordId),
        +installed,
        now,
        now,
      )
    else if ((installed && !old.installed) || now - old.seen > HOUR)
      run('UPDATE members SET seen=?,installed=max(?,installed) WHERE uid=?', now, +installed, uid)
    if (!old) access.onJoin(uid)
    if (granted)
      run('INSERT INTO grants VALUES(?,?) ON CONFLICT(uid) DO UPDATE SET at=excluded.at', uid, now)
    return uid
  }
  function who(uid) {
    const account = get(uid)
    check(account, 'Sign in again.', 401)
    return storage.open('identity/' + uid, account.identity)
  }
  function member(uid) {
    const account = get(uid)
    check(account, 'Sign in again.', 401)
    const suspended = !!access.read(uid)?.suspended
    return {
      suspended,
      zone: account.zone,
      follow: account.follow,
      callDelay: account.callDelay,
      enabled: !suspended && !!account.enabled,
      installed: !!account.installed,
      dmState: account.dmState,
      timeHelp: !one('SELECT 1 FROM manual_time_help WHERE uid=?', uid),
    }
  }
  function preferences(uid, input) {
    access.guard(uid)
    dict(input, ['zone', 'follow', 'callDelay', 'enabled', 'timeHelp'])
    const row = member(uid)
    const timeZone = input.zone !== undefined ? zone(input.zone) : row.zone
    const follow = input.follow ?? row.follow,
      delay = input.callDelay ?? row.callDelay
    check(
      [0, 1, 2].includes(follow) && [0, 5, 15].includes(delay),
      'Choose a valid follow-up option.',
    )
    const enabled = bool(input.enabled, row.enabled)
    const timeHelp = bool(input.timeHelp, row.timeHelp)
    return tx(() => {
      // Update future reminders only. A change after the due time must never revive a call.
      if (delay !== row.callDelay) {
        const offset = delay * MIN
        run(
          `UPDATE queue SET at=reminders.due+?, ready=reminders.due+?
          FROM reminders WHERE queue.rid=reminders.id AND queue.version=reminders.version
          AND reminders.uid=? AND reminders.due>? AND queue.kind='call' AND queue.state='waiting'`,
          offset,
          offset,
          uid,
          clock(),
        )
      }
      run(
        'UPDATE members SET zone=?,follow=?,callDelay=?,enabled=?,seen=? WHERE uid=?',
        timeZone,
        follow,
        delay,
        +enabled,
        clock(),
        uid,
      )
      if (timeHelp !== row.timeHelp)
        run(
          timeHelp
            ? 'DELETE FROM manual_time_help WHERE uid=?'
            : 'INSERT INTO manual_time_help VALUES(?)',
          uid,
        )
      if (!enabled)
        run(
          "UPDATE queue SET state='paused' WHERE state='waiting' AND at<=? AND rid IN(SELECT id FROM reminders WHERE uid=?)",
          clock(),
          uid,
        )
      return member(uid)
    })
  }
  return { uidFor, phoneRef, get, enter, who, member, preferences }
}

module.exports = { createAccounts }
