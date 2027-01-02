'use strict'

// Verification, consent and suppression are separate states. Do not opt someone in when they verify.

const {
  CONSENT,
  DETAIL_CONSENT,
  NOTE_CONSENT,
  VERIFY_RETRY_MS,
  canText,
  valid,
} = require('./policy')
const { zone } = require('../reminders/time')
const { DAY } = require('../shared/constants')
const { bool, check } = require('../shared/validation')

function createContacts({
  sql,
  clock,
  v: storage,
  smsEnabled,
  usSms,
  detailsEnabled,
  notesEnabled,
}) {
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
    check(!bool(info.sms), 'Use the separate text agreement.', 409)
    const calls = bool(info.calls),
      urgent = bool(info.urgent) && calls,
      extended = bool(info.extendedWait) && calls,
      timeZone = zone(info.zone)
    check(
      !one('SELECT 1 FROM suppressed WHERE ph=?', current.ph),
      'This number opted out. Reverify after opting in with your carrier.',
      409,
    )
    check(info.confirm === true || !calls, 'Confirm your preferred delivery methods.')
    run(
      'UPDATE people SET calls=?,urgent=?,zone=?,updated=? WHERE ref=?',
      +calls,
      +urgent,
      !calls && info.keepTextZone ? current.zone : timeZone,
      clock(),
      ref,
    )
    if (!info.keepTextZone) run('UPDATE text_signups SET zone=? WHERE ref=?', timeZone, ref)
    if (extended) run('INSERT OR REPLACE INTO extended_call_wait VALUES (?,?)', ref, clock())
    else run('DELETE FROM extended_call_wait WHERE ref=?', ref)
    log(
      ref,
      current.ph,
      'voice:' + Number(calls) + Number(urgent) + ':extended:' + Number(extended),
    )
    return profile(ref)
  }
  // A phone card is valid for one contact and one consent state only. Also
  // bind it to the current challenge so an old modal cannot consume attempts
  // on a replacement call. The digest carries no usable grant or phone ID.
  function revision(ref) {
    valid(ref)
    const now = clock()
    const person = one(
      'SELECT ph,verified,updated,until,calls,sms FROM people WHERE ref=? AND until>?',
      ref,
      now,
    )
    const challenge = one('SELECT challenge FROM codes WHERE ref=? AND expires>?', ref, now)
    const seq = one('SELECT max(seq) AS n FROM consent WHERE ref=?', ref).n
    const signup = one('SELECT job,enabled FROM text_signups WHERE ref=?', ref)
    return storage
      .tag('phone-ui-version', JSON.stringify([ref, person, challenge, seq, signup]))
      .slice(0, 22)
  }
  function profile(ref) {
    valid(ref)
    const person = one('SELECT * FROM people WHERE ref=? AND until>?', ref, clock())
    const code = one('SELECT expires,requested FROM codes WHERE ref=? AND expires>?', ref, clock())
    const since = clock() - DAY
    const recent = all(
      'SELECT s.kind,s.at,s.state,d.channel,d.status,d.sample,c.job IS NOT NULL signup FROM spend s JOIN delivery_details d ON s.job=d.job LEFT JOIN confirmations c ON c.job=s.job WHERE s.ref=? AND s.at>? ORDER BY s.at DESC LIMIT 90',
      ref,
      since,
    ).map((o) => ({ ...o, sample: !!o.sample, signup: !!o.signup }))
    const base = {
      revision: revision(ref),
      smsEnabled,
      usSms,
      pending: code?.expires || null,
      retryMs: code ? Math.max(0, code.requested + VERIFY_RETRY_MS - clock()) : 0,
      recent,
    }
    if (!person) return { ...base, verified: false }
    const enrollment = one('SELECT enabled,requested,zone FROM text_signups WHERE ref=?', ref)
    const num = storage.open('contact/' + ref, person.num),
      last = num.slice(-4),
      smsAvailable = smsEnabled && canText(num, usSms)
    const choice =
      enrollment?.enabled && one('SELECT policy FROM text_formats WHERE ref=?', ref)?.policy
    return {
      ...base,
      verified: true,
      last,
      smsAvailable,
      detailsAvailable: detailsEnabled && smsAvailable,
      notesAvailable: notesEnabled && smsAvailable,
      notesRequested: choice === NOTE_CONSENT,
      detailed: !!(
        (detailsEnabled && choice === DETAIL_CONSENT) ||
        (notesEnabled && choice === NOTE_CONSENT)
      ),
      sms: !!(person.sms && enrollment?.enabled),
      smsPaused: !!(!person.sms && enrollment?.enabled),
      smsZone: enrollment?.zone || person.zone,
      smsPending: !!(enrollment && !enrollment.enabled && enrollment.requested > clock() - 120000),
      smsStopped: !!one('SELECT 1 FROM text_stops WHERE ph=?', person.ph),
      calls: !!person.calls,
      urgent: !!person.urgent,
      extendedWait: !!person.calls && !!one('SELECT 1 FROM extended_call_wait WHERE ref=?', ref),
      zone: person.zone,
      until: person.until,
      pending: code?.expires || null,
    }
  }
  function changeZone(ref, value) {
    valid(ref)
    const next = zone(value)
    const row = one('SELECT ph FROM people WHERE ref=? AND until>?', ref, clock())
    check(row, 'Verify your number first.', 409)
    tx(() => {
      run('UPDATE people SET zone=?,updated=? WHERE ref=?', next, clock(), ref)
      run('UPDATE text_signups SET zone=? WHERE ref=?', next, ref)
      log(ref, row.ph, 'local-hours')
    })
    return profile(ref)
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
  return { log, consent, profile, revision, block, remove, changeZone }
}

module.exports = { createContacts }
