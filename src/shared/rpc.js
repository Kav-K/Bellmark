'use strict'

// Bounded JSON messages over the private phone and Monitor sockets.

const { Problem, check } = require('./validation')

const http = require('node:http')
const phoneSocket = '/run/bellmark-phone.sock',
  monitorSocket = '/run/bellmark-monitor.sock'
async function read(req, max = 8192) {
  check(
    /^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers['content-type'] || '') &&
      !req.headers['content-encoding'],
    'Use JSON.',
    415,
  )
  const size = Number(req.headers['content-length'])
  check(
    Number.isInteger(size) && size > 0 && size <= max && !req.headers['transfer-encoding'],
    'Invalid request size.',
    413,
  )
  const chunks = []
  let n = 0
  for await (const b of req) {
    n += b.length
    check(n <= max, 'Request is too large.', 413)
    chunks.push(b)
  }
  check(n === size)
  let data
  try {
    data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new Problem('Invalid JSON.')
  }
  check(data && typeof data === 'object' && !Array.isArray(data))
  return data
}
function json(res, status, obj) {
  if (res.writableEnded || res.destroyed) return
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'private, no-store')
  res.end(JSON.stringify(obj))
}
function rpc(handlers) {
  return http.createServer(
    { maxHeaderSize: 3072, requestTimeout: 12000, headersTimeout: 4500 },
    async (req, res) => {
      try {
        const route = req.url?.slice(1)
        check(
          req.headers.host === 'local' && req.method === 'POST' && Object.hasOwn(handlers, route),
          'Unknown request.',
          404,
        )
        const data = await read(req, route === 'manage' ? 24576 : 8192)
        const out = await handlers[route](data)
        json(res, 200, out)
      } catch (e) {
        json(res, e instanceof Problem ? e.status : 503, {
          error: e instanceof Problem ? e.message : 'Service temporarily unavailable.',
        })
      }
    },
  )
}
function ask(action, data, socketPath = phoneSocket) {
  return new Promise((resolve, reject) => {
    const body = Buffer.from(JSON.stringify(data))
    const fail = () => reject(new Problem('Phone delivery is temporarily unavailable.', 503))
    const req = http.request(
      {
        socketPath,
        path: '/' + action,
        method: 'POST',
        agent: false,
        // A status lookup must not freeze the rest of a settings screen.
        timeout: action === 'manage' ? 35500 : action === 'profile' ? 2400 : 11500,
        headers: {
          Host: 'local',
          'Content-Type': 'application/json',
          'Content-Length': body.length,
        },
      },
      (res) => {
        let size = 0
        const pieces = []
        res.on('data', (b) => {
          size += b.length
          if (size > 65000) return res.destroy()
          pieces.push(b)
        })
        res.on('error', fail)
        res.on('end', () => {
          try {
            const obj = JSON.parse(Buffer.concat(pieces))
            if (res.statusCode === 200) resolve(obj)
            else reject(new Problem(obj.error || 'Action unavailable.', res.statusCode))
          } catch {
            fail()
          }
        })
      },
    )
    req.on('error', fail)
    req.once('timeout', () => req.destroy())
    req.end(body)
  })
}
// A time is returned only for a pre-reservation pause. An ambiguous carrier
// response must never be turned into a retry.
function deliveryResult(result) {
  if (result.state === 'limit' && Number.isSafeInteger(result.retryAt))
    return { retryAt: result.retryAt }
  return typeof result.state === 'string' ? result.state : 'uncertain'
}
function phoneClient(socketPath = phoneSocket) {
  const request = (action, payload) => ask(action, payload, socketPath)
  return {
    profile: (ref) => request('profile', { ref }),
    usage: (refs) => request('usage', { refs }),
    outcomes: (jobs) => request('outcomes', { jobs }),
    request: (data) => request('request', data),
    keypad: (data) => request('keypad', data),
    sample: (data) => request('sample', data),
    verify: (data) => request('verify', data),
    consent: (data) => request('consent', data),
    texts: (data) => request('texts', data),
    format: (data) => request('format', data),
    zone: (data) => request('zone', data),
    textPermission: async (ref, at) => (await request('textPermission', { ref, at })).grant,
    delivery: (data) => request('delivery', data),
    remove: (ref, revision) => request('remove', { ref, revision }),
    measurement: () => request('measurement', {}),
    summary: () => request('summary', {}),
    async send({ ref, job, kind, at, limits, detail, grant }) {
      const message = { ref, job, kind, at, limits }
      if (kind === 'sms' && grant && detail) Object.assign(message, { grant, detail })
      const result = await request('deliver', message)
      return deliveryResult(result)
    },
  }
}

module.exports = { deliveryResult, rpc, ask, phoneClient, read, json, phoneSocket, monitorSocket }
