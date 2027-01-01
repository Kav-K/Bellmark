'use strict'

// Only the server holds the FCM signing key. The Android app contains the
// ordinary client configuration and registers its own OS delivery address.
const { createPrivateKey, sign } = require('node:crypto')
const { retryAfter } = require('./retry')
const tokenURL = 'https://oauth2.googleapis.com/token'
const scope = 'https://www.googleapis.com/auth/firebase.messaging'
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
function firebase(config, key, request = fetch, clock = Date.now) {
  const { project, service } = config
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project) || !/^[a-z][a-z0-9-]{4,29}$/.test(service))
    throw Error('Invalid push identity')
  const iss = service + '@' + project + '.iam.gserviceaccount.com'
  const signer = createPrivateKey(key)
  if (signer.asymmetricKeyType !== 'rsa') throw Error('Invalid push key')
  const endpoint = 'https://fcm.googleapis.com/v1/projects/' + project + '/messages:send'
  let bearer,
    expires = 0,
    retryGrantAt = 0,
    refresh
  const post = (url, headers, body) =>
    request(url, {
      method: 'POST',
      headers,
      body,
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(6500),
    })
  async function grant() {
    const iat = Math.floor(clock() / 1000) - 5
    const input =
      encode({ alg: 'RS256', typ: 'JWT' }) +
      '.' +
      encode({ iss, scope, aud: tokenURL, iat, exp: iat + 900 })
    const assertion =
      input + '.' + sign('RSA-SHA256', Buffer.from(input), signer).toString('base64url')
    const result = await post(
      tokenURL,
      { 'content-type': 'application/x-www-form-urlencoded' },
      new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    )
    if (!result.ok) {
      retryGrantAt = retryAfter(result.headers?.get?.('retry-after'), clock(), 60000).retryAt
      await result.body?.cancel?.()
      throw Error('Push authorization failed')
    }
    const data = await result.json()
    if (
      typeof data.access_token !== 'string' ||
      !data.access_token ||
      data.token_type?.toLowerCase() !== 'bearer' ||
      !Number.isFinite(data.expires_in)
    )
      throw Error('Push authorization failed')
    expires = clock() + Math.min(3300, Math.max(data.expires_in - 90, 0)) * 1000
    bearer = data.access_token
    return bearer
  }
  function access() {
    if (bearer && expires > clock()) return bearer
    if (clock() < retryGrantAt) return null
    if (!refresh)
      refresh = grant()
        .catch(() => {
          retryGrantAt = Math.max(retryGrantAt, clock() + 60000)
          return null
        })
        .finally(() => {
          refresh = null
        })
    return refresh
  }
  return async function send({
    token,
    body,
    tag,
    seconds,
    test = false,
    valid = () => true,
    remaining = () => seconds,
  }) {
    const auth = await access()
    if (!auth) return { retryAt: retryGrantAt }
    if (!valid()) return 'off'
    const lifetime = remaining()
    if (lifetime < 1) return 'missed'
    // A validation request never has a device target. Normal sends cannot
    // accept topics, arbitrary URLs or additional fields from a client.
    const message = {
      ...(test ? { topic: 'bellmark-configuration-check' } : { token }),
      notification: { title: 'Bellmark', body },
      android: {
        priority: 'high',
        ttl: lifetime + 's',
        restricted_package_name: 'com.kaveenk.bellmark',
        notification: { tag, channel_id: 'reminders', visibility: 'PRIVATE', default_sound: true },
      },
      data: { event: tag },
    }
    try {
      const response = await post(
        endpoint,
        { authorization: 'Bearer ' + auth, 'content-type': 'application/json' },
        JSON.stringify({ validate_only: test, message }),
      )
      const result = await response.json().catch(() => null)
      if (response.ok) return typeof result?.name === 'string' ? 'sent' : 'uncertain'
      const code = result?.error?.details?.find(
        (x) => x['@type'] === 'type.googleapis.com/google.firebase.fcm.v1.FcmError',
      )?.errorCode
      if (response.status === 404 && code === 'UNREGISTERED') return 'gone'
      if (response.status === 401 && !code) {
        if (bearer === auth) expires = 0
        return 'retry'
      }
      if (response.status === 429 || response.status >= 500)
        return retryAfter(
          response.headers?.get?.('retry-after'),
          clock(),
          response.status === 429 ? 60000 : 0,
        )
      return 'failed'
    } catch {
      return 'uncertain'
    }
  }
}
module.exports = { firebase }
