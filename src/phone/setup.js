'use strict'

// Both surfaces share the same account-age rule, attempts and spending pool.
// The web caller supplies a keyed network tag. The Discord gateway gets no
// client IP, so it supplies an independent account bucket instead.
const { DAY } = require('../shared/constants')
const { check, dict, validId } = require('../shared/validation')
const { textAllowed } = require('../reminders/limits')

function verification(p, uid, tel, action, body, network, revision) {
  const member = p.member(uid),
    limits = p.policy().limits
  const ref = p.phoneRef(uid)
  check(
    member.installed && member.zone,
    'Install Bellmark and save your time zone before phone setup.',
  )
  check(limits.phone && limits.verify && limits.allVerify, 'Phone setup is currently paused.', 503)
  const created = Number(BigInt(p.who(uid)) >> 22n) + 1420070400000
  check(
    p.clock() - created > 7 * DAY,
    'To protect phone delivery, use a Discord account at least seven days old.',
    403,
  )
  const state = revision === undefined ? { ref } : { ref, revision }
  if (action === 'code') {
    dict(body, ['number', 'confirm', 'channel'])
    check(body.channel === 'voice', 'Choose the verification call.', 409)
    check(body.confirm === true, 'Confirm one verification call to your own number.')
    const ip = network()
    check(p.allow(uid, 'request_phone'), 'Please wait before requesting another code.', 429)
    return tel.request({
      ...state,
      channel: 'voice',
      number: body.number,
      ip,
      confirm: true,
      limits,
    })
  }
  check(action === 'verify')
  dict(body, ['code'])
  check(p.allow(uid, 'check_phone'), 'Please try again later.', 429)
  return tel.verify({ ...state, code: body.code, zone: member.zone })
}

function textDelivery(p, uid, tel, body) {
  dict(body, ['paused', 'revision'])
  check(
    typeof body.paused === 'boolean' && validId(body.revision),
    'Refresh your phone settings and try again.',
  )
  if (!body.paused) {
    const member = p.member(uid)
    check(
      member.installed && member.enabled && member.zone && textAllowed(p.policy().limits),
      'Text delivery is paused. Check your delivery settings.',
      409,
    )
  }
  return tel.delivery({ ref: p.phoneRef(uid), paused: body.paused, revision: body.revision })
}

module.exports = { verification, textDelivery }
