'use strict'

const { HOUR, MIN, ORIGIN } = require('../shared/constants')
const { createHash } = require('node:crypto')
const { hash, id, same } = require('../shared/crypto')
const { json } = require('../shared/rpc')

// The password and human verification stay at the owner's identity service.
// Bellmark implements only a PKCE relying party for one registered origin.
// Every privileged request rechecks the central password generation.
const client = new URL(ORIGIN).hostname,
  issuer = 'https://kaveenk.com/api/owner-auth/'
const name = '__Host-bellmark_owner',
  binding = name + '_state'
const valid = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v)
function read(req, k) {
  const vals = (req.headers.cookie || '')
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.startsWith(k + '='))
  const value = vals[0]?.slice(k.length + 1)
  return vals.length === 1 && valid(value) ? value : null
}
const cookie = (k, v, seconds) =>
  k +
  '=' +
  v +
  '; Path=/; Max-Age=' +
  seconds +
  '; Secure; HttpOnly; SameSite=' +
  (k === binding ? 'Lax' : 'Strict')
const go = (res, target) => {
  res.writeHead(303, { Location: target })
  res.end()
}
function ownerGate({ clock = Date.now, fetchImpl = fetch } = {}) {
  const sessions = new Map(),
    flows = new Map(),
    starts = new Map()
  let lastWindow = 0,
    started = 0
  function sweep(now) {
    for (const [k, f] of flows) if (now >= f.end) flows.delete(k)
    for (const [k, s] of sessions) if (now >= s.end || now - s.last >= 30 * MIN) sessions.delete(k)
    if (now - lastWindow >= MIN) {
      lastWindow = now
      started = 0
      starts.clear()
    }
  }
  async function get(route, body) {
    const resp = await fetchImpl(issuer + route, {
      method: body ? 'POST' : 'GET',
      headers: { Accept: 'application/json', ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    })
    if (!resp.ok || !/^application\/json\b/i.test(resp.headers.get('content-type') || ''))
      throw Error()
    let n = 0
    const chunks = []
    for await (const b of resp.body) {
      n += b.length
      if (n > 16384) throw Error()
      chunks.push(b)
    }
    const obj = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (typeof obj.generation !== 'string' || !/^[a-f0-9]{64}$/.test(obj.generation)) throw Error()
    return obj
  }
  async function handle(req, res, next) {
    if (req.headers.host !== client) return json(res, 403, { error: 'Use the canonical website.' })
    const url = new URL(req.url, ORIGIN),
      route = url.pathname,
      now = clock()
    const start = req.method === 'GET'
    const fail = () =>
      json(res, 400, { error: 'Sign-in expired or invalid. Start again at /admin.' })
    sweep(now)
    if (route !== '/owner/callback' && url.search) return fail()
    if (start && route === '/owner/login') {
      const ip = hash(req.headers['x-remind-ip'] || req.socket.remoteAddress || 'local')
      const count = starts.get(ip) || 0
      if (flows.size >= 256 || started >= 40 || count >= 10)
        return json(res, 429, { error: 'Wait a minute before signing in.' })
      started++
      starts.set(ip, count + 1)
      const browser = read(req, binding) || id(32),
        state = id(32),
        verifier = id(32)
      flows.set(hash(state), { verifier, bound: hash(browser), end: now + 5 * MIN })
      res.setHeader('Set-Cookie', cookie(binding, browser, 300))
      return go(
        res,
        issuer + 'authorize?' + new URLSearchParams({ client, state, challenge: hash(verifier) }),
      )
    }
    if (start && route === '/owner/callback') {
      const q = url.searchParams,
        state = q.get('state'),
        code = q.get('code'),
        browser = read(req, binding)
      if ([...q.keys()].sort().join() !== 'code,state' || !valid(state) || !valid(code) || !browser)
        return fail()
      const flow = flows.get(hash(state))
      if (!flow || !same(flow.bound, hash(browser))) return fail()
      flows.delete(hash(state))
      res.setHeader('Set-Cookie', cookie(binding, '', 0))
      const result = await get('exchange', { client, code, verifier: flow.verifier })
      if (
        !Number.isSafeInteger(result.expiresIn) ||
        result.expiresIn < 1 ||
        result.expiresIn > 7200 ||
        result.generation !== (await get('generation')).generation ||
        clock() >= flow.end
      )
        return fail()
      const token = id(32)
      while (sessions.size >= 32) sessions.delete(sessions.keys().next().value)
      sessions.set(hash(token), {
        generation: result.generation,
        // Keep a client-bound sign-out capability on the server. The redeemed
        // code and its verifier are never stored in the session.
        revoke: createHash('sha256')
          .update(['kaveenk/logout/v1', client, code, flow.verifier].join('\n'))
          .digest('hex'),
        csrf: id(32),
        last: now,
        end: now + Math.min(2 * HOUR, result.expiresIn * 1000),
      })
      res.setHeader('Set-Cookie', [cookie(binding, '', 0), cookie(name, token, result.expiresIn)])
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      // Finish on this origin before relying on a SameSite=Strict session.
      return res.end(
        '<!doctype html><meta charset="utf-8"><title>Bellmark</title><a href="/admin">Open owner controls</a><script data-cfasync="false" src="/owner/complete.js"></script>',
      )
    }
    if (start && route === '/owner/complete.js') {
      res.setHeader('Content-Type', 'text/javascript; charset=utf-8')
      return res.end('location.replace("/admin")')
    }
    const k = hash(read(req, name) || ''),
      s = sessions.get(k)
    if (s) {
      const current = await get('generation')
      if (current.generation !== s.generation || clock() >= s.end || clock() - s.last >= 30 * MIN)
        sessions.delete(k)
      if (sessions.get(k) === s) s.last = clock()
    }
    const auth = s && sessions.get(k) === s
    if (start && route === '/api/owner/session')
      return json(res, 200, auth ? { authenticated: true, csrf: s.csrf } : { authenticated: false })
    if (!auth) {
      if ((start || req.method === 'HEAD') && route === '/admin') return go(res, '/owner/login')
      return json(res, 401, { error: 'Content editor sign-in required.' })
    }
    if (!['HEAD', 'GET'].includes(req.method)) {
      if (
        req.headers.origin !== ORIGIN ||
        (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') ||
        !same(req.headers['x-owner-csrf'], s.csrf)
      )
        return json(res, 403, { error: 'Refresh this page and try again.' })
      if (req.method === 'POST' && route === '/api/owner/logout') {
        sessions.delete(k)
        res.setHeader('Set-Cookie', cookie(name, '', 0))
        // Local sign-out is unconditional. The issuer accepts retries after
        // a lost reply and cannot use this grant to end a later session.
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const result = await get('exchange', { client, revoke: s.revoke })
            if (result.revoked !== true || result.generation === s.generation) break
            for (const [key, row] of sessions)
              if (row.generation === s.generation) sessions.delete(key)
            return json(res, 200, { authenticated: false, signedOut: 'owner_browsers' })
          } catch {
            // Retry the same grant once.
          }
        }
        return json(res, 503, {
          authenticated: false,
          error:
            'Signed out of Bellmark. Open the content editor to finish signing out everywhere.',
        })
      }
    }
    req.ownerAccess = {
      authenticated: true,
      active: () => sessions.get(k) === s && clock() < s.end && clock() - s.last < 30 * MIN,
    }
    next()
  }
  return {
    middleware: (req, res, next) =>
      handle(req, res, next).catch(() =>
        json(res, 503, { error: 'Owner sign-in unavailable. Please try again.' }),
      ),
  }
}

module.exports = { ownerGate }
