'use strict'

// Verification, consent and suppression are separate states. Do not opt someone in when they verify.

const { CONSENT, VERIFY_RETRY_MS, canText, usNotice, valid } = require('./policy')
const { zone } = require('../reminders/time')
const { DAY } = require('../shared/constants')
const { bool, check } = require('../shared/validation')

function createContacts({ sql, clock, v: storage, smsEnabled, usSms }) {
  const { one, all, run, tx } = sql
  function log(ref, ph, event) {
    run(
      'INSERT INTO consent(ph,ref,at,event,policy,expires) VALUES(?,?,?,?,?,?)',
      ph,
      ref,
      clock(),
      event,
      CONSENT,
      clock() + 180 * DAY,
    )
  }
  function consent(ref, info) {
    valid(ref)
    const current = one('SELECT * FROM people WHERE ref=? AND until>?', ref, clock())
    check(current, 'Verify your number first.', 409)
    if (info.sms)
      check(
        smsEnabled && canText(storage.open('contact/' + ref, current.num), usSms),
        usNotice,
        409,
      )
    const sms = bool(info.sms),
      calls = bool(info.calls),
      urgent = bool(info.urgent) && calls,
      timeZone = zone(info.zone)
    check(
      !one('SELECT 1 FROM suppressed WHERE ph=?', current.ph),
      'This number opted out. Reverify after opting in with your carrier.',
      409,
    )
    check(info.confirm === true || (!sms && !calls), 'Confirm your preferred delivery methods.')
    run(
      'UPDATE people SET sms=?,calls=?,urgent=?,zone=?,updated=? WHERE ref=?',
      +sms,
      +calls,
      +urgent,
      timeZone,
      clock(),
      ref,
    )
    log(ref, current.ph, 'prefs:' + Number(sms) + Number(calls) + Number(urgent))
    return profile(ref)
  }
  function profile(ref) {
    valid(ref)
    const person = one('SELECT * FROM people WHERE ref=? AND until>?', ref, clock())
    const code = one('SELECT expires,requested FROM codes WHERE ref=? AND expires>?', ref, clock())
    const since = clock() - DAY
    const recent = all(
      'SELECT s.kind,s.at,s.state,d.channel,d.status,d.sample FROM spend s JOIN delivery_details d ON s.job=d.job WHERE s.ref=? AND s.at>? ORDER BY s.at DESC LIMIT 6',
      ref,
      since,
    ).map((o) => ({ ...o, sample: !!o.sample }))
    const base = {
      smsEnabled,
      usSms,
      pending: code?.expires || null,
      retryMs: code ? Math.max(0, code.requested + VERIFY_RETRY_MS - clock()) : 0,
      recent,
    }
    if (!person) return { ...base, verified: false }
    const num = storage.open('contact/' + ref, person.num),
      last = num.slice(-4),
      smsAvailable = smsEnabled && canText(num, usSms)
    return {
      ...base,
      verified: true,
      last,
      smsAvailable,
      sms: smsAvailable && !!person.sms,
      calls: !!person.calls,
      urgent: !!person.urgent,
      zone: person.zone,
      until: person.until,
      pending: code?.expires || null,
    }
  }
  function block(ph) {
    run('INSERT OR REPLACE INTO suppressed VALUES(?,?)', ph, clock())
    run('DELETE FROM codes WHERE ph=?', ph)
    run('DELETE FROM people WHERE ph=?', ph)
  }
  function remove(ref) {
    valid(ref)
    tx(() => {
      const person = one('SELECT ph FROM people WHERE ref=?', ref)
      if (person) log(ref, person.ph, 'revoked')
      run('DELETE FROM people WHERE ref=?', ref)
      run('DELETE FROM codes WHERE ref=?', ref)
    })
    return { verified: false }
  }
  return { log, consent, profile, block, remove }
}

module.exports = { createContacts }
