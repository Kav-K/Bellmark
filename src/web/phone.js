'use strict'

// Validate phone actions after the web session and CSRF checks. Send only an opaque phone reference to the broker.

const { SMS_ENABLED } = require('../reminders/limits')
const { DAY, HOUR } = require('../shared/constants')
const { Problem, check, dict } = require('../shared/validation')

async function phoneAction({
  req,
  r: route,
  body,
  uid,
  p: planner,
  tel: phoneClient,
  rate,
  network,
  privateResult,
}) {
  rate(req, 'phone', 15)
  const ref = planner.phoneRef(uid),
    preferences = planner.member(uid),
    limits = planner.policy().limits
  if (route === '/api/phone/remove') return privateResult(await phoneClient.remove(ref))
  if (route === '/api/phone/choices') {
    dict(body, ['sms', 'calls', 'urgent', 'confirm'])
    check(SMS_ENABLED || !body.sms, 'Text messages are paused.', 409)
    return privateResult(await phoneClient.consent({ ...body, zone: preferences.zone, ref }))
  }
  check(
    preferences.installed && preferences.zone,
    'Install Bellmark and save your time zone before phone setup.',
  )
  check(limits.phone, 'Phone delivery is currently paused.', 503)
  if (route === '/api/phone/sample') {
    dict(body, ['confirm'])
    check(body.confirm === true, 'Confirm one test call.')
    check(
      preferences.enabled && limits.call,
      'Calling is paused. Check the delivery settings.',
      409,
    )
    check(planner.hit(uid, 'phone_test', 4, HOUR), 'Please wait before testing again.', 429)
    return privateResult(await phoneClient.sample({ kind: 'call', ref, limits, confirm: true }))
  }
  check(limits.verify, 'Phone setup is currently paused.', 503)
  const created = Number(BigInt(planner.who(uid)) >> 22n) + 1420070400000
  check(
    planner.clock() - created > 7 * DAY,
    'To protect phone delivery, use a Discord account at least seven days old.',
    403,
  )
  if (route === '/api/phone/code') {
    dict(body, ['number', 'confirm', 'channel'])
    check(
      body.channel === 'voice' || (SMS_ENABLED && body.channel === 'sms'),
      'Choose the verification call.',
      409,
    )
    rate(req, 'phone-code', 4)
    check(
      planner.hit(uid, 'request_phone', 5, HOUR),
      'Please wait before requesting another code.',
      429,
    )
    const result = await phoneClient.request({
      ref,
      channel: body.channel,
      number: body.number,
      ip: network(req),
      confirm: body.confirm,
      limits,
    })
    return privateResult(result)
  }
  if (route === '/api/phone/verify') {
    dict(body, ['code'])
    check(planner.hit(uid, 'check_phone', 12, HOUR), 'Please try again later.', 429)
    return privateResult(await phoneClient.verify({ ref, code: body.code, zone: preferences.zone }))
  }
  throw new Problem('Unknown action.', 404)
}

module.exports = { phoneAction }
