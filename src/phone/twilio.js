'use strict'

// Carrier API boundary. Reject redirects and verify receipt identity before recording a price.

const { canText, destination, isSid, isVoice, usNotice } = require('./policy')
const { voiceMenu } = require('./keypad')
const { bodyFor } = require('./templates')
const { detailedText, smsParts, MAX_PARTS, plainNote } = require('./content')
const { check } = require('../shared/validation')

function provider(config, fetchImpl = fetch) {
  const { account, from, smsKey, smsSecret, voiceKey, voiceSecret, service } = config
  check(
    /^AC[\da-f]{32}$/i.test(account) &&
      /^\+1\d{10}$/.test(from) &&
      [smsKey, voiceKey].every((s) => /^SK[\da-f]{32}$/i.test(s)) &&
      [smsSecret, voiceSecret].every((s) => s?.length >= 16) &&
      (!service || /^MG[\da-f]{32}$/i.test(service)),
    'Carrier unavailable.',
    503,
  )
  // SMS always supplies the registered From *and* MessagingServiceSid.
  // Only voice may choose the second sender, and only by an internal index.
  const voices = config.voiceNumbers === undefined ? [from] : config.voiceNumbers
  check(
    Array.isArray(voices) &&
      voices.length >= 1 &&
      voices.length <= 2 &&
      voices[0] === from &&
      new Set(voices).size === voices.length &&
      voices.every((n) => typeof n === 'string' && /^\+1[2-9]\d{9}$/.test(n)),
    'Invalid caller pool.',
    503,
  )
  const senders = [...voices]
  const smsEnabled = config.smsEnabled === true && !!service
  const usSms = smsEnabled && !!service && config.usSmsApproved === true
  // A generic-alert registration does not authorize URLs or personal notes.
  const detailsEnabled = smsEnabled && config.smsDetailsApproved === true
  const notesEnabled = detailsEnabled || (smsEnabled && config.smsNotesApproved === true)
  const endpoint = 'https://api.twilio.com/2010-04-01/Accounts/' + account + '/'
  const auth = (sid, secret) => 'Basic ' + Buffer.from(sid + ':' + secret).toString('base64')
  const smsAuth = auth(smsKey, smsSecret),
    callAuth = auth(voiceKey, voiceSecret)
  async function request(kind, sid, params, channel, slot = 0, expectedParts = 1) {
    const calls = isVoice(kind, channel)
    if (sid) check(isSid(kind, sid, channel))
    const url = endpoint + (calls ? 'Calls' : 'Messages') + (sid ? '/' + sid : '') + '.json'
    const r = await fetchImpl(url, {
      method: params ? 'POST' : 'GET',
      redirect: 'error',
      cache: 'no-store',
      headers: { Authorization: calls ? callAuth : smsAuth, Accept: 'application/json' },
      body: params && new URLSearchParams(params),
      signal: AbortSignal.timeout(9000),
    })
    const data = await r.json()
    if (!r.ok) {
      // Explicit pre-creation refusals only. An ambiguous response or an
      // issued SID can never authorize another attempt.
      if (
        calls &&
        params &&
        kind === 'call' &&
        !data.sid &&
        (r.status === 429 || (r.status >= 400 && r.status < 500 && Number(data.code) === 10004))
      ) {
        return { state: 'capacity', why: Number(data.code) || r.status }
      }
      return {
        state: data.code === 21610 ? 'blocked' : r.status >= 500 ? 'uncertain' : 'failed',
        why: Number(data.code) || r.status,
      }
    }
    const awaitingSender =
      !calls &&
      !data.from &&
      service &&
      data.messaging_service_sid === service &&
      ['accepted', 'queued'].includes(data.status)
    if (
      data.account_sid !== account ||
      !isSid(kind, data.sid, channel) ||
      (sid && sid !== data.sid) ||
      (calls
        ? data.from !== senders[slot]
        : data.messaging_service_sid !== service || (!awaitingSender && data.from !== from)) ||
      (params && data.to !== params.To) ||
      !/^outbound/.test(data.direction || '')
    )
      return { state: 'uncertain' }
    const segments = !calls && data.num_segments != null ? +data.num_segments : 0
    const excessParts =
      !calls &&
      (!Number.isInteger(segments) ||
        segments < 0 ||
        segments > expectedParts ||
        segments > MAX_PARTS)
    let micros = null
    if (data.price_unit === 'USD' && /^-?\d+(\.\d{1,8})?$/.test(String(data.price))) {
      micros = Math.round(Math.abs(Number(data.price)) * 1000000)
      if (!Number.isSafeInteger(micros)) return { state: 'uncertain', invalidPrice: true }
    }
    const terminal = calls
      ? ['completed', 'busy', 'failed', 'no-answer', 'canceled']
      : ['delivered', 'undelivered', 'failed', 'canceled', 'sent']
    const stopped = Number(data.error_code) === 21610
    const state = stopped
      ? 'blocked'
      : ['failed', 'undelivered', 'busy', 'no-answer', 'canceled'].includes(data.status)
        ? 'failed'
        : terminal.includes(data.status)
          ? 'sent'
          : 'accepted'
    return {
      sid: data.sid,
      state,
      segments: !calls && segments > 0 && Number.isSafeInteger(segments) ? segments : null,
      ...(excessParts && { invalidPrice: true }),
      price: terminal.includes(data.status) ? micros : null,
      providerStatus: String(data.status).slice(0, 20),
      why: Number(data.error_code) || null,
    }
  }
  async function submit(
    kind,
    to,
    code,
    channel = kind === 'sms' ? 'sms' : 'voice',
    test = false,
    slot = 0,
    signup = false,
    content = null,
    ticket,
  ) {
    check(destination(to) === to && !senders.includes(to), 'Invalid recipient.')
    check(
      kind === 'sms' ? channel === 'sms' : ['call', 'verify'].includes(kind) && channel === 'voice',
      'Verification is by call only.',
      409,
    )
    check(!test || kind === 'call')
    check(!signup || kind === 'sms')
    const calls = isVoice(kind, channel)
    if (calls) check(Number.isInteger(slot) && slot >= 0 && slot < senders.length)
    if (!calls) check(smsEnabled && canText(to, usSms), usNotice, 409)
    check(
      !content ||
        ((detailsEnabled || (notesEnabled && plainNote(content.detail))) &&
          kind === 'sms' &&
          !signup &&
          !test),
    )
    const fixed =
      ticket && kind === 'call' && !test
        ? voiceMenu(ticket)
        : content
          ? detailedText(content.detail, content.at)
          : bodyFor(kind, code, channel, test, signup)
    const parts = calls ? 1 : smsParts(fixed)
    const params = { From: calls ? senders[slot] : from, To: to }
    if (calls)
      Object.assign(params, { Twiml: fixed, Timeout: '18', TimeLimit: '30', Record: 'false' })
    else {
      check(parts <= (content ? MAX_PARTS : 1), 'SMS too long.')
      if (content) params.ContentRetention = 'discard'
      Object.assign(params, {
        Body: fixed,
        ValidityPeriod: '90',
        SmartEncoded: 'false',
      })
      params.MessagingServiceSid = service
    }
    return request(kind, null, params, channel, slot, parts)
  }
  return {
    submit,
    voiceCount: senders.length,
    usSms,
    smsEnabled,
    detailsEnabled,
    notesEnabled,
    query: (kind, sid, channel, slot, parts) => request(kind, sid, null, channel, slot, parts),
  }
}

module.exports = { provider }
