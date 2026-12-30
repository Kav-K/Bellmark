'use strict'

// Short-lived drafts connect the Discord form to the web calendar without carrying notes in the URL.

const { MIN } = require('../shared/constants')
const { id } = require('../shared/crypto')
const { check, validId } = require('../shared/validation')

function createDrafts({ sql, v: storage, clock, get }) {
  const { one, run } = sql
  function draft(uid, info, ttl = 20 * MIN) {
    const token = id()
    check(get(uid), 'Sign in again.', 401)
    run(
      'DELETE FROM drafts WHERE id IN (SELECT id FROM drafts WHERE uid=? ORDER BY expires DESC LIMIT -1 OFFSET 11)',
      uid,
    )
    run(
      'INSERT INTO drafts VALUES (?,?,?,?)',
      token,
      uid,
      storage.seal('draft/' + uid + '/' + token, info),
      clock() + ttl,
    )
    return token
  }
  function readDraft(uid, token, remove = false) {
    const draftRow =
      validId(token) &&
      one('SELECT * FROM drafts WHERE id=? AND uid=? AND expires>?', token, uid, clock())
    check(draftRow, 'That form expired. Reopen the message or use /reminders.', 404)
    const data = storage.open('draft/' + uid + '/' + token, draftRow.body)
    if (remove) run('DELETE FROM drafts WHERE id=?', token)
    return data
  }
  return { draft, readDraft }
}

module.exports = { createDrafts }
