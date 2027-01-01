'use strict'

// Account deletion cascades locally. The phone removal request survives until the other process acknowledges it.

const { DAY } = require('../shared/constants')

function createRetention({ sql, clock, inc, get, claim, beforeRemoval, installs }) {
  const { one, all, run, tx } = sql
  function erase(uid) {
    beforeRemoval(uid)
    run('INSERT OR REPLACE INTO erase_phone VALUES(?,?)', uid, clock())
    run('DELETE FROM members WHERE uid=?', uid)
    inc('deletedAccounts')
  }
  function purge(uid) {
    return tx(() => {
      installs.block(uid)
      erase(uid)
    })
  }
  function revokeGrant(uid, at) {
    return tx(() => {
      if (!claim('revoked/' + uid + '/' + at)) return false
      installs.block(uid, at)
      const member = get(uid)
      // Also fence an in-flight web sign-in before its first account write.
      if (!member) return true
      if (at < (one('SELECT at FROM grants WHERE uid=?', uid)?.at ?? member.created)) return false
      erase(uid)
      inc('discord_revoked')
      return true
    })
  }
  function clear() {
    const now = clock()
    tx(() => {
      run('DELETE FROM dm_installs WHERE expires<=?', now)
      run('DELETE FROM device_grants WHERE expires<=?', now)
      run('DELETE FROM devices WHERE expires<=?', now)
      run('DELETE FROM push_jobs WHERE at<?', now - DAY)
      run('DELETE FROM handled WHERE expire<=?', now)
      run('DELETE FROM drafts WHERE expires<=?', now)
      run('UPDATE chat_settings SET memory=NULL,pending=NULL,expires=NULL WHERE expires<=?', now)
      run('DELETE FROM recent_edits WHERE expires<=?', now)
      run('DELETE FROM recent_closed WHERE expires<=?', now)
      run('DELETE FROM reminders WHERE erase<=?', now)
      run('DELETE FROM delivery_log WHERE at<=?', now - 7 * DAY)
      run('DELETE FROM hits WHERE at<=?', now - DAY)
      run('DELETE FROM counts WHERE day<?', Math.floor(now / DAY) - 90)
      for (const { uid } of all(
        'SELECT uid FROM members WHERE seen<? AND NOT EXISTS(SELECT 1 FROM reminders WHERE uid=members.uid) LIMIT 100',
        now - 180 * DAY,
      )) {
        installs.block(uid)
        beforeRemoval(uid)
        run('INSERT OR IGNORE INTO erase_phone VALUES(?,?)', uid, now)
        run('DELETE FROM members WHERE uid=?', uid)
      }
    })
  }
  return { purge, revokeGrant, clear }
}

module.exports = { createRetention }
