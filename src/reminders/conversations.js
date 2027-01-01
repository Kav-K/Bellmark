'use strict'

const { MIN } = require('../shared/constants')
const { id, same } = require('../shared/crypto')
const { check } = require('../shared/validation')

// Deleting the pending review when a newer message arrives prevents an old
// button from acting on yesterday's interpretation of "that one".
function conversations({ sql, clock, v }) {
  const { one, run, tx } = sql
  const row = (uid) => one('SELECT * FROM chat_settings WHERE uid=?', uid)
  const label = (uid, epoch) => 'chat/' + uid + '/' + epoch
  function enable(uid, value) {
    if (value) run('INSERT OR IGNORE INTO chat_settings(uid,epoch) VALUES(?,?)', uid, id())
    else run('DELETE FROM chat_settings WHERE uid=?', uid)
  }
  function begin(uid, forget = false) {
    return tx(() => {
      const r = row(uid)
      check(r, 'Turn on chat first with /chat.')
      const context =
        !forget && r.memory && r.expires > clock() ? v.open(label(uid, r.epoch), r.memory) : {}
      const epoch = id()
      run('DELETE FROM drafts WHERE uid=? AND id=?', uid, r.pending)
      run(
        'UPDATE chat_settings SET epoch=?,memory=NULL,pending=NULL,expires=? WHERE uid=?',
        epoch,
        clock() + 20 * MIN,
        uid,
      )
      return { epoch, context }
    })
  }
  function valid(uid, epoch) {
    const r = row(uid)
    return !!(r && r.expires > clock() && same(epoch, r.epoch))
  }
  function remember(uid, epoch, context, pending = null) {
    check(valid(uid, epoch), 'Chat changed. Send a new message.', 409)
    const safe = {
      turns: (context.turns || []).slice(-6),
      focus: (context.focus || []).slice(0, 10),
    }
    const cipher = v.seal(label(uid, epoch), safe)
    run(
      'UPDATE chat_settings SET memory=?,expires=?,pending=? WHERE uid=? AND epoch=?',
      cipher,
      clock() + 20 * MIN,
      pending,
      uid,
      epoch,
    )
  }
  return { enable, begin, remember, valid }
}
module.exports = { conversations }
