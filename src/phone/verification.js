'use strict'

// Replace any prior challenge in the reservation transaction. A successful code never grants delivery consent.

const { VERIFY_RETRY_MS, destination, valid, validRef } = require('./policy')
const { zone } = require('../reminders/time')
const { DAY, MIN } = require('../shared/constants')
const { id, same } = require('../shared/crypto')
const { Problem, check } = require('../shared/validation')

const { randomInt } = require('node:crypto')
function createVerification({ sql, v: storage, clock, reserve, log, dispatch, profile }) {
  const { one, run, tx } = sql
  async function request({ ref, number, ip, confirm, limits, channel = 'voice' }) {
    valid(ref)
    check(
      validRef(ip) && confirm === true,
      'Confirm that you own this number and want a single verification code.',
    )
    check(channel === 'voice', 'Choose the verification call.', 409)
    const num = destination(number),
      ph = storage.tag('phone', num)
    const requested = clock(),
      job = id(),
      code = String(randomInt(0, 1000000)).padStart(6, '0')
    const mac = storage.tag('code', ref + ':' + job + ':' + code)
    const slot = tx(() => {
      check(
        !one('SELECT 1 FROM people WHERE ph=? AND ref<>? AND until>?', ph, ref, clock()),
        'Unable to verify this number. Try another number you own.',
        409,
      )
      const slot = reserve({ job, kind: 'verify', ph, ref, ip, limits, num, channel })
      log(ref, ph, 'requested-' + channel)
      run('DELETE FROM codes WHERE ph=? OR ref=?', ph, ref)
      run(
        'INSERT INTO codes VALUES (?,?,?,?,?,0,?,?)',
        ref,
        ph,
        storage.seal('pending/' + ref, num),
        mac,
        requested + 5 * MIN,
        requested,
        job,
      )
      return slot
    })
    const state = await dispatch(job, 'verify', num, code, channel, false, slot)
    if (!['sent', 'accepted', 'uncertain'].includes(state)) {
      run('DELETE FROM codes WHERE challenge=?', job)
      throw new Problem(
        state === 'blocked'
          ? 'This number is opted out. Manage consent with your carrier.'
          : 'The provider could not send the code. Please use Discord for now.',
        503,
      )
    }
    return {
      pending: requested + 5 * MIN,
      retryMs: Math.max(0, requested + VERIFY_RETRY_MS - clock()),
      channel,
      uncertain: state === 'uncertain',
    }
  }
  function verify({ ref, code, zone: timeZone }) {
    valid(ref)
    check(typeof code === 'string' && /^\d{6}$/.test(code), 'Enter the six-digit code.')
    timeZone = zone(timeZone)
    const challenge = one('SELECT * FROM codes WHERE ref=? AND expires>? AND tries<5', ref, clock())
    const correct =
      challenge &&
      same(challenge.mac, storage.tag('code', ref + ':' + challenge.challenge + ':' + code))
    if (!correct) {
      run('UPDATE codes SET tries=tries+1 WHERE ref=?', ref)
      run('DELETE FROM codes WHERE ref=? AND tries>=5', ref)
      throw new Problem(
        'The code is incorrect or expired. Check the digits you heard or request another call.',
      )
    }
    return tx(() => {
      check(!one('SELECT 1 FROM suppressed WHERE ph=?', challenge.ph), 'This number is opted out.')
      check(
        !one('SELECT 1 FROM people WHERE ph=? AND ref<>? AND until>?', challenge.ph, ref, clock()),
        'Unable to verify this number.',
      )
      const num = storage.open('pending/' + ref, challenge.num)
      run('DELETE FROM people WHERE ph=? OR ref=?', challenge.ph, ref)
      run(
        'INSERT INTO people VALUES(?,?,?,?,?,0,0,0,?,?)',
        ref,
        challenge.ph,
        storage.seal('contact/' + ref, num),
        clock(),
        clock() + 90 * DAY,
        timeZone,
        clock(),
      )
      run('DELETE FROM codes WHERE ref=?', ref)
      log(ref, challenge.ph, 'verified')
      return profile(ref)
    })
  }
  return { request, verify }
}

module.exports = { createVerification }
