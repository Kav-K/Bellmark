'use strict'

// Only Problem messages may be presented to callers. Other errors stay private.

class Problem extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}
function check(ok, msg = 'Please check your entry.', status = 400) {
  if (!ok) throw new Problem(msg, status)
}
function text(s, max = 240, optional = false) {
  check(
    typeof s === 'string' &&
      s.length <= max &&
      !/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(s),
    'Use plain text of up to ' + max + ' characters.',
  )
  s = s.trim().replace(/\s+/g, ' ')
  check(optional || s, 'Please enter a reminder.')
  return s
}
function dict(obj, keys) {
  check(
    obj &&
      typeof obj === 'object' &&
      Object.getPrototypeOf(obj) === Object.prototype &&
      Object.keys(obj).every((k) => keys.includes(k)),
    'Invalid fields.',
  )
  return obj
}
function bool(flag, def = false) {
  check(flag === undefined || typeof flag === 'boolean', 'Choose on or off.')
  return flag ?? def
}
const validSnow = (s) => typeof s === 'string' && /^[1-9]\d{14,19}$/.test(s)
const validId = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{22}$/.test(s)
function notice(e) {
  return e instanceof Problem
    ? e.message
    : 'Something interrupted that action. Check /reminders before trying again.'
}

module.exports = { Problem, check, text, dict, bool, validSnow, validId, notice }
