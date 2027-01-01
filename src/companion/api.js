'use strict'

// Native requests authenticate with their own revocable credential. They
// never share browser sessions, owner access, phone numbers or payment APIs.
const { check, dict, bool, validId, Problem } = require('../shared/validation')
const { read, json } = require('../shared/rpc')
const { hash, same } = require('../shared/crypto')
const { DAY, HOUR } = require('../shared/constants')
const { DT, options, repeatLabel } = require('../reminders/time')
const { stamp } = require('../reminders/interpretation')
const { deviceAccess } = require('./devices')

const methods = ['exchange', 'sync', 'preferences', 'action', 'alerts', 'test', 'signout']
const preferenceFields = ['zone', 'enabled', 'briefing', 'follow', 'callDelay', 'timeHelp', 'chat']
function preferences(p, uid) {
  const m = p.member(uid)
  return Object.fromEntries(preferenceFields.map((k) => [k, m[k]]))
}
const fingerprint = (p, uid) => hash(JSON.stringify(preferences(p, uid)))
function changeSettings(p, uid, body) {
  dict(body, ['previous', 'changes', 'chatConsent'])
  const source = preferences(p, uid)
  check(
    same(body.previous, hash(JSON.stringify(source))),
    'Settings changed. Refresh to see them.',
    409,
  )
  const changes = dict(body.changes, preferenceFields)
  check(Object.keys(changes).length > 0)
  if (changes.chat === true && !source.chat)
    check(body.chatConsent === true, 'Review the chat disclosure first.')
  if (Object.hasOwn(changes, 'zone')) check(typeof changes.zone === 'string')
  p.preferences(uid, changes)
}
function reminderAction(p, uid, body) {
  const { action } = body
  if (action === 'create') {
    dict(body, ['action', 'note', 'at', 'rule', 'persistent', 'important', 'once'])
    check(
      validId(body.once) &&
        Number.isSafeInteger(body.at) &&
        body.at >= p.clock() + 15000 &&
        body.at < p.clock() + 3660 * DAY,
      'Choose a future time within ten years.',
    )
    check(
      typeof body.rule === 'string' && Object.hasOwn(options, body.rule),
      'Choose a repeat interval.',
    )
    const zone = p.member(uid).zone
    check(zone, 'Choose your time zone in Settings.')
    p.create(
      uid,
      {
        note: body.note,
        when: stamp(DT(body.at, zone)),
        rule: body.rule,
        important: bool(body.important),
        persistent: body.persistent,
        phone: false,
      },
      null,
      { once: 'native/' + body.once },
    )
    return
  }
  dict(body, ['action', 'id', 'version', 'minutes'])
  const { id, version } = body
  check(validId(id) && Number.isSafeInteger(version) && version > 0)
  if (action === 'undo') {
    p.undo(uid, { id, version })
    return
  }
  check(['done', 'snooze', 'skip', 'cancel'].includes(action), 'Choose a reminder action.')
  const current = p.read(uid, id, version)
  if (action === 'done' || action === 'snooze')
    check(current.due <= p.clock(), 'This reminder isn’t due yet.', 409)
  if (action === 'snooze') check([10, 30, 60].includes(body.minutes))
  // Snoozing from the phone should not initiate an extra paid call/text.
  p.change(
    uid,
    { id, version, action, ...(action === 'snooze' && { when: body.minutes + 'm' }) },
    undefined,
    true,
  )
  return p.closed(uid, id, version + 1)
}
function companionApi(p, key, auth, rate) {
  const access = deviceAccess(p, key)
  const providers = () => p.mobilePush?.providers || {}
  function state(device, receipt) {
    const { uid, id, platform, revision, expires, enabledAt, previews } = device
    return {
      device: {
        id,
        platform,
        revision,
        expires,
        enabled: enabledAt !== null,
        previews: !!previews,
        available: !!providers()[platform],
      },
      now: p.clock(),
      preferences: preferences(p, uid),
      previous: fingerprint(p, uid),
      items: p.list(uid).map((m) => ({
        id: m.id,
        version: m.version,
        note: m.note,
        due: m.due,
        important: m.important,
        persistent: m.persistent || 0,
        repeat: repeatLabel(m.rule),
        recurring: m.rule !== 'once',
        next: m.next,
        zone: m.zone,
      })),
      ...(receipt && { undo: receipt }),
    }
  }
  async function handle(req, res, url) {
    if (url.pathname === '/companion/connect') {
      check(req.method === 'GET', 'Sign in using the app.', 405)
      rate(req, 'auth', 15)
      return auth.start(req, res, true, access.authorize(url.searchParams))
    }
    const action = url.pathname.split('/').at(-1)
    if (!methods.includes(action) || url.pathname !== '/companion/v1/' + action || url.search)
      throw new Problem('Not found.', 404)
    check(req.method === 'POST', 'Use the Bellmark app.', 405)
    const h = req.headers
    check(
      h['x-bellmark-app'] === '1' && !h.origin && !h.cookie && !h['sec-fetch-site'],
      'Use the Bellmark app.',
      403,
    )
    rate(req, action === 'exchange' ? 'phone-login' : 'phone-app', action === 'exchange' ? 24 : 200)
    const body = await read(req, 4096)
    if (action === 'exchange') {
      check(!h.authorization, 'Use a new sign-in.', 401)
      const { device, token } = access.exchange(body)
      return json(res, 200, { ...state(device), token })
    }
    // Distinguish a revoked session from a missing header or upstream login
    // page. Only a presented device token can trigger this sign-out signal.
    function resolveDevice() {
      try {
        return access.session(h.authorization)
      } catch (error) {
        if (
          error instanceof Problem &&
          error.status === 401 &&
          /^Bearer [\w-]{43}$/.test(h.authorization)
        ) {
          json(res, 401, { error: error.message, code: 'device_invalid' })
          return null
        }
        throw error
      }
    }
    let device = resolveDevice()
    if (!device) return
    const { uid } = device
    if (action === 'signout') {
      dict(body, [])
      access.revoke(uid, { id: device.id, revision: device.revision, confirm: true })
      return json(res, 200, { signedOut: true })
    }
    if (action !== 'sync') check(p.allow(uid, 'action'), 'Wait a moment and try again.', 429)
    let receipt
    switch (action) {
      case 'sync':
        dict(body, [])
        break
      case 'preferences':
        changeSettings(p, uid, body)
        break
      case 'action':
        receipt = reminderAction(p, uid, body)
        break
      case 'alerts':
        device = access.update(device, body, providers())
        break
      case 'test': {
        dict(body, [])
        check(
          device.enabledAt !== null && providers()[device.platform],
          'Turn notifications on first.',
          409,
        )
        check(
          p.hit(uid, 'push-test', 4, HOUR) && p.hit(uid, 'daily-push-test', 8, DAY),
          'Wait before testing again.',
          429,
        )
        const status = await p.mobilePush.sample(device)
        device = resolveDevice()
        if (!device) return
        check(status !== 'busy', 'Other phones are testing. Try again in a moment.', 429)
        check(status === 'sent', 'The notification was not confirmed. Check Settings.', 503)
        break
      }
    }
    return json(res, 200, state(device, receipt))
  }
  return { handle, list: access.devices, revoke: access.revoke }
}
module.exports = { companionApi, reminderAction }
