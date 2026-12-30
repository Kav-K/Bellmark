'use strict'

const { test } = require('node:test')
const a = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { directory } = require('../../src/web/directory')
const { phoneStore } = require('../../src/phone/store')
const { admin } = require('../../src/web/admin')
const { messenger } = require('../../src/discord/messages')
const { clockRig } = require('../support/time')
const { DAY, HOUR, MIN } = require('../../src/shared/constants')
const { interact } = require('../../src/discord/interactions')
const read = { action: 'list', filter: 'all', page: 1 }
const source = '111111111111111111'
const account = (p, uid, action = 'suspend') => {
  const { handle, version } = p.access.read(uid)
  return { handle, version, action }
}

test('only an explicit owner listing resolves names and counts, never notes or references', async (t) => {
  const { p, uid, advance } = clockRig(t)
  const second = p.enter(source, false)
  p.create(uid, { when: 'in 1h', note: 'Private sample' })
  p.hit(uid, 'dm', 60)
  p.hit(uid, 'time-suggest', 5)
  p.hit(uid, 'time-burst', 5)
  advance(11 * MIN)
  p.hit(uid, 'dm', 60)
  let requested = 0
  const gw = {
    status: () => ({ connected: true }),
    lookup: async (key) => {
      requested++
      return {
        username: key === uid ? 'ribbon' : 'paper',
        display: 'Pic\u202Ecolo',
        email: 'omit',
        avatar: 'omit',
      }
    },
  }
  p.timeClient.summary = async () => null
  const tel = {
    summary: async () => null,
    usage: async (refs) =>
      refs.map((ref) => ({
        verify: 1,
        call: ref === p.phoneRef(uid) ? 2 : 0,
        sms: 10,
        num: 'omit',
      })),
  }
  const api = admin(p, gw, tel)
  const summary = await api.readState()
  a.equal(requested, 0)
  a.doesNotMatch(JSON.stringify(summary), /ribbon|Piccolo|username|accounts|Private sample/i)
  const [page, dup] = await Promise.all([api.users(read, 'remind'), api.users(read, 'monitor')])
  a.deepEqual(page, dup)
  a.equal(requested, 2)
  a.equal(page.total, 2)
  const row = page.accounts.find((x) => x.username === 'ribbon')
  a.equal(row.display, 'Piccolo')
  a.notEqual(row.handle, p.access.read(second).handle)
  a.equal(row.usage.active, 1)
  a.equal(row.usage.dm, 2)
  a.equal(row.usage.dmburst, 1)
  a.equal(row.usage.ai, 1)
  a.equal(row.usage['time-burst'], 0)
  a.equal(row.usage.call, 2)
  a.equal(row.usage.create, 1)
  a.equal(page.limits.ai, 150)
  a.deepEqual(Object.keys(row.usage).sort(), Object.keys(page.limits).sort())
  for (const privateValue of ['Private sample', source, p.who(uid), uid, p.phoneRef(uid), 'omit'])
    a.ok(!JSON.stringify(page).includes(privateValue))
  for (const table of ['members', 'account_access', 'counts', 'hits'])
    a.doesNotMatch(JSON.stringify(p.all('SELECT * FROM ' + table)), /ribbon|Piccolo/)
  advance(DAY + 1)
  const old = (await api.users(read, 'monitor')).accounts.find((x) => x.username === 'ribbon')
  a.equal(old.usage.dm, 0)
  a.equal(old.usage.create, 0)
  a.equal(requested, 4)
})

test('both surfaces enforce stale writes, strict fields, safe paging and missing phone data', async (t) => {
  const { p, uid } = clockRig(t)
  for (let i = 0; i < 15; i++) p.enter(String(BigInt(source) + BigInt(i)), true)
  const users = directory(
    p,
    {
      lookup: async () => {
        throw Error()
      },
    },
    {
      usage: async () => {
        throw Error()
      },
    },
  )
  const list = (body) => users(body, 'monitor')
  const first = await list(read)
  const last = await list({ ...read, page: 5 })
  a.equal(first.accounts.length, 12)
  a.equal(last.page, 2)
  a.equal(last.accounts.length, 4)
  a.equal(last.accounts[0].usage.sms, null)
  a.equal(first.accounts[0].username, null)
  a.equal(new Set([...first.accounts, ...last.accounts].map((r) => r.handle)).size, 16)
  for (const bad of [
    { ...read, uid },
    { ...read, page: 0 },
    { ...read, page: 2.3 },
    { ...read, filter: 'extra' },
    { action: 'restore', handle: uid, version: 1 },
    { ...account(p, uid), reason: 'x' },
    { ...account(p, uid), action: 'delete' },
  ])
    await a.rejects(list(bad), { status: 400 })
  const action = account(p, uid)
  const r = await list(action)
  a.equal(r.suspended, true)
  await a.rejects(users(action, 'remind'), { status: 409 })
  const blocked = await users({ ...read, filter: 'suspended' }, 'remind')
  a.equal(blocked.accounts.length, 1)
  a.equal(blocked.blocked, 1)
  a.equal((await list({ ...read, filter: 'active' })).matched, 15)
  a.equal((await users(account(p, uid, 'restore'), 'remind')).suspended, false)
  await a.rejects(list(action), { status: 409 })
  a.equal(p.access.read(uid).via, 'remind')
  a.equal(p.policy().rev, 2)
})
test('a deauthorization during lookup cannot reveal the former account', async (t) => {
  const { p, uid } = clockRig(t)
  const users = directory(
    p,
    {
      lookup: async () => {
        p.purge(uid)
        return { username: 'former' }
      },
    },
    {},
  )
  await a.rejects(users(read, 'monitor'), { status: 409 })
  a.equal((await users(read, 'monitor')).total, 0)
})
test('broker reports only reservations for each account inside the rolling window', (t) => {
  const now = Date.now()
  const b = phoneStore(':memory:', randomBytes(32), {}, () => now)
  t.after(() => b.db.close())
  const refs = ['a'.repeat(43), 'b'.repeat(43)]
  const insert = b.db.prepare('INSERT INTO spend (job,kind,ref,ph,at,held) VALUES(?,?,?,?,?,50000)')
  let seq = 0
  for (const [i, k, ago] of [
    [0, 'call', DAY],
    [1, 'call', DAY - 1],
    [1, 'verify', MIN],
    [0, 'sms', HOUR],
    [1, 'sms', MIN],
    [0, 'sms', MIN],
  ])
    insert.run('fixture-' + seq++, k, refs[i], 'redacted', now - ago)
  a.deepEqual(b.usage({ refs }), [
    { call: 0, sms: 2, verify: 0 },
    { call: 1, sms: 1, verify: 1 },
  ])
  for (const invalid of [[], [...refs, ...refs], ['raw-id'], Array(13).fill(refs[0])])
    a.throws(() => b.usage({ refs: invalid }))
  a.throws(() => b.usage({ refs, detail: true }))
})
test('suspension invalidates commands, proposals, existing and new leases without affecting a different user', async (t) => {
  const { p, uid, advance, slash, dispatch, interaction } = clockRig(t)
  const other = p.enter(source, true)
  const first = p.create(uid, {
    when: 'in 2 minutes',
    note: 'Scheduled',
    important: true,
    escalate: true,
  })
  p.create(uid, { when: 'in 3 minutes', note: 'Later', important: true, escalate: true })
  p.create(other, { when: 'in 3 minutes', note: 'Other member' })
  const draft = p.draft(uid, { input: {} })
  const old = p.access.sessionVersion(uid)
  advance(2 * MIN)
  const aJob = p.claimJob(true, 'dm')
  a.equal(aJob.uid, uid)
  const bJob = p.claimJob(true, 'call')
  p.access.moderate(account(p, uid), 'monitor')
  a.notEqual(p.access.sessionVersion(uid), old)
  a.equal(p.isCurrent(aJob), false)
  if (bJob) a.equal(p.isCurrent(bJob), false)
  p.finish(aJob, 'retry')
  a.throws(() => p.readDraft(uid, draft))
  a.throws(() => p.draft(uid, {}), { status: 403 })
  a.throws(() => p.create(uid, { note: 'No', when: '1h' }), { status: 403 })
  a.throws(() => p.change(uid, { id: first.id, action: 'edit', version: 1, note: 'No' }), {
    status: 403,
  })
  a.throws(() => p.preferences(uid, { enabled: true }), { status: 403 })
  a.match(slash('today at midnight').data.content, /suspended/)
  a.match(dispatch(3, { custom_id: 'resume' }).data.content, /suspended/)
  a.deepEqual(interact(p, interaction(4, { options: [] })).data.choices, [])
  advance(MIN)
  const permitted = p.claimJob(true, 'dm')
  a.equal(permitted.uid, other)
  p.finish(permitted, 'sent')
  p.access.moderate(account(p, uid, 'restore'), 'remind')
  a.equal(p.claimJob(true, 'dm'), null)
  advance(20 * MIN)
  a.equal(p.claimJob(), null)
  p.create(uid, { note: 'New one', when: 'in 1h' })
  a.equal(p.list(uid).length, 3)
})

test('a private pause survives restoring access and a skipped recurrence cannot catch up after an outage', (t) => {
  const { p, uid, advance } = clockRig(t)
  p.create(uid, { note: 'Repeating', when: 'in 1 minute', rule: 'hourly', phone: false })
  p.preferences(uid, { enabled: false })
  p.access.moderate(account(p, uid), 'remind')
  advance(HOUR + 2 * MIN)
  p.access.moderate(account(p, uid, 'restore'), 'monitor')
  a.equal(p.member(uid).enabled, false)
  p.preferences(uid, { enabled: true })
  p.advance()
  a.equal(p.claimJob(), null)
  advance(HOUR)
  p.advance()
  a.equal(p.claimJob().uid, uid)
})
test('an in-flight Discord send rechecks account access even after a fast restore', async (t) => {
  const { p, uid } = clockRig(t)
  const calls = []
  const rest = {
    post: async (path) => {
      calls.push(path)
      p.access.moderate(account(p, uid), 'monitor')
      p.access.moderate(account(p, uid, 'restore'), 'remind')
      return { type: 1, id: source }
    },
  }
  const m = messenger(p, rest, randomBytes(32))
  await a.rejects(m.send(uid, { content: 'Private' }, '1'), { status: 409 })
  a.deepEqual(calls, ['/users/@me/channels'])
})
test('deletion invalidates old control handles and rejoining cannot immediately evade suspension', (t) => {
  const { p, uid, advance } = clockRig(t)
  const discordId = p.who(uid)
  p.access.moderate(account(p, uid), 'monitor')
  const old = account(p, uid, 'restore')
  p.purge(uid)
  a.equal(p.access.sessionVersion(uid), null)
  a.throws(() => p.access.moderate(old, 'monitor'), { status: 404 })
  p.run('DELETE FROM erase_phone WHERE uid=?', uid)
  p.enter(discordId, true)
  a.notEqual(old.handle, p.access.read(uid).handle)
  a.equal(p.member(uid).suspended, true)
  p.purge(uid)
  p.run('DELETE FROM erase_phone WHERE uid=?', uid)
  advance(DAY + 1)
  p.clear()
  p.enter(discordId, true)
  a.equal(p.member(uid).suspended, false)
})

test('upgrading existing accounts preserves reminders, permissions and a suspension across restarts', (t) => {
  const { mkdtempSync, rmSync } = require('node:fs')
  const { tmpdir } = require('node:os')
  const { join } = require('node:path')
  const { planner } = require('../../src/reminders/planner')
  const root = mkdtempSync(join(tmpdir(), 'bellmark-upgrade-'))
  const key = randomBytes(32)
  const open = () =>
    planner(join(root, 'scratch.sqlite'), key, () => Date.parse('2026-12-30T20:52:00Z'))
  let p = open()
  t.after(() => {
    if (p.db.isOpen) p.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const uid = p.enter(source, true)
  p.preferences(uid, { zone: 'America/Toronto' })
  p.create(uid, { when: 'in 3h', note: 'Synthetic draft' })
  // Simulate a pre-directory database with one existing, scheduled account.
  p.db.exec('DROP TRIGGER assign_account_handle; DROP TABLE account_access')
  p.db.close()
  p = open()
  a.equal(p.member(uid).enabled, true)
  a.equal(p.list(uid)[0].note, 'Synthetic draft')
  const change = account(p, uid)
  a.match(change.handle, /^[a-f0-9]{32}$/)
  p.access.moderate(change, 'remind')
  p.db.close()
  p = open()
  a.equal(p.member(uid).suspended, true)
  a.equal(p.access.read(uid).handle, change.handle)
  a.throws(() => p.access.moderate(change, 'monitor'), { status: 409 })
  p.access.moderate(account(p, uid, 'restore'), 'monitor')
  a.equal(p.member(uid).enabled, true)
  a.equal(p.list(uid)[0].note, 'Synthetic draft')
  a.equal(p.one('select count(*) n from account_access').n, 1)
})
test('a suspended account cannot finish an earlier AI suggestion even after restoration', async (t) => {
  const { interpret } = require('../../src/assistant/access')
  const { phrase, answer } = require('../support/time')
  let finish
  const { p, uid, calls } = clockRig(
    t,
    async () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const pending = interpret(p, uid, { phrase })
  a.equal(calls.length, 1)
  p.access.moderate(account(p, uid), 'remind')
  await a.rejects(interpret(p, uid, { phrase, manual: true }), { status: 400 })
  p.access.moderate(account(p, uid, 'restore'), 'monitor')
  finish(answer())
  await a.rejects(pending, { status: 409 })
  a.equal(calls.length, 1)
  a.deepEqual(p.list(uid), [])
})
