'use strict'

// Limits are shared by the web and Monitor control panels. Amounts here are US cents.

const { check, dict } = require('../shared/validation')

// The public build cannot be switched into SMS mode by a request or
// dashboard edit. Activation requires an approved campaign and a new release.
const SMS_ENABLED = false
const LIMITS = {
  active: [50, 1, 250, 'Active reminders per person'],
  create: [30, 1, 100, 'New reminders per person / day'],
  change: [80, 2, 250, 'Edits and snoozes per person / day'],
  dm: [60, 1, 200, 'Reminder DMs per person / day'],
  dmburst: [8, 1, 20, 'Reminder DMs per person / 10 min'],
  repeats: [2, 0, 2, 'Follow-up DMs per reminder'],
  phone: [1, 0, 1, 'Phone delivery'],
  verify: [2, 0, 3, 'Verification calls per person or number / day'],
  sms: SMS_ENABLED
    ? [3, 0, 10, 'Reminder texts per person or number / day']
    : [0, 0, 0, 'SMS paused · per person'],
  call: [1, 0, 3, 'Important and test calls per person or number / day'],
  allVerify: [8, 0, 30, 'Verification calls across the app / day'],
  allSms: SMS_ENABLED
    ? [25, 0, 80, 'Reminder texts across the app / day']
    : [0, 0, 0, 'SMS paused · all users'],
  allCall: [6, 0, 25, 'Important and test calls across the app / day'],
  dayCents: [150, 0, 1000, 'Phone budget / rolling day (US cents)'],
  capCents: [1000, 0, 1000, 'Total phone budget (US cents)'],
}
const defaults = Object.fromEntries(Object.entries(LIMITS).map(([k, v]) => [k, v[0]]))
function validateLimits(limits) {
  dict(limits, Object.keys(LIMITS))
  for (const [k, [, lo, hi, label]] of Object.entries(LIMITS)) {
    const v = limits[k]
    check(
      Number.isSafeInteger(v) && v >= lo && v <= hi,
      label + ' must be between ' + lo + ' and ' + hi + '.',
    )
  }
  return limits
}

module.exports = { SMS_ENABLED, LIMITS, defaults, validateLimits }
