'use strict'

// One-time tests require confirmation. Scheduled calls also check consent, freshness and local quiet hours.

const { valid } = require('./policy')
const { detailedText, smsParts, plainNote } = require('./content')
const { DT } = require('../reminders/time')
const { CALL_WINDOW, BUSY_CALL_WINDOW, SMS_WINDOW, PHONE_FRESH } = require('../shared/constants')
const { Spacing } = require('./budget')
const { LinesBusy } = require('./lines')
const { id } = require('../shared/crypto')
const { Problem, check, validId } = require('../shared/validation')

function createDelivery({ sql, v: storage, clock, reserve, log, dispatch, permission, lines }) {
  const { one, tx } = sql
  function send(data) {
    return deliver(data, false)
  }
  function sample({ ref, kind, limits, confirm }) {
    check(confirm === true && kind === 'call', 'Confirm this single test call.')
    return deliver({ ref, kind, job: id(), at: clock(), limits }, true)
  }
  async function deliver({ kind, ref, job, at, limits, detail, grant }, test) {
    valid(ref)
    check(validId(job) && ['sms', 'call'].includes(kind) && Number.isSafeInteger(at))
    const now = clock()
    const window = test ? PHONE_FRESH : kind === 'call' ? BUSY_CALL_WINDOW : SMS_WINDOW
    if (at > now + 3000 || at < now - window) return { state: 'missed' }
    let phone
    try {
      phone = tx(() => {
        // A late start requires a current grant predating this reminder
        // and actual line pressure that began before the ordinary cutoff.
        // A stale admission after downtime does not qualify.
        if (
          kind === 'call' &&
          now - at > CALL_WINDOW &&
          (!lines.busySinceDeadline(at) ||
            !one('SELECT 1 FROM extended_call_wait WHERE ref=? AND granted<=?', ref, at))
        )
          return { state: 'missed' }
        const user = one('SELECT * FROM people WHERE ref=? AND until>?', ref, now)
        if (!user) return { state: 'unverified' }
        const text =
          kind === 'sms' ? one('SELECT enabled,zone FROM text_signups WHERE ref=?', ref) : null
        if (kind === 'call' ? user.updated > at : !text?.enabled || text.enabled > at)
          return { state: 'off' }
        if (!test) {
          if (!(kind === 'call' ? user.calls : user.sms)) return { state: 'off' }
          // A job must be allowed both at its scheduled time and when a
          // line opens. Never "catch up" a quiet-hours call after opening.
          for (const instant of [at, now]) {
            const { hour, weekday } = DT(instant, text?.zone || user.zone)
            if (
              kind === 'call' &&
              !user.urgent &&
              (weekday > 5 ? hour < 10 || hour >= 18 : hour < 9 || hour >= 21)
            )
              return { state: 'quiet' }
            if (kind === 'sms' && (hour < 8 || hour >= 21)) return { state: 'quiet' }
          }
        }
        const num = storage.open('contact/' + ref, user.num)
        const channel = kind === 'call' ? 'voice' : 'sms'
        // Re-read the enrollment inside this reservation. A stale grant
        // can never move its payload to a new or opted-out recipient.
        const scope = kind === 'sms' && validId(grant) ? permission({ ref, at }) : null
        const authorized = scope?.notesOnly
          ? scope.grant === grant && plainNote(detail)
          : !!scope && scope === grant
        const content = authorized ? { detail, at } : null
        const parts = content ? smsParts(detailedText(detail, at)) : 1
        const slot = reserve({
          kind,
          ref,
          job,
          ph: user.ph,
          ip: null,
          limits,
          num,
          channel,
          test,
          parts,
        })
        if (test) log(ref, user.ph, 'single-' + kind)
        return { num, channel, slot, content }
      })
    } catch (e) {
      if (!test && e instanceof Spacing) return { state: 'limit', retryAt: e.retryAt }
      if (!test && e instanceof LinesBusy) {
        lines.noteBusy()
        return { state: 'line_busy' }
      }
      if (!test && e instanceof Problem) return { state: e.status === 429 ? 'limit' : 'off' }
      throw e
    }
    if (phone.state) return phone
    return {
      state: await dispatch(
        job,
        kind,
        phone.num,
        null,
        phone.channel,
        test,
        phone.slot,
        false,
        phone.content,
      ),
    }
  }
  return { send, sample }
}

module.exports = { createDelivery }
