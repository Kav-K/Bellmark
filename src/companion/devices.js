'use strict'

// The browser completes Discord's OAuth exchange. A second PKCE exchange
// binds its result to the app instance that started it, even if another
// installed application can intercept a custom scheme.
const { check, dict, validId } = require('../shared/validation')
const { id, hash, same, vault } = require('../shared/crypto')
const { MIN, HOUR, DAY } = require('../shared/constants')

const tokenish = (t) => typeof t === 'string' && /^[\w-]{43}$/.test(t)
const callback = 'com.kaveenk.bellmark://signin/complete'
const refresh = 'Sign in to Bellmark again.'
const current = 'Refresh your device settings and try again.'
function providerKey(platform, environment) {
  if (platform === 'android' && environment === 'android') return 'android'
  if (platform === 'ios' && ['sandbox', 'production'].includes(environment)) return 'ios'
  return null
}
function deviceAccess(p, key) {
  const v = vault(key)
  function authorize(params) {
    const app = params.get('platform'),
      state = params.get('state'),
      challenge = params.get('challenge')
    check(
      [...params.keys()].sort().join() === 'challenge,platform,state' &&
        ['ios', 'android'].includes(app) &&
        tokenish(state) &&
        tokenish(challenge),
      'Open Bellmark on your phone to sign in.',
    )
    return (uid) => {
      p.access.guard(uid)
      check(p.member(uid).installed, 'Install Bellmark in Discord first.', 403)
      check(p.hit(uid, 'device-grant', 20, 10 * MIN), 'Wait to sign in again.', 429)
      const code = id(32)
      p.run(
        'INSERT INTO device_grants VALUES(?,?,?,?,?,?)',
        hash(code),
        uid,
        p.access.sessionVersion(uid),
        app,
        challenge,
        p.clock() + 2 * MIN,
      )
      return callback + '?code=' + code + '&state=' + state
    }
  }
  const byID = (id) => p.one('SELECT * FROM devices WHERE id=?', id)
  // Step up destructive changes with a fresh, verifier-bound Discord
  // authorization for this same account. It cannot link another device.
  function confirm(device, input) {
    dict(input, ['code', 'verifier'])
    check(tokenish(input.code) && tokenish(input.verifier), 'Confirm with Discord again.')
    const digest = hash(input.code)
    const proof = p.one(
      'SELECT * FROM device_grants WHERE digest=? AND expires>?',
      digest,
      p.clock(),
    )
    check(
      proof &&
        same(proof.challenge, hash(input.verifier)) &&
        proof.uid === device.uid &&
        proof.platform === device.platform &&
        same(proof.access, device.access) &&
        same(proof.access, p.access.sessionVersion(device.uid)),
      'Use the same Discord account to confirm this change.',
      403,
    )
    p.run('DELETE FROM device_grants WHERE digest=?', digest)
  }
  function exchange(input) {
    dict(input, ['code', 'verifier'])
    check(tokenish(input.code) && tokenish(input.verifier), refresh, 401)
    return p.tx(() => {
      const digest = hash(input.code),
        grant = p.one('SELECT * FROM device_grants WHERE digest=? AND expires>?', digest, p.clock())
      check(
        grant &&
          same(grant.challenge, hash(input.verifier)) &&
          same(grant.access, p.access.sessionVersion(grant.uid)),
        refresh,
        401,
      )
      const { uid, platform, access } = grant
      p.access.guard(uid)
      const count = p.one(
        'SELECT count(*) n FROM devices WHERE uid=? AND expires>?',
        uid,
        p.clock(),
      ).n
      check(
        count < 5,
        'Five phones are linked. Disconnect one in Settings → Linked phones on the website.',
        409,
      )
      const now = p.clock(),
        token = id(32),
        device = id()
      p.run('DELETE FROM device_grants WHERE digest=?', digest)
      p.run(
        'INSERT INTO devices(id,uid,digest,platform,access,created,seen,expires) VALUES(?,?,?,?,?,?,?,?)',
        device,
        uid,
        hash(token),
        platform,
        access,
        now,
        now,
        now + 90 * DAY,
      )
      p.inc('device_link')
      return { device: byID(device), token }
    })
  }
  function session(header) {
    const token = typeof header === 'string' && /^Bearer ([\w-]{43})$/.exec(header)?.[1]
    const row =
      token && p.one('SELECT * FROM devices WHERE digest=? AND expires>?', hash(token), p.clock())
    check(row && same(row.access, p.access.sessionVersion(row.uid)), refresh, 401)
    p.access.guard(row.uid)
    check(p.member(row.uid).installed, refresh, 401)
    if (row.seen + HOUR <= p.clock()) {
      row.seen = p.clock()
      row.expires = Math.min(row.created + 365 * DAY, row.seen + 90 * DAY)
      p.run('UPDATE devices SET seen=?,expires=? WHERE id=?', row.seen, row.expires, row.id)
      p.run('UPDATE members SET seen=? WHERE uid=?', row.seen, row.uid)
    }
    return row
  }
  function devices(uid) {
    return p
      .all(
        'SELECT id,platform,created,seen,expires,revision,enabledAt FROM devices WHERE uid=? AND expires>? ORDER BY created DESC',
        uid,
        p.clock(),
      )
      .map(({ enabledAt, ...record }) => ({ ...record, enabled: enabledAt !== null }))
  }
  function revoke(uid, body) {
    p.access.guard(uid)
    dict(body, ['id', 'revision', 'confirm'])
    check(body.confirm === true && validId(body.id) && Number.isSafeInteger(body.revision))
    check(
      p.run('DELETE FROM devices WHERE uid=? AND id=? AND revision=?', uid, body.id, body.revision)
        .changes,
      current,
      409,
    )
    p.inc('device_unlink')
    return devices(uid)
  }
  function update(device, body, providers) {
    dict(body, ['revision', 'enabled', 'token', 'environment', 'previews'])
    const live = byID(device.id)
    check(
      live &&
        live.uid === device.uid &&
        live.expires > p.clock() &&
        same(live.access, p.access.sessionVersion(live.uid)),
      refresh,
      401,
    )
    check(body.revision === device.revision && live.revision === device.revision, current, 409)
    device = live
    const { enabled, previews = false, environment, token } = body
    check(typeof enabled === 'boolean' && typeof previews === 'boolean')
    if (!enabled) {
      check(!previews && token === undefined && environment === undefined)
      p.run(
        'UPDATE devices SET endpoint=NULL,address=NULL,environment=NULL,enabledAt=NULL,previews=0,revision=revision+1 WHERE id=?',
        device.id,
      )
      p.run("UPDATE push_jobs SET state='off' WHERE device=? AND state='waiting'", device.id)
      return byID(device.id)
    }
    const provider = providerKey(device.platform, environment)
    check(provider, 'Choose the correct platform.')
    check(providers[provider], 'Remote notifications are not yet available on this platform.', 503)
    check(
      typeof token === 'string' &&
        (provider === 'ios' ? /^(?:[a-f0-9]{2}){16,128}$/ : /^[A-Za-z0-9_:-]{40,2048}$/).test(
          token,
        ),
      'Register for notifications again.',
    )
    const endpoint = v.tag('device/' + environment, token)
    if (endpoint === device.endpoint && previews === !!device.previews) return device
    check(p.hit(device.uid, 'device-update', 60, HOUR), 'Wait before registering again.', 429)
    const existing = p.one('SELECT * FROM devices WHERE endpoint=? AND id<>?', endpoint, device.id)
    if (existing) {
      // Reinstallation can preserve a provider token. Do not move another
      // account's endpoint to this session, or let a stale session reclaim it.
      check(
        existing.uid === device.uid && existing.created < device.created,
        'Disconnect the previous phone in your website settings first.',
        409,
      )
      p.run('DELETE FROM devices WHERE id=?', existing.id)
    }
    p.run(
      'UPDATE devices SET endpoint=?,address=?,environment=?,enabledAt=COALESCE(enabledAt,?),previews=?,revision=revision+1 WHERE id=?',
      endpoint,
      v.seal('device/' + device.id, token),
      environment,
      p.clock(),
      +previews,
      device.id,
    )
    if (device.enabledAt !== null)
      p.run(
        "UPDATE push_jobs SET revision=revision+1 WHERE device=? AND revision=? AND state='waiting'",
        device.id,
        device.revision,
      )
    return byID(device.id)
  }
  const address = (device) => v.open('device/' + device.id, device.address)
  return {
    authorize,
    confirm,
    exchange,
    session,
    devices,
    revoke,
    byID,
    address,
    update: (...args) => p.tx(() => update(...args)),
  }
}
module.exports = { deviceAccess, providerKey }
