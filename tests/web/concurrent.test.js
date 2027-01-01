'use strict'

// Exercise the real loopback HTTP server. All Discord and phone responses
// are local fixtures and no credentials, remote URLs or user files are used.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const { randomBytes } = require('node:crypto')
const { once } = require('node:events')
const { performance } = require('node:perf_hooks')
const { planner } = require('../../src/reminders/planner')
const { site } = require('../../src/web/site')
const { hash, id } = require('../../src/shared/crypto')
const { MIN } = require('../../src/shared/constants')
const { notifications } = require('../../src/companion/push')
async function shared(t) {
  let now = Date.parse('2027-04-08T16:00:00Z'),
    count = 0,
    peak = 0
  const key = randomBytes(32),
    p = planner(':memory:', key, () => now)
  const identities = new Map(),
    requests = [],
    prompts = []
  // Force login continuations to interleave instead of returning synchronously.
  const fetchImpl = async (url, options) => {
    await new Promise((resolve) => setImmediate(resolve))
    if (url === 'https://discord.com/api/v10/oauth2/token') {
      const code = options.body.get('code')
      const entry = identities.get(code)
      assert.equal(hash(options.body.get('code_verifier')), entry.challenge)
      return {
        ok: true,
        json: async () => ({
          token_type: 'bearer',
          access_token: code,
          scope: 'identify applications.commands',
        }),
      }
    }
    assert.equal(url, 'https://discord.com/api/v10/users/@me')
    const code = options.headers.Authorization.slice(7)
    const entry = identities.get(code)
    identities.delete(code)
    if (entry.gate) await entry.gate()
    return { ok: true, json: async () => ({ id: entry.person, username: 'Fixture' }) }
  }
  const send = async (msg) => {
    prompts.push(msg)
    return 'sent'
  }
  p.mobilePush = notifications(p, key, { ios: send, android: send })
  const { server, auth } = site({
    p,
    key,
    gw: { status: () => ({ connected: false }) },
    tel: { profile: async () => ({ verified: false }) },
    owner: {
      middleware() {
        assert.fail('unexpected owner request')
      },
    },
    fetchImpl,
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const agent = new http.Agent({ keepAlive: true, maxSockets: 64, maxFreeSockets: 8 })
  t.after(async () => {
    agent.destroy()
    await new Promise((resolve) => server.close(resolve))
    p.db.close()
  })
  function client(index) {
    const person = String(210000000000000000n + BigInt(index))
    function issue(path, body, extra = {}) {
      const bytes = body && Buffer.from(JSON.stringify(body))
      const headers = {
        host: 'remind.kaveenk.com',
        'x-remind-ip': '192.0.2.' + (1 + Math.floor(index / 4)),
        ...extra,
      }
      if (bytes) {
        headers['content-type'] = 'application/json'
        headers['content-length'] = bytes.length
      }
      const start = performance.now()
      peak = Math.max(peak, ++count)
      return new Promise((resolve, reject) => {
        const req = http.request(
          {
            agent,
            host: '127.0.0.1',
            port: server.address().port,
            path,
            method: bytes ? 'POST' : 'GET',
            headers,
          },
          (res) => {
            let data = ''
            res.on('data', (c) => (data += c))
            res.on('error', reject)
            res.on('end', () => {
              count--
              requests.push(performance.now() - start)
              resolve({
                status: res.statusCode,
                headers: res.headers,
                read: () => JSON.parse(data),
              })
            })
          },
        )
        req.on('error', reject)
        req.end(bytes)
      })
    }
    const send = (action, body, token) =>
      issue('/companion/v1/' + action, body, {
        'x-bellmark-app': '1',
        ...(token ? { authorization: 'Bearer ' + token } : {}),
      })
    async function proof(platform, gate) {
      const verifier = id(32),
        state = id(32)
      const init = await issue(
        platform
          ? '/companion/connect?' +
              new URLSearchParams({ platform, state, challenge: hash(verifier) })
          : '/connect',
      )
      assert.equal(init.status, 303)
      const url = new URL(init.headers.location),
        code = id(32)
      identities.set(code, { person, gate, challenge: url.searchParams.get('code_challenge') })
      const callback = await issue(
        '/discord/callback?code=' + code + '&state=' + url.searchParams.get('state'),
        null,
        { cookie: init.headers['set-cookie'][0].split(';')[0] },
      )
      if (!platform || gate) return callback
      const target = new URL(callback.headers.location)
      assert.equal(target.protocol, 'com.kaveenk.bellmark:')
      assert.equal(target.searchParams.get('state'), state)
      return { code: target.searchParams.get('code'), verifier }
    }
    async function login(platform) {
      const challenge = await proof(platform)
      const results = await Promise.all([send('exchange', challenge), send('exchange', challenge)])
      assert.deepEqual(results.map((r) => r.status).sort(), [200, 401])
      const initial = results.find((r) => r.status === 200).read()
      assert.equal(initial.device.platform, platform)
      return { initial, post: (method, body = {}) => send(method, body, initial.token) }
    }
    return { issue, send, login, uid: p.uidFor(person), proof }
  }
  return {
    p,
    auth,
    client,
    prompts,
    pass: (dt) => (now += dt),
    stats: () => {
      requests.sort((a, b) => a - b)
      return {
        requests: requests.length,
        peak,
        p95ms: Math.ceil(requests[Math.floor(0.95 * requests.length)]),
        maxMs: Math.ceil(requests.at(-1)),
      }
    },
  }
}
test('Concurrent native and web accounts keep ownership, consent and single-use mutations separate', async (t) => {
  const { p, client, stats, prompts } = await shared(t)
  const total = Number(process.env.BELLMARK_QA_USERS || 24)
  assert.ok(Number.isSafeInteger(total) && total >= 2 && total <= 1000)
  // Bounded windows also stress the queue in the HTTP client's connection pool.
  for (let base = 0; base < total; base += 24) {
    const group = await Promise.all(
      Array.from({ length: Math.min(total - base, 24) }, async (_, k) => {
        const n = k + base,
          u = client(n)
        const [a, b, web] = await Promise.all([u.login('ios'), u.login('android'), u.proof()])
        const cookie = { cookie: web.headers['set-cookie'][0].split(';')[0] }
        assert.notEqual(a.initial.device.id, b.initial.device.id)
        const note = 'Delivery group ' + n + '.'
        const changes = await Promise.all(
          [a, b].map((device, i) =>
            device.post('preferences', {
              previous: device.initial.previous,
              changes: { zone: i ? 'America/Vancouver' : 'America/Toronto' },
            }),
          ),
        )
        assert.deepEqual(changes.map((s) => s.status).sort(), [200, 409])
        const form = {
          action: 'create',
          once: id(),
          note,
          at: p.clock() + 2 * MIN,
          rule: 'daily',
          important: false,
          persistent: 0,
        }
        const results = await Promise.all([a.post('action', form), b.post('action', form)])
        assert.deepEqual(results.map((s) => s.status).sort(), [200, 409])
        const row = results.find((s) => s.status === 200).read().items[0]
        assert.equal(row.note, note)
        const response = await u.issue('/api/me', null, cookie)
        assert.equal(response.status, 200)
        assert.match(response.headers['cache-control'], /no-store/)
        const items = response.read().items
        assert.equal(items.length, 1)
        assert.equal(items[0].id, row.id)
        const token = randomBytes(32).toString('hex')
        const registration = {
          enabled: true,
          environment: 'production',
          token,
          revision: a.initial.device.revision,
          previews: true,
        }
        const simultaneous = await Promise.all([
          a.post('alerts', registration),
          a.post('alerts', registration),
        ])
        assert.deepEqual(simultaneous.map((s) => s.status).sort(), [200, 409])
        return { u, a, b, cookie, note, token, row }
      }),
    )
    await Promise.all(
      group.map(async ({ u, a, b, cookie, row, note }, i) => {
        const foreign = group[(i + 1) % group.length]
        if (group.length > 1) {
          const other = await b.post('action', { action: 'cancel', id: foreign.row.id, version: 1 })
          assert.equal(other.status, 404)
          assert.ok(!JSON.stringify(other.read()).includes(foreign.note))
        }
        const action = { id: row.id, version: 1, action: 'skip' }
        const attempts = await Promise.all([a.post('action', action), b.post('action', action)])
        assert.deepEqual(attempts.map((x) => x.status).sort(), [200, 409])
        const snapshot = await a.post('sync')
        assert.equal(snapshot.read().items[0].version, 2)
        assert.equal(snapshot.read().items[0].note, note)
        assert.equal(snapshot.read().items[0].due, row.due + 24 * 60 * MIN)
        assert.equal((await b.post('signout')).status, 200)
        const stale = await b.post('sync')
        assert.equal(stale.status, 401)
        assert.equal(stale.read().code, 'device_invalid')
        assert.equal((await a.post('sync')).status, 200)
        assert.equal((await u.issue('/api/me', null, cookie)).read().authenticated, true)
        const { handle, version } = p.access.read(u.uid)
        p.access.moderate({ handle, version, action: 'suspend' }, 'remind')
        assert.equal((await a.post('sync')).status, 401)
        assert.deepEqual((await u.issue('/api/me', null, cookie)).read(), { authenticated: false })
      }),
    )
  }
  assert.equal(p.one('SELECT count(*) n FROM devices').n, 0)
  assert.equal(p.one('SELECT count(*) n FROM device_grants').n, 0)
  assert.equal(prompts.length, 0)
  assert.equal(p.one("SELECT count(*) n FROM queue WHERE kind in ('call','sms')").n, 0)
  assert.equal(p.one('PRAGMA integrity_check').integrity_check, 'ok')
  assert.equal(p.all('PRAGMA foreign_key_check').length, 0)
  t.diagnostic(JSON.stringify({ accounts: total, ...stats() }))
})
test('A late callback after deauthorization cannot silently sign a user back in', async (t) => {
  const { client, p, auth } = await shared(t)
  const u = client(1)
  const active = await u.login('ios')
  const reached = Promise.withResolvers(),
    complete = Promise.withResolvers()
  const late = u.proof('android', () => {
    reached.resolve()
    return complete.promise
  })
  await reached.promise
  p.purge(u.uid)
  auth.revoke(u.uid)
  p.run('DELETE FROM erase_phone WHERE uid=?', u.uid)
  complete.resolve()
  const denied = await late
  assert.equal(denied.headers.location, '/app?signin=invalid')
  assert.equal((await active.post('sync')).status, 401)
  assert.equal(p.one('SELECT count(*) n FROM members').n, 0)
  const fresh = await u.login('android')
  assert.equal((await fresh.post('sync')).status, 200)
  assert.equal((await u.send('sync', {})).read().code, undefined)
})
test('Sign-out while a test notification is in progress blocks delivery and withholds the snapshot', async (t) => {
  const { client, p } = await shared(t)
  const reached = Promise.withResolvers(),
    complete = Promise.withResolvers()
  const u = client(4),
    a = await u.login('ios')
  p.mobilePush.providers.ios = async (msg) => {
    reached.resolve()
    await complete.promise
    assert.equal(msg.valid(), false)
    return 'off'
  }
  const enabled = await a.post('alerts', {
    enabled: true,
    revision: 1,
    token: randomBytes(32).toString('hex'),
    environment: 'production',
    previews: false,
  })
  assert.equal(enabled.status, 200)
  const sending = a.post('test')
  await reached.promise
  assert.equal((await a.post('signout')).status, 200)
  complete.resolve()
  const response = await sending
  assert.equal(response.status, 401)
  assert.equal(response.read().code, 'device_invalid')
  assert.equal(response.read().items, undefined)
})
