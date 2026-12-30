'use strict'

const { planner } = require('../../src/reminders/planner')
const { DAY, HOUR, MIN } = require('../../src/shared/constants')

const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  crypto = require('node:crypto')
function setup(t) {
  let now = Date.parse('2026-12-30T16:00:00Z')
  const p = planner(':memory:', crypto.randomBytes(32), () => now)
  t.after(() => p.db.close())
  const a = p.enter('100000000000000001', true),
    b = p.enter('100000000000000002', true)
  p.preferences(a, { zone: 'America/Toronto' })
  p.preferences(b, { zone: 'Australia/Sydney' })
  const make = (input = {}) => p.create(a, { when: 'in 1m', note: 'Make soup for Ana', ...input })
  return {
    p,
    a,
    b,
    make,
    hop: (delta) => {
      now += delta
      p.advance()
    },
  }
}
test('private data is sealed in storage and inaccessible across accounts', (t) => {
  const { a, b, p, make } = setup(t)
  const m = make()
  assert.equal(p.list(a)[0].note, m.note)
  assert.deepEqual(p.list(b), [])
  assert.throws(() => p.read(b, m.id))
  assert.throws(() => p.change(b, { id: m.id, version: 1, action: 'done' }))
  assert.ok(!JSON.stringify(p.read(a, m.id)).includes('Ana'))
  assert.ok(!JSON.stringify(p.all('SELECT * FROM members')).includes('100000000000000001'))
  assert.equal(p.who(a), '100000000000000001')
  const d = p.draft(a, { x: 1 })
  assert.throws(() => p.readDraft(b, d))
  assert.equal(p.readDraft(a, d, true).x, 1)
  assert.throws(() => p.readDraft(a, d))
  assert.equal(p.claim('foo'), true)
  assert.equal(p.claim('foo'), false)
  assert.throws(() => p.create(a, { note: 'Hi', when: '10m', uid: b }))
  assert.throws(() =>
    p.create(a, { note: 'Hi', when: '10m' }, { channel: 'x', guild: '@me', message: '1' }),
  )
})
test('snooze invalidates every queued action, stale button and in-flight work', (t) => {
  const { a, p, make, hop } = setup(t)
  const m = make({ important: true })
  hop(MIN)
  let job = p.claimJob()
  assert.equal(job.kind, 'dm')
  assert.equal(p.current(job).note, m.note)
  const snoozed = p.change(a, { id: m.id, action: 'snooze', version: 1, when: '30m' })
  assert.equal(p.current(job), null)
  assert.throws(() => p.change(a, { id: m.id, version: 1, action: 'done' }))
  p.finish(job, 'sent')
  hop(15 * MIN)
  assert.equal(p.claimJob(), null)
  hop(15 * MIN)
  assert.equal(p.claimJob().kind, 'dm')
  p.change(a, { id: m.id, version: snoozed.version, action: 'done' })
  assert.deepEqual(p.list(a), [])
  assert.equal(p.one('select count(*) n from queue').n, 0)
})
test('important DMs and escalation at due, +5, +15 and call once', (t) => {
  const { a, p, make, hop } = setup(t)
  make({ important: true })
  const roll = () => {
    let j
    const kinds = []
    while ((j = p.claimJob())) {
      kinds.push(j.kind)
      p.finish(j, j.phone ? 'accepted' : 'sent')
    }
    return kinds.sort()
  }
  assert.deepEqual(roll(), [])
  hop(MIN)
  assert.deepEqual(roll(), ['dm'])
  hop(5 * MIN)
  assert.deepEqual(roll(), ['again1', 'call'])
  hop(10 * MIN)
  assert.deepEqual(roll(), ['again2'])
  hop(90 * MIN)
  assert.deepEqual(roll(), [])
  hop(7 * DAY)
  p.clear()
  assert.equal(p.list(a).length, 0)
})
test('owner controls and phone off take effect immediately. Stale updates rejected', (t) => {
  const { p, make, hop } = setup(t),
    cfg = p.policy()
  make({ important: true })
  const a = p.setLimits(
    { rev: cfg.rev, limits: { ...cfg.limits, phone: 0, repeats: 0, create: 1 } },
    'monitor',
  )
  assert.throws(() => p.setLimits({ rev: cfg.rev, limits: cfg.limits }, 'remind'))
  assert.throws(() =>
    p.setLimits({ rev: a.rev, limits: { ...a.limits, capCents: 1001 } }, 'remind'),
  )
  assert.throws(() => make())
  hop(MIN)
  let j = p.claimJob()
  p.finish(j, 'sent')
  assert.equal(p.claimJob(), null)
  hop(5 * MIN)
  assert.equal(p.claimJob(), null)
  hop(10 * MIN)
  assert.equal(p.claimJob(), null)
  assert.ok(!JSON.stringify(p.summary()).includes('Ana'))
  assert.ok(!JSON.stringify(p.summary()).includes('100000000'))
})
test('a recurring completion advances once. Snoozing leaves the original schedule intact', (t) => {
  const { a, p, make, hop } = setup(t),
    m = make({ rule: 'daily' })
  hop(MIN)
  let n = p.change(a, { id: m.id, version: 1, action: 'snooze', when: '1h' })
  assert.equal(n.next, m.due + DAY)
  hop(HOUR)
  n = p.change(a, { id: n.id, version: n.version, action: 'done' })
  assert.equal(n.due, m.due + DAY)
  hop(17 * DAY)
  n = p.list(a)[0]
  assert.equal(n.due, m.due + 17 * DAY)
  assert.equal(n.next, m.due + 18 * DAY)
  assert.throws(() => p.change(a, { id: n.id, version: 1, action: 'done' }))
  assert.equal(p.change(a, { id: n.id, version: n.version, action: 'cancel' }), null)
})
test('at most one unconfirmed phone attempt across a restart, blocked DMs stop followups', (t) => {
  const { p, make, hop } = setup(t)
  make({ important: true })
  hop(MIN)
  p.finish(p.claimJob(), 'blocked')
  assert.equal(p.claimJob(), null)
  hop(2 * MIN)
  assert.equal(p.claimJob(), null)
  hop(3 * MIN)
  assert.equal(p.claimJob().kind, 'call')
  hop(10 * MIN)
  assert.equal(p.claimJob(), null)
  assert.equal(p.one("select state from queue where kind='call'").state, 'uncertain')
})
test('controls for phone, pause, DM retry and self-erasure', (t) => {
  const { a, p, make, hop } = setup(t)
  make({ phone: false })
  hop(MIN)
  let j = p.claimJob()
  p.finish(j, 'retry')
  hop(5000)
  let retry = p.claimJob()
  assert.equal(j.job, retry.job)
  p.finish(retry, 'sent')
  p.preferences(a, { enabled: false })
  make()
  hop(MIN)
  assert.equal(p.claimJob(), null)
  p.purge(a)
  assert.equal(p.list(a).length, 0)
  assert.throws(() => p.member(a))
  assert.equal(p.one('select count(*) n from erase_phone').n, 1)
})

test('ordinary reminders never call and both SMS allowances must be enabled for queued jobs', (t) => {
  const { a, p, make, hop } = setup(t)
  const m = make()
  assert.equal(p.policy().limits.sms, 0)
  assert.equal(p.policy().limits.allSms, 0)
  assert.throws(() =>
    p.setLimits({ rev: p.policy().rev, limits: { ...p.policy().limits, sms: 11 } }, 'monitor'),
  )
  p.setLimits({ rev: p.policy().rev, limits: { ...p.policy().limits, sms: 3 } }, 'monitor')
  assert.equal(p.all("select * from queue where kind in ('call','sms')").length, 0)
  p.run(
    "INSERT INTO queue(job,rid,version,kind,at,ready,state) VALUES (?,?,?,'sms',?,?,'waiting')",
    'old-queue',
    m.id,
    m.version,
    m.due,
    m.due,
  )
  hop(MIN)
  const dm = p.claimJob()
  assert.equal(dm.kind, 'dm')
  p.finish(dm, 'sent')
  assert.equal(p.claimJob(), null)
  assert.equal(p.one("SELECT state FROM queue WHERE job='old-queue'").state, 'off')
  assert.equal(p.list(a).length, 1)
})

test('changing a call delay adjusts only this account’s future unclaimed calls', (t) => {
  const { p, a, b, make, hop } = setup(t)
  const first = make({ important: true, escalate: false })
  const second = p.create(b, { important: true, escalate: false, when: '1m', note: 'Second' })
  const ordinary = make({ important: false })
  assert.equal(first.callAt, first.due + 5 * MIN)
  assert.equal(ordinary.callAt, null)
  p.preferences(a, { callDelay: 15 })
  const mine = () => p.list(a).find((x) => x.id === first.id)
  assert.equal(mine().callAt, first.due + 15 * MIN)
  assert.equal(p.list(b)[0].callAt, second.callAt)
  hop(MIN)
  p.preferences(a, { callDelay: 0 })
  assert.equal(mine().callAt, first.due + 15 * MIN)
  const newItem = make({ important: true })
  assert.equal(newItem.callAt, newItem.due)
  assert.equal(make({ important: true, phone: false }).callAt, null)
})
test('a phone lease never needs a readable reminder body and fails closed on cancellation', (t) => {
  const { p, a, make, hop } = setup(t)
  const reminder = make({ important: true, escalate: false })
  hop(MIN)
  const dm = p.claimJob()
  p.finish(dm, 'sent')
  // Deliberately invalidate a disposable fixture. A call must never attempt to open it.
  p.run("UPDATE reminders SET body='unreadable' WHERE id=?", reminder.id)
  hop(5 * MIN)
  const call = p.claimJob()
  assert.equal(call.kind, 'call')
  assert.equal(p.isCurrent(call), true)
  assert.equal(p.isCurrent({ ...call, kind: 'sms' }), false)
  assert.equal(p.isCurrent({ ...call, uid: 'other' }), false)
  p.purge(a)
  assert.equal(p.isCurrent(call), false)
})
test('Done, cancel, snooze, edit and pause suppress the original call before dispatch', (t) => {
  const { p, a, make, hop } = setup(t)
  const actions = ['done', 'cancel', 'snooze', 'edit']
  const items = actions.map(() => make({ important: true, escalate: false }))
  hop(MIN)
  for (const [index, action] of actions.entries()) {
    const { id, version } = items[index]
    p.change(a, {
      id,
      version,
      action,
      ...(action === 'snooze' || action === 'edit' ? { when: '1h' } : {}),
    })
  }
  hop(5 * MIN)
  assert.equal(p.claimJob(), null)
  assert.equal(p.list(a).length, 2)
  const paused = make({ important: true, escalate: false })
  p.preferences(a, { enabled: false })
  hop(6 * MIN)
  assert.equal(p.claimJob(), null)
  p.preferences(a, { enabled: true })
  assert.equal(p.list(a).find((x) => x.id === paused.id).state.call, 'paused')
  assert.equal(p.claimJob(), null)
})
