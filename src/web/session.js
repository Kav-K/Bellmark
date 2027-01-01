'use strict'

// Discord OAuth, PKCE, short-lived login flows and process-local sessions.

const { APP, HOUR, MIN, ORIGIN } = require('../shared/constants')
const { hash, id, same } = require('../shared/crypto')
const { check, validSnow } = require('../shared/validation')
const { redirect } = require('./http')

const COOKIE = '__Host-bellmark',
  FLOW = '__Host-bellmark_flow',
  CALLBACK = ORIGIN + '/discord/callback'
const tokenish = (s) => typeof s === 'string' && /^[\w-]{43}$/.test(s)
function cookie(req, name) {
  const pairs = (req.headers.cookie || '')
    .split(';')
    .map((x) => x.trim())
    .filter((s) => s.startsWith(name + '='))
  const value = pairs[0]?.slice(name.length + 1)
  return pairs.length === 1 && tokenish(value) ? value : ''
}
const setCookie = (name, value, lax = false, seconds = 12 * 3600) =>
  name +
  '=' +
  value +
  '; Path=/; HttpOnly; Secure; SameSite=' +
  (lax ? 'Lax' : 'Strict') +
  '; Max-Age=' +
  seconds
function authenticator({ planner: planner, fetchImpl = fetch, clock = planner.clock }) {
  const sessions = new Map(),
    flows = new Map(),
    revoked = new Map()
  let sequence = 0
  function expire() {
    let now = clock()
    for (const [key, s] of sessions)
      if (s.expire <= now || s.last < now - 2 * HOUR) sessions.delete(key)
    for (const [key, s] of flows) if (s.expire <= now) flows.delete(key)
    for (const [uid, entry] of revoked) if (entry.expire <= now) revoked.delete(uid)
  }
  function session(req) {
    const raw = cookie(req, COOKIE)
    if (!raw) return null
    const key = hash(raw),
      s = sessions.get(key)
    if (!s) return null
    if (
      s.expire <= clock() ||
      s.last < clock() - 2 * HOUR ||
      s.access !== planner.access.sessionVersion(s.uid)
    ) {
      sessions.delete(key)
      return null
    }
    s.last = clock()
    return s
  }
  function revoke(uid) {
    // Do not let an older login re-create a deleted account after an
    // asynchronous OAuth response. A fresh sign-in still works immediately.
    revoked.set(uid, { sequence: ++sequence, expire: clock() + 10 * MIN })
    for (const [key, s] of sessions) if (s.uid === uid) sessions.delete(key)
  }
  function logout(req, res) {
    sessions.delete(hash(cookie(req, COOKIE)))
    res.setHeader('Set-Cookie', setCookie(COOKIE, '', false, 0))
  }
  function start(req, res, install, companion = null) {
    expire()
    check(flows.size < 1500, 'Too many sign-ins. Please wait.', 429)
    const binding = cookie(req, FLOW) || id(32),
      state = id(32),
      verifier = id(32)
    flows.set(hash(state), {
      sequence,
      binding: hash(binding),
      verifier,
      expire: clock() + 10 * MIN,
      install,
      companion,
    })
    const params = new URLSearchParams({
      client_id: APP,
      redirect_uri: CALLBACK,
      response_type: 'code',
      scope: install ? 'identify applications.commands' : 'identify',
      state,
      code_challenge_method: 'S256',
      code_challenge: hash(verifier),
    })
    if (install) params.set('integration_type', '1')
    res.setHeader('Set-Cookie', setCookie(FLOW, binding, true, 600))
    redirect(res, 'https://discord.com/oauth2/authorize?' + params)
  }
  async function finish(req, res, url) {
    const params = url.searchParams
    const state = params.get('state'),
      binding = cookie(req, FLOW)
    const flow = tokenish(state) && flows.get(hash(state))
    if (
      !flow ||
      params.getAll('state').length !== 1 ||
      !binding ||
      !same(flow.binding, hash(binding)) ||
      flow.expire <= clock()
    )
      return redirect(res, '/app?signin=expired')
    flows.delete(hash(state))
    if (params.get('error')) return redirect(res, '/app?signin=cancelled')
    const code = params.get('code')
    if (params.getAll('code').length !== 1 || !/^[A-Za-z0-9._~-]{10,512}$/.test(code || ''))
      return redirect(res, '/app?signin=invalid')
    try {
      const opts = () => ({
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      })
      const grant = await fetchImpl('https://discord.com/api/v10/oauth2/token', {
        ...opts(),
        method: 'POST',
        body: new URLSearchParams({
          client_id: APP,
          grant_type: 'authorization_code',
          code,
          redirect_uri: CALLBACK,
          code_verifier: flow.verifier,
        }),
      })
      if (!grant.ok) {
        planner.inc('signin_grant_failed')
        return redirect(res, '/app?signin=invalid')
      }
      const creds = await grant.json(),
        scopes = String(creds.scope || '').split(' ')
      check(
        creds.token_type?.toLowerCase() === 'bearer' &&
          creds.access_token &&
          scopes.includes('identify'),
        'Discord identity was not approved.',
      )
      const out = await fetchImpl('https://discord.com/api/v10/users/@me', {
        ...opts(),
        headers: { Authorization: 'Bearer ' + creds.access_token },
      })
      check(out.ok, 'Discord account unavailable.')
      const user = await out.json()
      check(validSnow(user.id) && !user.bot, 'Personal accounts only.')
      const last = revoked.get(planner.uidFor(user.id))
      check(
        clock() < flow.expire && (!last || last.sequence <= flow.sequence),
        'Sign-in expired.',
        401,
      )
      const uid = planner.enter(
        user.id,
        flow.install && scopes.includes('applications.commands'),
        true,
      )
      // A companion returns a one-time, verifier-bound grant via a fixed
      // application scheme. Never create a parallel logged-in web session.
      if (flow.companion) {
        res.setHeader('Set-Cookie', setCookie(FLOW, '', true, 0))
        return redirect(res, flow.companion(uid))
      }
      expire()
      // Only retire the prior session from this browser. Don't evict an
      // unrelated signed-in person if the service is full.
      const previous = cookie(req, COOKIE)
      if (previous) sessions.delete(hash(previous))
      if (sessions.size >= 5000) return redirect(res, '/app?signin=busy')
      const token = id(32)
      sessions.set(hash(token), {
        uid,
        access: planner.access.sessionVersion(uid),
        name: (user.global_name || user.username || 'Your account').slice(0, 50),
        csrf: id(32),
        last: clock(),
        expire: clock() + 12 * HOUR,
      })
      res.setHeader('Set-Cookie', [setCookie(COOKIE, token), setCookie(FLOW, '', true, 0)])
      planner.inc('signin')
      // Load on our origin before using a Strict session in a cross-site redirect chain.
      redirect(res, '/app')
    } catch {
      planner.inc('signin_failed')
      redirect(res, '/app?signin=invalid')
    }
  }
  return { start, finish, session, logout, expire, revoke }
}

module.exports = { authenticator }
