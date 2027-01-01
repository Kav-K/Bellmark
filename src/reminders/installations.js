'use strict'

// A personal installation through Discord has no website callback. Keep only
// the keyed account reference and time until a private channel is verified.
// Never use a DM or a website sign-in alone as proof of an installation.
const { DAY, MIN } = require('../shared/constants')

function installations({ sql, clock, get, accounts, access, inc }) {
  const { one, run, tx } = sql
  const waiting = new Map()
  function proof(uid) {
    return one('SELECT at FROM dm_installs WHERE uid=? AND usable=1 AND expires>?', uid, clock())
      ?.at
  }
  function record(uid, at, usable) {
    const age = clock() - at
    // A late or freshly re-signed retry cannot keep extending an install.
    // Keep an ordering marker longer than the entire acceptance window.
    if (
      usable &&
      (age > 10 * MIN || age < -5000 || get(uid)?.installed || access.read(uid)?.suspended)
    )
      return false
    const { changes } = run(
      `INSERT INTO dm_installs(uid,at,usable,expires) VALUES(?,?,?,?)
       ON CONFLICT(uid) DO UPDATE SET at=excluded.at,usable=excluded.usable,expires=excluded.expires
       WHERE excluded.at>dm_installs.at OR
       (excluded.at=dm_installs.at AND excluded.usable<dm_installs.usable)`,
      uid,
      at,
      +usable,
      usable ? at + 30 * DAY : clock() + DAY,
    )
    if (changes) waiting.get(uid)?.resolve(usable ? at : undefined)
    return !!changes
  }
  function authorize(uid, at) {
    if (record(uid, at, true)) inc('discord_install_received')
  }
  function block(uid, at) {
    // A local account deletion also invalidates a grant with slight clock skew.
    record(uid, at ?? Math.max(clock(), proof(uid) ?? 0), false)
  }
  function predatesAccount(uid, messageAt) {
    const since = one(
      'SELECT coalesce(g.at,m.created) AS since FROM members m LEFT JOIN grants g ON m.uid=g.uid WHERE m.uid=?',
      uid,
    )?.since
    return messageAt < since
  }
  function fresh(time) {
    return Number.isSafeInteger(time) && time >= clock() - 2 * MIN && time <= clock() + 5000
  }
  // A DM and the signed event travel separately. If the DM wins the race,
  // give the event a few seconds to arrive. No polling or persistent inbox.
  function wait(uid) {
    const at = proof(uid)
    if (at !== undefined) return at
    if (waiting.has(uid) || waiting.size >= 512) return
    return new Promise((resolve) => {
      const timer = setTimeout(() => finish(), 4000)
      function finish(value) {
        clearTimeout(timer)
        waiting.delete(uid)
        resolve(value)
      }
      waiting.set(uid, { resolve: finish })
    })
  }
  function redeem(discordId, at, messageAt) {
    const uid = accounts.uidFor(discordId)
    return tx(() => {
      if (
        !fresh(messageAt) ||
        messageAt < at ||
        proof(uid) !== at ||
        get(uid)?.installed ||
        access.read(uid)?.suspended ||
        one('SELECT 1 FROM erase_phone WHERE uid=?', uid)
      )
        return false
      accounts.enter(discordId, true)
      // Compare deauthorization with the actual install time, not the
      // later arrival time of the DM. Preserve any newer OAuth grant.
      run(
        'INSERT INTO grants(uid,at) VALUES(?,?) ON CONFLICT(uid) DO UPDATE SET at=max(at,excluded.at)',
        uid,
        at,
      )
      inc('discord_first_dm')
      return !access.read(uid).suspended
    })
  }
  return { authorize, block, fresh, wait, redeem, predatesAccount }
}
module.exports = { installations }
