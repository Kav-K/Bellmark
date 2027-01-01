'use strict'

// A call gets a one-use capability distinct from every account credential.
// The public handler never receives a broker key, phone lookup or reminder.
// Before accepting a digit, independently ask Twilio about the actual live
// outbound call. The public form alone is never proof of an active call.
const { same } = require('../shared/crypto')
const { isSid } = require('./policy')
const { ORIGIN } = require('../shared/constants')

const proof = (v, job) => v.tag('keypad-v1', job)
function voiceMenu(ticket) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(ticket)) throw Error('Invalid keypad ticket')
  return (
    '<Response><Gather input="dtmf" numDigits="1" timeout="6" method="POST" action="' +
    ORIGIN +
    '/twilio/keypad/' +
    ticket +
    '">' +
    '<Say language="en-US" voice="woman">Bellmark. Your important reminder is due. Press one to mark it done, or two to snooze for ten minutes.</Say></Gather>' +
    '<Say language="en-US" voice="woman">No change. Manage calls in Bellmark. Goodbye.</Say><Hangup/></Response>'
  )
}
function keypadBroker({ sql, v, carrier, clock }) {
  const eligible = () =>
    sql.all(
      `SELECT s.job,s.sid,v.slot,s.ref FROM spend s
   JOIN delivery_details d ON s.job=d.job JOIN voice_routes v ON v.job=s.job
   JOIN people p ON p.ref=s.ref AND p.ph=s.ph
   WHERE s.kind='call' AND s.state='accepted' AND s.at>? AND v.busy_until>?
   AND p.calls=1 AND p.until>? AND p.updated<=s.at AND d.sample=0 AND s.sid IS NOT NULL`,
      clock() - 90000,
      clock(),
      clock(),
    )
  return async function verify({ ticket, sid }) {
    if (!isSid('call', sid) || typeof ticket !== 'string' || ticket.length !== 43) return {}
    const entry = eligible().find((e) => same(ticket, proof(v, e.job)))
    if (!entry || !same(sid, v.open('provider/' + entry.job, entry.sid))) return {}
    const live = await carrier.query('call', sid, 'voice', entry.slot)
    if (
      live.sid !== sid ||
      live.providerStatus !== 'in-progress' ||
      live.state !== 'accepted' ||
      !eligible().some((e) => e.job === entry.job)
    )
      return {}
    return { job: entry.job, ref: entry.ref }
  }
}
module.exports = { proof, voiceMenu, keypadBroker }
