'use strict'

// Call reserve inside the same transaction that creates a challenge or selects a verified contact.

const {
  MAX,
  RESERVED,
  VERIFY_RETRY_MS,
  canText,
  reservation,
  usNotice,
  valid,
} = require('./policy')
const { MAX_PARTS } = require('./content')
const { validateLimits } = require('../reminders/limits')
const { DAY, HOUR, MIN } = require('../shared/constants')
const { Problem, check, validId } = require('../shared/validation')

function createBudget({ sql, clock, smsEnabled, usSms, lines }) {
  const { one, run } = sql
  function totals() {
    const row = one(
      'SELECT coalesce(sum(held),0) AS committed,coalesce(sum(price),0) AS billed,coalesce(sum(CASE WHEN price IS NULL THEN held ELSE 0 END),0) AS unpriced,coalesce(sum(CASE WHEN at>? THEN held ELSE 0 END),0) AS day, count(*) n FROM spend',
      clock() - DAY,
    )
    return { ...row, stopped: !!one('SELECT 1 FROM safe WHERE k=1') }
  }
  function reserve({
    job,
    kind,
    ref,
    ph,
    ip,
    limits,
    num,
    channel,
    test = false,
    signup = false,
    parts = 1,
  }) {
    validateLimits(limits)
    valid(ref)
    check(validId(job) && Object.hasOwn(RESERVED, kind))
    check(channel === 'voice' || channel === 'sms')
    if (channel === 'sms') check(smsEnabled && canText(num, usSms), usNotice, 409)
    check(
      Number.isInteger(parts) && parts >= 1 && parts <= (kind === 'sms' && !signup ? MAX_PARTS : 1),
    )
    const now = clock(),
      held = reservation(kind, num, channel) * parts,
      money = totals()
    check(!money.stopped && limits.phone === 1, 'Phone delivery is paused.', 503)
    check(
      money.committed + held <= Math.min(MAX, limits.capCents * 10000) &&
        money.day + held <= limits.dayCents * 10000,
      'The shared phone budget is fully reserved. Discord reminders still work.',
      429,
    )
    if (signup) check(kind === 'sms' && !test && channel === 'sms')
    const ceiling = { verify: limits.allVerify, sms: limits.allSms, call: limits.allCall }[kind]
    const usage = one(
      'SELECT count(*) n,coalesce(sum(ref=? OR ph=?),0) AS personal,coalesce(sum(ip=?),0) AS network,max(CASE WHEN ref=? OR ph=? THEN at END) AS last FROM spend WHERE kind=? AND at>?',
      ref,
      ph,
      ip,
      ref,
      ph,
      kind,
      now - DAY,
    )
    check(
      usage.n < ceiling &&
        usage.personal < limits[kind] &&
        (kind !== 'verify' || usage.network < 4),
      'Daily phone limit reached. You can still use Discord.',
      429,
    )
    // An enrollment counts toward both text ceilings. It must not suppress
    // the user's very first reminder, or let someone spam new confirmations.
    if (kind === 'sms') {
      usage.last = one(
        `SELECT max(at) last FROM spend s LEFT JOIN confirmations c USING(job)
         WHERE s.kind='sms' AND (ref=? OR ph=?) AND (c.job IS NOT NULL)=?`,
        ref,
        ph,
        +signup,
      ).last
    }
    if (usage.last != null) {
      const interval =
        kind === 'call' ? HOUR : kind === 'verify' ? VERIFY_RETRY_MS : signup ? 10 * MIN : 2 * MIN
      const remaining = interval - (now - usage.last)
      if (remaining > 0)
        throw new Problem(
          kind === 'verify'
            ? 'Try another verification call in ' + Math.ceil(remaining / 1000) + ' seconds.'
            : 'Please wait before using phone delivery again.',
          429,
        )
    }
    check(!one('SELECT 1 FROM spend WHERE job=?', job), 'Already reserved.', 409)
    check(!one('SELECT 1 FROM suppressed WHERE ph=?', ph), 'This number is opted out.', 409)
    run(
      "INSERT INTO spend(job,kind,ref,ph,ip,at,held,state,checks) VALUES (?,?,?,?,?,?,?,'reserved',0)",
      job,
      kind,
      ref,
      ph,
      ip,
      now,
      held,
    )
    run('INSERT INTO delivery_details(job,channel,sample) VALUES (?,?,?)', job, channel, +test)
    if (signup) run('INSERT INTO confirmations(job) VALUES (?)', job)
    return channel === 'voice' ? lines.claim(job) : null
  }
  return { reserve, totals }
}

module.exports = { createBudget }
