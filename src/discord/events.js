'use strict'

const { APP } = require('../shared/constants')
const { check, validSnow } = require('../shared/validation')

const { createPublicKey, verify } = require('node:crypto')

// Discord's APPLICATION_DEAUTHORIZED subscription is separate from Gateway
// commands. We subscribe only to revocations, never to user message events.
function publicKey(hex) {
  check(
    typeof hex === 'string' && /^[a-fA-F0-9]{64}$/.test(hex),
    'Missing event verification key.',
    503,
  )
  return createPublicKey({
    type: 'spki',
    format: 'der',
    key: Buffer.from('302a300506032b6570032100' + hex, 'hex'),
  })
}
async function revocation(req, res, planner, auth, key) {
  check(req.method === 'POST' && req.url === '/discord/events', 'Unknown event.', 404)
  check(key, 'Event verification is starting.', 503)
  const stamp = req.headers['x-signature-timestamp'],
    sig = req.headers['x-signature-ed25519']
  const rejected = 'Invalid event signature.'
  check(
    typeof sig === 'string' &&
      /^[a-fA-F0-9]{128}$/.test(sig) &&
      typeof stamp === 'string' &&
      /^\d{10}$/.test(stamp) &&
      Math.abs(planner.clock() - Number(stamp) * 1000) <= 300000,
    rejected,
    401,
  )
  check(
    /^application\/json(?:\s*;.*)?$/i.test(req.headers['content-type'] || '') &&
      !req.headers['content-encoding'],
    'Expected JSON.',
    415,
  )
  let total = 0
  const chunks = []
  for await (const chunk of req) {
    total += chunk.length
    check(total <= 12288, 'Event too large.', 413)
    chunks.push(chunk)
  }
  const bytes = Buffer.concat(chunks)
  check(
    verify(null, Buffer.concat([Buffer.from(stamp), bytes]), key, Buffer.from(sig, 'hex')),
    rejected,
    401,
  )
  let event
  try {
    event = JSON.parse(bytes)
  } catch {
    check(false, 'Invalid event.')
  }
  check(event?.application_id === APP && event.version === 1, 'Unexpected application.', 403)
  if (event.type !== 0) {
    check(
      event.type === 1 && event.event?.type === 'APPLICATION_DEAUTHORIZED',
      'Unsupported event.',
    )
    const raw = event.event.timestamp,
      who = event.event.data?.user?.id
    check(
      typeof raw === 'string' &&
        /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)?$/.test(raw) &&
        validSnow(who),
      'Invalid revocation.',
    )
    const at = Date.parse(/(?:Z|[+-]\d\d:\d\d)$/.test(raw) ? raw : raw + 'Z')
    check(Number.isFinite(at) && at <= planner.clock() + 300000, 'Invalid event time.')
    const uid = planner.uidFor(who)
    // Acknowledge retries without repeating their effects. A delayed event
    // must never erase a newer installation of the same Discord account.
    if (planner.revokeGrant(uid, at)) auth.revoke(uid)
  }
  res.statusCode = 204
  res.end()
}

module.exports = { publicKey, revocation }
