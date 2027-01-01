'use strict'

// Keep Discord identity separate from the opaque phone reference. Pausing cancels due work.

const { zone } = require('./time')
const { HOUR, MIN } = require('../shared/constants')
const { bool, check, dict, validSnow } = require('../shared/validation')

function createAccounts({ chat, sql, v: storage, clock, access }) {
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
    if (installed && !old?.installed) run('DELETE FROM dm_installs WHERE uid=? AND usable=1', uid)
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
      briefing: one('SELECT hour FROM morning WHERE uid=?', uid)?.hour ?? null,
      chat: !!one('SELECT 1 FROM chat_settings WHERE uid=?', uid),
      timeHelp: !one('SELECT 1 FROM manual_time_help WHERE uid=?', uid),
    }
  }
  function preferences(uid, input) {
    access.guard(uid)
    dict(input, ['zone', 'follow', 'callDelay', 'enabled', 'timeHelp', 'chat', 'briefing'])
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
    const useChat = bool(input.chat, row.chat)
    check(
      !useChat || (row.installed && timeZone),
      'Set a time zone and add Bellmark before enabling chat.',
    )
    const hour = input.briefing === undefined ? row.briefing : input.briefing
    check(
      hour === null ||
        (Number.isInteger(hour) && hour >= 5 && hour <= 11 && timeZone && row.installed),
      'Set a time zone and choose a morning hour from 5 to 11.',
    )
    return tx(() => {
      if (hour !== row.briefing || (timeZone !== row.zone && hour !== null))
        run(
          'INSERT INTO morning(uid,hour) VALUES (?,?) ON CONFLICT(uid) DO UPDATE SET hour=excluded.hour,checked=0',
          uid,
          hour,
        )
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
      if (useChat !== row.chat) chat.enable(uid, useChat)
      if (useChat && timeZone !== row.zone) chat.begin(uid, true)
      if (timeHelp !== row.timeHelp)
        run(
          timeHelp
            ? 'DELETE FROM manual_time_help WHERE uid=?'
            : 'INSERT INTO manual_time_help VALUES(?)',
          uid,
        )
      // Fence both ends of a pause. A quick off/on or a provider outage
      // cannot revive a previously leased job or its delayed phone call.
      // Leave occurrences that have not yet come due intact.
      const paused = !enabled || !row.enabled
      if (paused || !follow)
        run(
          "UPDATE push_jobs SET state='off' WHERE state IN ('waiting','working') AND (followup=1 OR (?=1 AND at<=?)) AND device IN (SELECT id FROM devices WHERE uid=?)",
          +paused,
          clock(),
          uid,
        )
      if (!follow)
        run(
          "UPDATE queue SET state='off', lease=NULL WHERE kind IN ('nudge','again1','again2') AND state IN ('waiting','working') AND rid IN(SELECT id FROM reminders WHERE uid=? AND due<=?)",
          uid,
          clock(),
        )
      if (paused)
        run(
          "UPDATE queue SET state='paused', lease=NULL WHERE state IN ('waiting','working') AND rid IN(SELECT id FROM reminders WHERE uid=? AND due<=?)",
          uid,
          clock(),
        )
      return member(uid)
    })
  }
  return { uidFor, phoneRef, get, enter, who, member, preferences }
}

module.exports = { createAccounts }
