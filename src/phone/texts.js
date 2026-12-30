'use strict'

// Only the dedicated, authenticated web form starts an SMS enrollment.
// Neither a voice preference nor a carrier START keyword creates one.
const { TEXT_CONSENT, valid } = require('./policy')
const { zone } = require('../reminders/time')
const { MIN } = require('../shared/constants')
const { id } = require('../shared/crypto')
const { check, Problem } = require('../shared/validation')

function createTexts({ sql, clock, v, log, profile, reserve }) {
  const { one, run, tx } = sql
  function off(ref, ph, reason) {
    run('UPDATE people SET sms=0 WHERE ref=? AND ph=?', ref, ph)
    run('DELETE FROM text_signups WHERE ref=?', ref)
    log(ref, ph, reason)
  }
  function prepare({ ref, enabled, confirm, policy, zone: tz, limits }) {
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
  return { save, receipt }
}
module.exports = { createTexts }
