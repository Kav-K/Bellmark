'use strict'

const { check } = require('../shared/validation')
const { same } = require('../shared/crypto')

function applyDigit(planner, verified, digit) {
  return planner.tx(() => {
    const row = planner.one(
      `SELECT r.id,r.uid,r.version,r.due,r.next FROM queue q
    JOIN reminders r ON r.id=q.rid AND r.version=q.version
    WHERE q.kind='call' AND q.state IN ('working','accepted') AND q.job=? AND r.phone=1 AND r.important=1`,
      verified.job,
    )
    const now = planner.clock()
    if (
      !row ||
      !same(planner.phoneRef(row.uid), verified.ref) ||
      !planner.member(row.uid).enabled ||
      !planner.policy().limits.phone ||
      row.due > now ||
      (row.next && row.next <= now) ||
      !['1', '2'].includes(digit)
    )
      return false
    if (!planner.claim('call/' + verified.job)) return false
    const action = digit === '1' ? 'done' : 'snooze'
    planner.change(
      row.uid,
      { action, id: row.id, version: row.version, ...(action === 'snooze' && { when: '10m' }) },
      undefined,
      true,
    )
    planner.inc('keypad_' + action)
    return true
  })
}
async function keypad(req, res, ticket, planner, phone) {
  const h = req.headers,
    size = Number(h['content-length'])
  check(
    req.method === 'POST' &&
      /^application\/x-www-form-urlencoded(?:;\s*charset=utf-8)?$/i.test(h['content-type'] || '') &&
      !h['content-encoding'] &&
      !h['transfer-encoding'] &&
      Number.isInteger(size) &&
      size > 0 &&
      size <= 8192,
    'Invalid call.',
    400,
  )
  const chunks = []
  let n = 0
  for await (const b of req) {
    n += b.length
    check(n <= size)
    chunks.push(b)
  }
  check(n === size)
  const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'))
  const sid = form.get('CallSid')
  check(
    form.getAll('CallSid').length === 1 &&
      /^CA[a-fA-F0-9]{32}$/.test(sid) &&
      form.getAll('Digits').length === 1,
    'Invalid call.',
    400,
  )
  // All other posted fields, including From and To, are discarded here.
  const verified = await phone.keypad({ ticket, sid })
  check(verified?.job, 'Invalid call.', 403)
  const digit = form.get('Digits')
  let applied = false
  try {
    applied = applyDigit(planner, verified, digit)
  } catch {
    planner.inc('keypad_conflict')
  }
  const result = !applied
    ? 'Nothing changed. Check Bellmark.'
    : digit === '1'
      ? 'Marked done.'
      : 'Snoozed for ten minutes. Check your messages then.'
  res.setHeader('Content-Type', 'text/xml; charset=utf-8')
  res.end('<Response><Say language="en-US" voice="woman">' + result + '</Say><Hangup/></Response>')
}
module.exports = { keypad, applyDigit }
