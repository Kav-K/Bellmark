'use strict'

const { ORIGIN } = require('../../src/shared/constants')
const { hash, id } = require('../../src/shared/crypto')
const { ownerGate } = require('../../src/web/owner')

const { test } = require('node:test')
const assert = require('node:assert/strict')
test('owner-only controls bind a fresh code to one browser, verify generation and reject stale or cross-origin writes', async () => {
  const start = 1800000000000
  let now = start,
    generation = '0'.repeat(64),
    expectChallenge,
    exchange = 0,
    revokeCount = 0,
    lossCount = 0,
    expectedRevoke,
    bad = false
  const code = id(32)
  const gate = ownerGate({
    clock: () => now,
    fetchImpl: async (url, opts) => {
      assert.equal(opts.redirect, 'error')
      assert.equal(opts.credentials, 'omit')
      if (bad) throw Error('unavailable')
      if (url.endsWith('/exchange')) {
        exchange++
        const payload = JSON.parse(opts.body)
        assert.equal(payload.client, 'remind.kaveenk.com')
        if ('revoke' in payload) {
          assert.deepEqual(payload, { client: 'remind.kaveenk.com', revoke: expectedRevoke })
          revokeCount++
          generation = 'c'.repeat(64)
          if (lossCount-- > 0) throw Error('acknowledgement lost')
          return Response.json({ generation, revoked: true })
        }
        expectedRevoke = require('node:crypto')
          .createHash('sha256')
          .update(['kaveenk/logout/v1', payload.client, code, payload.verifier].join('\n'))
          .digest('hex')
        assert.equal(payload.code, code)
        assert.equal(hash(payload.verifier), expectChallenge)
      } else assert.equal(url, 'https://kaveenk.com/api/owner-auth/generation')
      return Response.json({ generation, expiresIn: 7200 })
    },
  })
  async function visit(url, cookie = '', h = {}, method = 'GET') {
    const out = {
      statusCode: 200,
      headers: {},
      setHeader(k, v) {
        this.headers[k] = v
      },
      writeHead(n, h) {
        this.statusCode = n
        Object.assign(this.headers, h)
      },
      end(v) {
        this.value = v
      },
    }
    const req = {
      url,
      method,
      headers: { host: 'remind.kaveenk.com', cookie, ...h },
      socket: { remoteAddress: '127.0.0.1' },
    }
    await gate.middleware(req, out, () =>
      out.end(req.ownerAccess?.authenticated ? 'success' : 'fail'),
    )
    return out
  }
  const sign = async () => {
    const flow = await visit('/owner/login')
    const u = new URL(flow.headers.Location)
    assert.equal(u.origin, 'https://kaveenk.com')
    expectChallenge = u.searchParams.get('challenge')
    const cookie = flow.headers['Set-Cookie'].split(';')[0],
      cb = '/owner/callback?code=' + code + '&state=' + u.searchParams.get('state')
    assert.equal((await visit(cb)).statusCode, 400)
    const r = await visit(cb, cookie)
    assert.equal(r.statusCode, 200)
    assert.equal((await visit(cb, cookie)).statusCode, 400)
    const header = r.headers['Set-Cookie'][1]
    assert.match(header, /Secure; HttpOnly; SameSite=Strict/)
    return header.split(';')[0]
  }
  assert.equal((await visit('/admin')).statusCode, 303)
  assert.equal((await visit('/api/admin')).statusCode, 401)
  let cookie = await sign()
  assert.equal(exchange, 1)
  const admin = await visit('/api/owner/session', cookie)
  const csrf = JSON.parse(admin.value).csrf
  const headers = { origin: ORIGIN, 'x-owner-csrf': csrf }
  assert.equal((await visit('/api/admin', cookie, headers, 'POST')).value, 'success')
  assert.equal(
    (await visit('/api/admin', cookie, { ...headers, origin: 'https://example.org' }, 'POST'))
      .statusCode,
    403,
  )
  assert.equal((await visit('/api/admin', cookie, { origin: ORIGIN }, 'POST')).statusCode, 403)
  const directory = '/api/owner/users'
  assert.equal((await visit(directory, '', headers, 'POST')).statusCode, 401)
  assert.equal((await visit(directory, cookie, headers, 'POST')).value, 'success')
  for (const badHeaders of [
    { origin: ORIGIN },
    { ...headers, origin: 'https://example.org' },
    { ...headers, 'sec-fetch-site': 'cross-site' },
    { ...headers, 'x-owner-csrf': 'bad' },
  ]) {
    assert.equal((await visit(directory, cookie, badHeaders, 'POST')).statusCode, 403)
  }
  bad = true
  assert.equal((await visit('/api/admin', cookie)).statusCode, 503)
  bad = false
  generation = 'b'.repeat(64)
  assert.equal((await visit(directory, cookie, headers, 'POST')).statusCode, 401)
  assert.equal((await visit('/api/admin', cookie)).statusCode, 401)
  cookie = await sign()
  const logout = async (token, denied = false) => {
    const state = JSON.parse((await visit('/api/owner/session', token)).value)
    assert.deepEqual(Object.keys(state).sort(), ['authenticated', 'csrf'])
    return visit(
      '/api/owner/logout',
      token,
      { origin: ORIGIN, 'x-owner-csrf': denied ? 'invalid' : state.csrf },
      'POST',
    )
  }
  const sibling = await sign()
  assert.equal((await logout(sibling, true)).statusCode, 403)
  assert.equal(revokeCount, 0)
  lossCount = 1
  const result = await logout(sibling)
  assert.equal(result.statusCode, 200)
  assert.deepEqual(JSON.parse(result.value), { authenticated: false, signedOut: 'owner_browsers' })
  assert.equal(revokeCount, 2)
  assert.equal((await visit('/api/admin', cookie)).statusCode, 401)
  assert.equal((await visit('/api/admin', sibling)).statusCode, 401)
  cookie = await sign()
  lossCount = 2
  const failed = await logout(cookie)
  assert.equal(failed.statusCode, 503)
  assert.equal(revokeCount, 4)
  assert.match(JSON.parse(failed.value).error, /^Signed out of Bellmark/)
  assert.equal((await visit('/api/admin', cookie)).statusCode, 401)
  cookie = await sign()
  now += 30 * 60000
  assert.equal((await visit('/api/admin', cookie)).statusCode, 401)
})
