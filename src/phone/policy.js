'use strict'

// All costs in this module use millionths of a US dollar. Reserve the worst expected rate before each attempt.

const { check } = require('../shared/validation')

const phoneNumber = require('libphonenumber-js/max')
const MAX = 25_000_000,
  CONSENT = '2026-12-30.d'
const TEXT_CONSENT = 'bellmark-sms-v1'
const NOTE_CONSENT = 'bellmark-notes-v1'
const DETAIL_CONSENT = 'bellmark-details-v1'
const VERIFY_RETRY_MS = 15_000
const RESERVED = Object.freeze({ verify: 60000, sms: 50000, call: 60000 })
const validRef = (r) => typeof r === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(r)
const isVoice = (kind, channel) => kind === 'call' || (kind === 'verify' && channel === 'voice')
const isSid = (kind, sid, channel) =>
  typeof sid === 'string' &&
  (isVoice(kind, channel) ? /^CA[0-9a-f]{32}$/i : /^SM[0-9a-f]{32}$/i).test(sid)
function destination(raw) {
  check(
    typeof raw === 'string' && raw.length <= 24 && /^\+?[\d\s().-]+$/.test(raw),
    'Enter your own US or Canadian number.',
  )
  const parsed = phoneNumber(raw, 'CA')
  check(
    ['US', 'CA'].includes(parsed?.country) &&
      parsed.isValid() &&
      ['MOBILE', 'FIXED_LINE_OR_MOBILE'].includes(parsed.getType()) &&
      /^\+1[2-9]\d{2}[2-9]\d{6}$/.test(parsed.number) &&
      !/^\+1(?:600|622|900|976|500|800|833|844|855|866|877|888)/.test(parsed.number) &&
      !/^\+1\d{3}(?:[2-9]11|976|900)/.test(parsed.number),
    'Enter a standard US or Canadian phone number. Premium, service, toll-free and other +1 destinations are unsupported.',
  )
  return parsed.number
}
function canText(num, usApproved) {
  return phoneNumber(num).country === 'CA' || usApproved === true
}
const usNotice = 'Texting is paused. Verification and important reminders are available by call.'
function reservation(kind, num, via) {
  if (isVoice(kind, via)) {
    // Alaska and northern Canada have higher rates. One call is capped at 30s.
    if (num.startsWith('+1867')) return 300000
    if (num.startsWith('+1907')) return 150000
  }
  return RESERVED[kind]
}
function valid(ref) {
  check(validRef(ref), 'Invalid phone profile.')
}

module.exports = {
  MAX,
  CONSENT,
  TEXT_CONSENT,
  DETAIL_CONSENT,
  NOTE_CONSENT,
  VERIFY_RETRY_MS,
  RESERVED,
  validRef,
  isVoice,
  isSid,
  destination,
  canText,
  usNotice,
  reservation,
  valid,
}
