'use strict'

// Limits are shared by the web and Monitor control panels. Amounts here are US cents.

const { AI_FIELDS } = require('../assistant/policy')
const { check, dict } = require('../shared/validation')

// Fresh installs have no texting allowance. Both daily limits, an approved
// sender in the broker and a verified, separate web opt-in are required.
const textAllowed = (limits) => !!(limits.phone && limits.sms && limits.allSms)
const LIMITS = {
  active: [50, 1, 250, 'Active reminders per person'],
  create: [30, 1, 100, 'New reminders per person / day'],
  change: [80, 2, 250, 'Edits and snoozes per person / day'],
  dm: [60, 1, 200, 'Reminder DMs per person / day'],
  dmburst: [8, 1, 20, 'Reminder DMs per person / 10 min'],
  repeats: [2, 0, 2, 'Follow-up DMs per reminder'],
  phone: [1, 0, 1, 'Phone delivery'],
  verify: [2, 0, 5, 'Verification calls per person or number / 24 h'],
  sms: [0, 0, 60, 'Texts including signup per person or number / day'],
  call: [1, 0, 24, 'Important and test calls per person or number / day'],
  allVerify: [8, 0, 30, 'Verification calls across the app / day'],
  allSms: [0, 0, 250, 'Texts including signup across the app / day'],
  allCall: [6, 0, 150, 'Important and test calls across the app / day'],
  dayCents: [150, 0, 2200, 'Phone budget / rolling day (US cents)'],
  capCents: [1000, 0, 2500, 'Total phone budget (US cents)'],
  ...AI_FIELDS,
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

// Rate gates with fixed windows. The account view uses the exact same
// names and denominators as the enforcement path.
const { DAY, HOUR, MIN } = require('../shared/constants')
const guards = {
  'time-burst': [15, MIN],
  testdm: [2, HOUR],
  testday: [4, DAY],
  text_signup: [4, HOUR],
  phone_test: [4, HOUR],
  request_phone: [5, HOUR],
  check_phone: [12, HOUR],
  complete: [50, MIN],
  action: [35, MIN],
}
module.exports = { textAllowed, LIMITS, defaults, validateLimits, guards }
