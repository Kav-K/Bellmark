'use strict'

// Only the dedicated, authenticated web form starts an SMS enrollment.
// Neither a voice preference nor a carrier START keyword creates one.
const { TEXT_CONSENT, DETAIL_CONSENT, valid } = require('./policy')
const { zone, DT } = require('../reminders/time')
const { MIN, PHONE_FRESH } = require('../shared/constants')
const { id } = require('../shared/crypto')
const { check, Problem, validId } = require('../shared/validation')

function createTexts({ sql, clock, v, log, profile, reserve, detailsEnabled }) {
  const { one, run, tx } = sql
  function off(ref, ph, reason) {
    run('UPDATE people SET sms=0 WHERE ref=? AND ph=?', ref, ph)
    run('DELETE FROM text_signups WHERE ref=?', ref)
    log(ref, ph, reason)
  }
  // Never expose the grant to the web client or Monitor. It changes on
  // every explicit enable, even if a former account used the same number.
  function permission({ ref, at }) {
    valid(ref)
    const now = clock()
    if (!detailsEnabled || !Number.isSafeInteger(at) || at > now + 3000 || now - at > PHONE_FRESH)
      return null
    const item = one(
      `SELECT f.grant_id, s.zone FROM text_formats f JOIN text_signups s USING(ref)
       JOIN people p USING(ref) WHERE f.ref=? AND f.policy=? AND f.granted<=?
       AND s.enabled<=? AND p.sms=1 AND p.until>?`,
      ref,
      DETAIL_CONSENT,
      at,
      at,
      now,
    )
    if (!item || !validId(item.grant_id)) return null
    for (const ms of [at, now]) {
      const hour = DT(ms, item.zone).hour
      if (hour < 8 || hour >= 21) return null
    }
    return item.grant_id
  }
  function writeFormat(ref, ph, details) {
    if (details) {
      check(detailsEnabled && details === DETAIL_CONSENT, 'Detailed texts are unavailable.', 409)
      run('INSERT OR REPLACE INTO text_formats VALUES(?,?,?,?)', ref, id(), clock(), DETAIL_CONSENT)
      log(ref, ph, 'details-on:' + DETAIL_CONSENT)
    } else {
      run('DELETE FROM text_formats WHERE ref=?', ref)
      log(ref, ph, 'details-off')
    }
  }
  function format({ ref, details, confirm }) {
    valid(ref)
    check(details === false || (details === DETAIL_CONSENT && confirm === true))
    return tx(() => {
      const contact = one(
        'SELECT p.ph FROM people p JOIN text_signups s USING(ref) WHERE p.ref=? AND p.until>? AND p.sms=1 AND s.enabled IS NOT NULL',
        ref,
        clock(),
      )
      check(contact, 'Sign up for texts first.', 409)
      writeFormat(ref, contact.ph, details)
      return profile(ref)
    })
  }
  function prepare({ ref, enabled, confirm, policy, zone: tz, limits, details = false }) {
    valid(ref)
    check(typeof enabled === 'boolean')
    return tx(() => {
      const now = clock()
      const person = one('SELECT ph,num,sms,until FROM people WHERE ref=?', ref)
      if (!enabled) {
        if (person) off(ref, person.ph, 'texts-off')
        return null
      }
      check(
        confirm === true && policy === TEXT_CONSENT,
        'Select the text agreement and save it separately.',
        409,
      )
      check(person && person.until > now, 'Verify your phone first.', 409)
      check(
        details === false || (detailsEnabled && details === DETAIL_CONSENT),
        'Detailed texts are unavailable.',
        409,
      )
      const current = one('SELECT requested,enabled FROM text_signups WHERE ref=?', ref)
      if (person.sms && current?.enabled) return null
      check(
        !current || current.requested <= now - 2 * MIN,
        'Your confirmation is already being sent.',
        409,
      )
      const job = id()
      const num = v.open('contact/' + ref, person.num)
      reserve({
        job,
        kind: 'sms',
        ref,
        ph: person.ph,
        num,
        limits,
        ip: null,
        channel: 'sms',
        signup: true,
      })
      run(
        'INSERT OR REPLACE INTO text_signups(ref,job,requested,zone) VALUES(?,?,?,?)',
        ref,
        job,
        now,
        zone(tz),
      )
      if (details) writeFormat(ref, person.ph, details)
      log(ref, person.ph, 'texts-requested:' + TEXT_CONSENT)
      return { job, num }
    })
  }

  // Called inside the receipt transaction. A delayed acceptance never
  // overrides unsubscription, number removal or a newer confirmation.
  function receipt(spend, result) {
    if (spend.kind !== 'sms') return
    const { job, ref, ph } = spend
    const current = one(
      `SELECT s.*,p.ph,p.until FROM text_signups s
        JOIN people p USING(ref) WHERE p.ph=?`,
      ph,
    )
    if (result.state === 'blocked') {
      if (ph && (!current || current.requested <= spend.at)) {
        run('INSERT OR REPLACE INTO text_stops(ph,at) VALUES(?,?)', ph, clock())
        if (current) off(current.ref, ph, 'texts-carrier-stop')
      }
      return
    }
    if (!current || current.job !== job || current.ref !== ref) return
    if (current.until <= clock() || !result.sid || !['accepted', 'sent'].includes(result.state)) {
      off(ref, ph, 'text-confirmation-failed')
    } else if (current.enabled == null) {
      run('UPDATE people SET sms=1 WHERE ref=?', ref)
      run('UPDATE text_signups SET enabled=? WHERE job=?', clock(), job)
      run('DELETE FROM text_stops WHERE ph=?', ph)
      log(ref, ph, 'texts-on:' + TEXT_CONSENT)
    }
  }

  async function save(data, dispatch) {
    const pending = prepare(data)
    if (pending) {
      const state = await dispatch(pending.job, 'sms', pending.num, null, 'sms', false, null, true)
      if (state === 'blocked')
        throw new Problem('Texts are off. Reply START to the sender, then sign up here again.', 409)
      if (!['sent', 'accepted'].includes(state))
        throw new Problem('The carrier could not confirm signup. Text reminders are off.', 503)
    }
    return profile(data.ref)
  }
  return { save, receipt, format, permission }
}
module.exports = { createTexts }
