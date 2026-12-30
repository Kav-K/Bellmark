'use strict'

// One-time tests require confirmation. Scheduled calls also check consent, freshness and local quiet hours.

const { valid } = require('./policy')
const { DT } = require('../reminders/time')
const { MIN } = require('../shared/constants')
const { id } = require('../shared/crypto')
const { Problem, check, validId } = require('../shared/validation')

function createDelivery({ sql, v: storage, clock, reserve, log, dispatch }) {
  const { one, tx } = sql
  function send(data) {
    return deliver(data, false)
  }
  function sample({ ref, kind, limits, confirm }) {
    check(confirm === true && kind === 'call', 'Confirm this single test call.')
    return deliver({ ref, kind, job: id(), at: clock(), limits }, true)
  }
  async function deliver({ kind, ref, job, at, limits }, test) {
    valid(ref)
    check(validId(job) && ['sms', 'call'].includes(kind) && Number.isSafeInteger(at))
    const now = clock()
    if (at > now + 3000 || at < now - 2 * MIN) return { state: 'missed' }
    let phone
    try {
      phone = tx(() => {
        const user = one('SELECT * FROM people WHERE ref=? AND until>?', ref, now)
        if (!user) return { state: 'unverified' }
        if (user.updated > at) return { state: 'off' }
        if (!test) {
          if (!(kind === 'call' ? user.calls : user.sms)) return { state: 'off' }
          const localTime = DT(now, user.zone)
          if (
            kind === 'call' &&
            !user.urgent &&
            (localTime.weekday > 5
              ? localTime.hour < 10 || localTime.hour >= 18
              : localTime.hour < 9 || localTime.hour >= 21)
          )
            return { state: 'quiet' }
          if (kind === 'sms' && (localTime.hour < 8 || localTime.hour >= 21))
            return { state: 'quiet' }
        }
        const num = storage.open('contact/' + ref, user.num)
        const channel = kind === 'call' ? 'voice' : 'sms'
        reserve({ kind, ref, job, ph: user.ph, ip: null, limits, num, channel, test })
        if (test) log(ref, user.ph, 'single-' + kind)
        return { num, channel }
      })
    } catch (e) {
      if (!test && e instanceof Problem) return { state: e.status === 429 ? 'limit' : 'off' }
      throw e
    }
    if (phone.state) return phone
    return { state: await dispatch(job, kind, phone.num, null, phone.channel, test) }
  }
  return { send, sample }
}

module.exports = { createDelivery }
