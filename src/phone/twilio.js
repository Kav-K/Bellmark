'use strict'

// Carrier API boundary. Reject redirects and verify receipt identity before recording a price.

const { canText, destination, isSid, isVoice, usNotice } = require('./policy')
const { bodyFor } = require('./templates')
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
  const smsEnabled = config.smsEnabled === true
  const usSms = smsEnabled && !!service && config.usSmsApproved === true
  const endpoint = 'https://api.twilio.com/2010-04-01/Accounts/' + account + '/'
  const auth = (sid, secret) => 'Basic ' + Buffer.from(sid + ':' + secret).toString('base64')
  const smsAuth = auth(smsKey, smsSecret),
    callAuth = auth(voiceKey, voiceSecret)
  async function request(kind, sid, params, channel) {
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
    if (!r.ok)
      return {
        state: data.code === 21610 ? 'blocked' : r.status >= 500 ? 'uncertain' : 'failed',
        why: Number(data.code) || r.status,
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
      (!awaitingSender && data.from !== from) ||
      (params && data.to !== params.To) ||
      !/^outbound/.test(data.direction || '')
    )
      return { state: 'uncertain' }
    const segments = !calls ? +data.num_segments : 0
    if (segments > 1) return { state: 'uncertain', invalidPrice: true }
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
      segments: !calls && segments === 1 ? segments : null,
      price: terminal.includes(data.status) ? micros : null,
      providerStatus: String(data.status).slice(0, 20),
      why: Number(data.error_code) || null,
    }
  }
  async function submit(kind, to, code, channel = 'sms', test = false) {
    check(destination(to) === to && to !== from, 'Invalid recipient.')
    check(['sms', 'voice'].includes(channel) && (!test || kind !== 'verify'))
    const calls = isVoice(kind, channel)
    if (!calls) check(smsEnabled && canText(to, usSms), usNotice, 409)
    const fixed = bodyFor(kind, code, channel, test)
    const params = { From: from, To: to }
    if (calls)
      Object.assign(params, { Twiml: fixed, Timeout: '18', TimeLimit: '30', Record: 'false' })
    else {
      check(fixed.length <= 150 && /^[\x20-\x7E]+$/.test(fixed), 'SMS must fit one segment.')
      Object.assign(params, {
        Body: fixed,
        ValidityPeriod: kind === 'verify' ? '240' : '90',
        SmartEncoded: 'false',
      })
      if (service) params.MessagingServiceSid = service
    }
    return request(kind, null, params, channel)
  }
  return {
    submit,
    usSms,
    smsEnabled,
    query: (kind, sid, channel) => request(kind, sid, null, channel),
  }
}

module.exports = { provider }
