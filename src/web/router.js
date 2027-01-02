'use strict'

// Keep public routes, owner access and authenticated writes distinct. Recheck the session after asynchronous work.

const { installationEvent } = require('../discord/events')
const { ORIGIN, CALL_SPACING } = require('../shared/constants')
const { same } = require('../shared/crypto')
const { json, read } = require('../shared/rpc')
const { proof } = require('../shared/runtime')
const { Problem, check } = require('../shared/validation')
const { createAssets } = require('./assets')
const android = require('./android')
const { enabled: timeEnabled } = require('../assistant/policy')
const feeds = require('./subscription')
const { companionApi } = require('../companion/api')
const { keypad } = require('./keypad')
const { calendarAction } = require('./calendar')
const { phoneAction, agreementState } = require('./phone')
const { createThrottle } = require('./throttle')

function createRouter({ p: planner, gw: discord, tel: phoneClient, config, auth, sendTest, key }) {
  const file = createAssets()
  const download = android.installer()
  const calendarFeed = feeds.calendarService(planner)
  const { network, rate } = createThrottle(planner, key)
  const companion = companionApi(planner, key, auth, rate, {
    tel: phoneClient,
    network,
    publicPolicy,
    sendTest,
    forget,
  })
  async function forget(uid) {
    planner.purge(uid)
    auth.revoke(uid)
    try {
      await phoneClient.remove(planner.phoneRef(uid))
      planner.run('DELETE FROM erase_phone WHERE uid=?', uid)
    } catch {
      planner.inc('phone_purge_error')
    }
  }
  function state(session) {
    return {
      authenticated: true,
      name: session.name,
      csrf: session.csrf,
      preferences: planner.member(session.uid),
      items: planner.list(session.uid),
      recentCount: planner.recentCount(session.uid),
      subscription: feeds.profile(planner, session.uid),
      devices: companion.list(session.uid),
      limits: publicPolicy(),
      live: discord.status().connected,
    }
  }
  function publicPolicy() {
    const { active, create, dm, repeats, phone, verify, sms, allSms, call, allCall } =
      planner.policy().limits
    return {
      active,
      create,
      dm,
      repeats,
      phone,
      verify,
      sms: allSms ? sms : 0,
      call: allCall ? call : 0,
      callSpacingMs: CALL_SPACING,
      timeHelp: !!planner.timeClient && timeEnabled(planner.policy().limits),
    }
  }
  async function phoneProfile(session) {
    return phoneClient.profile(planner.phoneRef(session.uid)).catch(() => ({ unavailable: true }))
  }
  async function action(req, res, url) {
    const route = url.pathname,
      method = req.method
    if (route === android.route && !url.search) {
      rate(req, 'android', 12)
      return download(req, res)
    }
    if (route.startsWith('/companion/')) return companion.handle(req, res, url)
    const feed = feeds.calendarPath.exec(route)
    if (feed && !url.search) {
      rate(req, 'calendar', 180)
      return calendarFeed(req, res, feed[1])
    }
    const tone = /^\/twilio\/keypad\/([A-Za-z0-9_-]{43})$/.exec(route)
    if (tone && !url.search) {
      rate(req, 'keypad', 90)
      return keypad(req, res, tone[1], planner, phoneClient)
    }
    if (route === '/discord/events') {
      rate(req, 'discord-events', 100)
      return installationEvent(req, res, planner, auth, discord.eventKey?.())
    }
    if (route === '/build.json') {
      check(method === 'GET' || method === 'HEAD', 'Use GET.', 405)
      const challenge = url.searchParams.get('challenge')
      check(
        !url.search ||
          ([...url.searchParams.keys()].join() === 'challenge' && /^[0-9a-f]{32}$/.test(challenge)),
        'Invalid challenge.',
      )
      rate(req, 'release', 40)
      const current = planner.measure?.()
      const [peer, timing] = await Promise.all([
        phoneClient.measurement?.().catch(() => null),
        planner.timeClient?.measurement?.().catch(() => null),
      ])
      const result = proof(current, peer, timing, discord.status().connected, challenge)
      return json(res, result.checked ? 200 : 503, result)
    }
    if (route === '/connect' || route === '/signin') {
      check(method === 'GET' && !url.search)
      rate(req, 'auth', 15)
      return auth.start(req, res, route === '/connect')
    }
    if (route === '/discord/callback') {
      check(method === 'GET')
      rate(req, 'return', 25)
      return auth.finish(req, res, url)
    }
    if (!route.startsWith('/api/')) {
      if (['GET', 'HEAD'].includes(method)) return file(req, res, route)
      throw new Problem('Not found.', 404)
    }
    check(!url.search, 'Unexpected request.', 400)
    function verifyOwner() {
      check(
        req.ownerAccess?.authenticated === true && req.ownerAccess.active?.() === true,
        'Sign in with the content editor.',
        401,
      )
    }
    if (route === '/api/owner/users' || route === '/api/owner/deliveries') {
      verifyOwner()
      check(method === 'POST', 'Use the owner controls.', 405)
      rate(req, 'owner-users', 60)
      const payload = await read(req, 1024)
      verifyOwner()
      if (route === '/api/owner/deliveries')
        return json(res, 200, planner.delivery.history(payload))
      const result = await config.users(payload, 'remind')
      verifyOwner()
      return json(res, 200, result)
    }
    if (route === '/api/admin') {
      verifyOwner()
      check(method === 'GET' || method === 'POST', 'Method not supported.', 405)
      let result
      if (method === 'POST') {
        const body = await read(req)
        verifyOwner()
        result = await config.edit(body, 'remind')
      } else {
        result = await config.readState()
      }
      verifyOwner()
      return json(res, 200, result)
    }
    const session = auth.session(req)
    // Do not return private data from an in-flight request after a different
    // session (or Discord itself) has revoked access while awaiting I/O.
    function privateResult(value) {
      check(session && auth.session(req) === session, 'Sign in again.', 401)
      return json(res, 200, value)
    }
    if ((route === '/api/me' || route === '/api/phone/agreement') && method === 'GET') {
      if (!session) return json(res, 200, { authenticated: false })
      if (planner.access.read(session.uid)?.suspended)
        return privateResult({ authenticated: true, suspended: true, csrf: session.csrf })
      const phone = await phoneProfile(session)
      check(auth.session(req) === session, 'Sign in again.', 401)
      if (planner.access.read(session.uid)?.suspended)
        return privateResult({ authenticated: true, suspended: true, csrf: session.csrf })
      if (route === '/api/phone/agreement')
        return privateResult(agreementState(planner, session, phone, publicPolicy()))
      return json(res, 200, { ...state(session), phone })
    }
    check(session, 'Sign in with Discord.', 401)
    check(method === 'POST', 'Method not supported.', 405)
    check(
      req.headers.origin === ORIGIN &&
        (!req.headers['sec-fetch-site'] || req.headers['sec-fetch-site'] === 'same-origin') &&
        same(session.csrf, req.headers['x-bellmark-csrf']),
      'Refresh the page and try again.',
      403,
    )
    rate(req, 'write', 100)
    const body = await read(req),
      uid = session.uid
    check(auth.session(req) === session, 'Sign in again.', 401)
    if (route === '/api/logout') {
      auth.logout(req, res)
      return json(res, 200, { authenticated: false })
    }
    if (route === '/api/delete') {
      check(body.confirm === true)
      await forget(uid)
      auth.logout(req, res)
      return json(res, 200, { authenticated: false })
    }
    if (route !== '/api/phone/remove') planner.access.guard(uid)
    if (route === '/api/device/revoke')
      return privateResult({ devices: companion.revoke(uid, body) })
    if (route === '/api/subscription') return privateResult(feeds.configure(planner, uid, body))
    if (route === '/api/test') {
      check(
        planner.member(uid).installed,
        'Add Bellmark to your account and use /setup first.',
        409,
      )
      check(
        planner.allow(uid, 'testdm') && planner.allow(uid, 'testday'),
        'You’ve already tested DMs recently.',
        429,
      )
      const sent = await sendTest(uid)
      return privateResult(typeof sent === 'string' ? { result: sent } : sent)
    }
    if (route.startsWith('/api/phone/')) {
      return phoneAction({
        req,
        r: route,
        body,
        uid,
        p: planner,
        tel: phoneClient,
        rate,
        network,
        privateResult,
      })
    }
    return calendarAction({ p: planner, r: route, req, uid, body, res, rate, privateResult })
  }
  return action
}

module.exports = { createRouter }
