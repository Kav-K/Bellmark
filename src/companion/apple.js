'use strict'

// Single-topic client certificate. Keep at most one live HTTP/2 session per
// environment. Each POST has a deadline and is never replayed after timeout.
const http2 = require('node:http2')
const { X509Certificate, createPrivateKey } = require('node:crypto')
const { retryAfter } = require('./retry')
const { MIN } = require('../shared/constants')
const topic = 'com.kaveenk.bellmark'
const origins = {
  sandbox: 'https://api.sandbox.push.apple.com',
  production: 'https://api.push.apple.com',
}

function apple(cert, key) {
  const leaf = new X509Certificate(cert)
  if (
    Date.now() < leaf.validFromDate.getTime() ||
    Date.now() >= leaf.validToDate.getTime() ||
    !leaf.subject.split('\n').includes('UID=' + topic) ||
    !leaf.checkPrivateKey(createPrivateKey(key))
  )
    throw Error('Wrong APNs identity')
  const send = transport((origin) =>
    http2.connect(origin, { cert, key, minVersion: 'TLSv1.2', rejectUnauthorized: true }),
  )
  send.expires = leaf.validToDate.getTime()
  return send
}
function transport(connect, clock = Date.now) {
  const pool = new Map()
  function channel(origin) {
    const prev = pool.get(origin)
    if (prev && !prev.closed && !prev.destroyed) return prev
    const client = connect(origin)
    const remove = () => {
      if (pool.get(origin) === client) pool.delete(origin)
    }
    client.once('close', remove)
    client.on('error', () => {
      remove()
      client.destroy()
    })
    client.once('goaway', () => {
      remove()
      client.close()
    })
    client.setTimeout(90000, () => client.close())
    pool.set(origin, client)
    return client
  }
  function send({
    token,
    environment,
    tag,
    event = tag,
    seconds,
    body,
    valid = () => true,
    remaining = () => seconds,
  }) {
    if (!Object.hasOwn(origins, environment) || !/^(?:[a-f0-9]{2}){16,128}$/.test(token))
      return 'failed'
    const data = Buffer.from(
      JSON.stringify({
        aps: { alert: { title: 'Bellmark', body }, sound: 'default', 'thread-id': 'reminders' },
        event,
      }),
    )
    if (data.length > 4096) return 'failed'
    return new Promise((resolve) => {
      let stream,
        client,
        settled = false,
        status,
        retryHeader,
        result = ''
      const finish = (state) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        client?.off('connect', deliver)
        client?.off('close', lost)
        if (stream && !stream.destroyed && !stream.closed) stream.close()
        resolve(state)
      }
      const lost = () => finish(stream ? 'uncertain' : 'unavailable')
      const timer = setTimeout(lost, 7000)
      function deliver() {
        if (settled) return
        try {
          if (!valid()) return finish('off')
          const lifetime = remaining()
          if (lifetime < 1) return finish('missed')
          stream = client.request({
            ':method': 'POST',
            ':path': '/3/device/' + token,
            'apns-topic': topic,
            'apns-push-type': 'alert',
            'apns-priority': '10',
            'apns-expiration': String(Math.floor(clock() / 1000) + lifetime),
            'apns-collapse-id': tag,
            'content-type': 'application/json',
            'content-length': String(data.length),
            [http2.sensitiveHeaders]: [':path', 'apns-collapse-id'],
          })
          stream.on('response', (h) => {
            status = h[':status']
            retryHeader = h['retry-after']
          })
          stream.on('data', (b) => {
            if (result.length < 1024) result += b.toString()
          })
          stream.on('error', lost)
          stream.once('close', lost)
          stream.once('end', () => {
            if (status === 200) return finish('sent')
            let reason
            try {
              reason = JSON.parse(result).reason
            } catch {}
            if (status === 410 && reason === 'Unregistered') return finish('gone')
            if (status === 429) return finish(retryAfter(retryHeader, clock()))
            // APNs asks providers to wait at least 15 minutes after 5xx.
            // An alert whose delivery window closes first must expire.
            if (status >= 500) return finish(retryAfter(retryHeader, clock(), 15 * MIN))
            finish(status ? 'failed' : 'uncertain')
          })
          stream.end(data)
        } catch {
          lost()
        }
      }
      try {
        client = channel(origins[environment])
        client.once('close', lost)
        if (client.connecting) client.once('connect', deliver)
        else deliver()
      } catch {
        lost()
      }
    })
  }
  send.close = () => {
    for (const c of pool.values()) c.close()
    pool.clear()
  }
  return send
}
module.exports = { apple, transport }
