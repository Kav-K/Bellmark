'use strict'

// Validate phone actions after the web session and CSRF checks. Send only an opaque phone reference to the broker.

const { textAllowed } = require('../reminders/limits')
const { TEXT_CONSENT, DETAIL_CONSENT, NOTE_CONSENT } = require('../phone/policy')
const { verification, textDelivery } = require('../phone/setup')
const { Problem, check, dict, validId } = require('../shared/validation')

// The in-app browser needs the public account name and masked enrollment
// state. It never needs the agenda, delivery history, call settings or devices.
function agreementState(planner, session, contact, limits) {
  const { installed, enabled, zone } = planner.member(session.uid)
  const allowed = [
    'revision',
    'verified',
    'unavailable',
    'last',
    'smsAvailable',
    'sms',
    'smsPending',
    'smsPaused',
    'smsStopped',
    'smsZone',
    'notesAvailable',
    'notesRequested',
    'detailsAvailable',
    'detailed',
  ]
  const phone = Object.fromEntries(allowed.map((key) => [key, contact?.[key]]))
  if (!/^\d{4}$/.test(phone.last)) delete phone.last
  return {
    authenticated: true,
    name: session.name,
    csrf: session.csrf,
    preferences: { installed, enabled, zone },
    phone,
    limits: { phone: limits.phone, sms: limits.sms },
  }
}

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
  if (route === '/api/phone/delivery')
    return privateResult(await textDelivery(planner, uid, phoneClient, body))
  if (route === '/api/phone/choices') {
    dict(body, ['sms', 'calls', 'urgent', 'extendedWait', 'confirm', 'callDelay'])
    check(!body.sms, 'Use the separate text agreement.', 409)
    const { callDelay, ...choices } = body
    check(callDelay === undefined || [0, 5, 15].includes(callDelay), 'Choose when to call.')
    const result = await phoneClient.consent({ ...choices, zone: preferences.zone, ref })
    if (callDelay !== undefined && callDelay !== preferences.callDelay)
      planner.preferences(uid, { callDelay })
    return privateResult(result)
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
    dict(body, ['enabled', 'confirm', 'policy', 'details', 'revision'])
    check(
      body.revision === undefined || validId(body.revision),
      'Refresh your phone settings.',
      409,
    )
    // Keep opt-out available even when spending or new signups are paused.
    if (body.enabled === false)
      return privateResult(
        await phoneClient.texts({
          ref,
          enabled: false,
          ...(body.revision ? { revision: body.revision } : {}),
        }),
      )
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
  if (route === '/api/phone/code' || route === '/api/phone/verify') {
    const tag = () => {
      rate(req, 'phone-code', 4)
      return network(req)
    }
    return privateResult(
      await verification(planner, uid, phoneClient, route.split('/').at(-1), body, tag),
    )
  }
  throw new Problem('Unknown action.', 404)
}

module.exports = { phoneAction, agreementState }
