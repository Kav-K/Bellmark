'use strict'

// Validate phone actions after the web session and CSRF checks. Send only an opaque phone reference to the broker.

const { textAllowed } = require('../reminders/limits')
const { TEXT_CONSENT, DETAIL_CONSENT, NOTE_CONSENT } = require('../phone/policy')
const { DAY } = require('../shared/constants')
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
    dict(body, ['sms', 'calls', 'urgent', 'extendedWait', 'confirm'])
    check(!body.sms, 'Use the separate text agreement.', 409)
    return privateResult(await phoneClient.consent({ ...body, zone: preferences.zone, ref }))
  }
  if (route === '/api/phone/format') {
    dict(body, ['details', 'confirm'])
    if (body.details !== false) {
      check(
        [DETAIL_CONSENT, NOTE_CONSENT].includes(body.details) && body.confirm === true,
        'Choose a text format.',
        409,
      )
      check(
        preferences.installed && preferences.enabled && textAllowed(limits),
        'Text reminders are paused.',
        409,
      )
    }
    return privateResult(await phoneClient.format({ ...body, ref }))
  }
  if (route === '/api/phone/texts') {
    dict(body, ['enabled', 'confirm', 'policy', 'details'])
    // Keep opt-out available even when spending or new signups are paused.
    if (body.enabled === false)
      return privateResult(await phoneClient.texts({ ref, enabled: false }))
    check(
      body.enabled === true &&
        body.confirm === true &&
        body.policy === TEXT_CONSENT &&
        (body.details === undefined ||
          body.details === false ||
          [NOTE_CONSENT, DETAIL_CONSENT].includes(body.details)),
      'Select the text agreement and save it separately.',
      409,
    )
    check(
      preferences.installed && preferences.enabled && preferences.zone,
      'Install Bellmark, set your time zone and resume delivery first.',
      409,
    )
    check(textAllowed(limits), 'Text reminders are paused.', 409)
    check(planner.allow(uid, 'text_signup'), 'Please wait before signing up again.', 429)
    return privateResult(await phoneClient.texts({ ...body, ref, limits, zone: preferences.zone }))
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
    check(planner.allow(uid, 'phone_test'), 'Please wait before testing again.', 429)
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
    check(body.channel === 'voice', 'Choose the verification call.', 409)
    rate(req, 'phone-code', 4)
    check(planner.allow(uid, 'request_phone'), 'Please wait before requesting another code.', 429)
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
    check(planner.allow(uid, 'check_phone'), 'Please try again later.', 429)
    return privateResult(await phoneClient.verify({ ref, code: body.code, zone: preferences.zone }))
  }
  throw new Problem('Unknown action.', 404)
}

module.exports = { phoneAction }
