'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { planner } = require('../../src/reminders/planner')
const { MIN, DAY } = require('../../src/shared/constants')
function fixture(t, overrides = {}) {
  let now = Date.parse('2027-01-11T13:00:00Z')
  const p = planner(':memory:', randomBytes(32), () => now)
  t.after(() => p.db.close())
  const uid = p.enter('100000000000000001', true)
  p.preferences(uid, { zone: 'America/Toronto' })
  const item = p.create(uid, {
    when: 'in 1 minute',
    note: 'water plants',
    persistent: 15,
    important: true,
    ...overrides,
  })
  const tick = (n) => {
    now += n * MIN
    p.advance()
    p.clear()
  }
  return {
    p,
    uid,
    item,
    tick,
    dm: () => p.claimJob(true, 'dm'),
    edit: (action, patch = {}) =>
      p.change(uid, { id: item.id, version: item.version, action, ...patch }),
  }
}
test('persistent DMs have one live nonce, never re-arm a paid delivery and stop on Done', (t) => {
  const { p, uid, item, tick, dm, edit } = fixture(t)
  tick(1)
  const first = dm()
  assert.equal(first.kind, 'dm')
  p.finish(first, 'sent')
  const ids = new Set()
  for (let i = 0; i < 4; i++) {
    tick(14)
    assert.equal(dm(), null)
    tick(1)
    const job = dm()
    assert.equal(job.kind, 'nudge')
    assert.equal(p.current(job).persistent, 15)
    assert.equal(dm(), null)
    ids.add(job.job)
    p.finish(job, 'sent')
    p.finish(job, 'sent')
  }
  assert.equal(ids.size, 4)
  assert.deepEqual(
    p.all('SELECT kind FROM queue ORDER BY kind').map((r) => r.kind),
    ['call', 'dm', 'nudge'],
  )
  tick(15)
  const last = dm()
  edit('done')
  assert.equal(p.current(last), null)
  p.finish(last, 'sent')
  tick(1)
  assert.equal(dm(), null)
  const [restored] = p.undo(uid, { id: item.id, version: item.version + 1 })
  assert.equal(restored.persistent, 15)
  assert.equal(restored.nudgeAt, null)
})
test('snooze resets the timer, a new occurrence invalidates old controls, no catch-up storm', (t) => {
  const { p, uid, item, tick, dm, edit } = fixture(t, { rule: 'daily' })
  tick(1)
  p.finish(dm(), 'sent')
  tick(15)
  const active = dm()
  const m = edit('snooze', { when: '30m' })
  p.finish(active, 'sent')
  tick(29)
  assert.equal(dm(), null)
  tick(1)
  p.finish(dm(), 'sent')
  tick(300)
  assert.equal(dm(), null)
  tick(15)
  const n = dm()
  assert.equal(n.kind, 'nudge')
  p.finish(n, 'sent')
  tick(1100)
  assert.equal(dm().kind, 'dm')
  assert.throws(() => p.change(uid, { action: 'done', id: item.id, version: m.version }))
})
test('persistence honors opt-out, validation, DM quotas and expiry', (t) => {
  const { p, uid, tick, dm, edit } = fixture(t)
  for (const bad of [-1, 1, 1.2, '15', null, true])
    assert.throws(() => edit('edit', { persistent: bad }))
  const next = edit('edit', { persistent: 30 })
  assert.equal(next.persistent, 30)
  p.preferences(uid, { follow: 0 })
  tick(1)
  p.finish(dm(), 'sent')
  tick(1)
  assert.equal(dm(), null)
  p.preferences(uid, { follow: 2 })
  tick(30)
  assert.equal(dm(), null)
  tick((7 * DAY) / MIN)
  assert.equal(p.list(uid).length, 0)
})
test('a daily DM cap does not cause a busy loop', (t) => {
  const { p, tick, dm } = fixture(t)
  const { rev, limits } = p.policy()
  p.setLimits({ rev, limits: { ...limits, dm: 1 } }, 'remind')
  tick(1)
  p.finish(dm(), 'sent')
  tick(15)
  assert.equal(dm(), null)
  assert.equal(dm(), null)
  assert.equal(p.one("SELECT at FROM queue WHERE kind='nudge'").at, p.clock() + 15 * MIN)
})
