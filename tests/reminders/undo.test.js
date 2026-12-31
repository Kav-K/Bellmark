'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { clockRig, other } = require('../support/time')
const { MIN } = require('../../src/shared/constants')
const { id } = require('../../src/shared/crypto')

const target = ({ id, version }) => ({ id, version })
const records = (p) => p.all('SELECT * FROM recent_edits')
const basic = { note: 'Private rehearsal', when: '1h', phone: false }
function setup(t, input = basic, src) {
  const rig = clockRig(t)
  const { p, uid } = rig
  const original = p.create(uid, input, src)
  const edit = (m, fields) => p.change(uid, { ...target(m), action: 'edit', ...fields })
  const undo = (m) => p.undo(uid, target(m))[0]
  return { ...rig, original, edit, undo }
}
test('Undo restores the exact series anchor, encrypted message link, repeated hour and delivery choices', (t) => {
  const src = { guild: '@me', channel: '330000000000000003', message: '320000000000000001' }
  const { p, uid, original, edit, undo } = setup(
    t,
    {
      ...basic,
      when: '2027-11-07T01:30 [second]',
      rule: 'weekly',
      important: true,
      phone: true,
    },
    src,
  )
  const changed = edit(original, {
    note: 'Revised',
    when: '2h',
    rule: 'daily',
    important: false,
    escalate: false,
    phone: false,
  })
  assert.equal(changed.undoUntil, p.clock() + 5 * MIN)
  const [row] = records(p)
  assert.doesNotMatch(JSON.stringify(row), /rehearsal|Revised|320000000000000001/)
  assert.doesNotMatch(JSON.stringify(p.list(uid)), /rehearsal|prior|batch/)
  const draft = p.draft(uid, { edit: target(changed), input: { note: 'Pending' } })
  assert.throws(() => p.undo(p.enter(other, true), target(changed)), { status: 409 })
  const restored = undo(changed)
  assert.deepEqual(restored, { ...original, version: 3 })
  assert.equal(p.read(uid, original.id).anchor, original.due)
  assert.throws(() => p.readDraft(uid, draft))
  assert.throws(() => undo(changed), { status: 409 })
  assert.throws(() => edit(original, { note: 'Stale' }), { status: 409 })
  assert.throws(() => edit(changed, { note: 'Stale' }), { status: 409 })
  assert.equal(records(p).length, 0)
})
test('only the last real edit can be undone, even when someone saves an unchanged form', (t) => {
  const { p, uid, original, edit, undo, advance } = setup(t)
  const first = edit(original, { note: 'First revision' })
  const second = edit(first, { note: 'Second revision' })
  advance(MIN)
  assert.deepEqual(edit(second, { note: second.note }), second)
  assert.equal(records(p).length, 1)
  assert.throws(() => undo(first), { status: 409 })
  assert.equal(undo(second).note, first.note)
  assert.throws(() => undo(first), { status: 409 })
  assert.equal(p.one("SELECT count(*) n FROM hits WHERE uid=? AND kind='change'", uid).n, 2)
})
test('an early snooze restores just one set of future jobs and uses current call delay and SMS policy', (t) => {
  const { p, uid, original, edit, undo, advance } = setup(t, {
    ...basic,
    phone: true,
    important: true,
  })
  const snoozed = edit(original, { action: 'snooze', when: '30m' })
  p.preferences(uid, { callDelay: 15 })
  const { rev, limits } = p.policy()
  p.setLimits({ rev, limits: { ...limits, sms: 1, allSms: 2 } }, 'monitor')
  const restored = undo(snoozed)
  assert.equal(restored.callAt, original.due + 15 * MIN)
  assert.deepEqual(Object.keys(restored.state).sort(), ['again1', 'again2', 'call', 'dm', 'sms'])
  assert.equal(p.one('SELECT count(*) n FROM queue WHERE version<>3').n, 0)
  advance(60 * MIN)
  const deliveries = []
  function drain() {
    for (let job; (job = p.claimJob());) {
      deliveries.push(job.kind)
      p.finish(job, 'sent')
    }
  }
  drain()
  advance(5 * MIN)
  drain()
  advance(10 * MIN)
  drain()
  advance(15 * MIN)
  drain()
  assert.deepEqual(deliveries.sort(), ['again1', 'again2', 'call', 'dm', 'sms'])
})
test('never restore the past, a leased occurrence, or an unsent job from an earlier version', (t) => {
  const { p, original, edit, undo, advance } = setup(t)
  advance(60 * MIN)
  const leased = p.claimJob()
  const moved = edit(original, { when: '1h' })
  assert.ok(!moved.undoUntil)
  assert.throws(() => undo(moved), { status: 409 })
  assert.equal(p.isCurrent(leased), false)
  const next = edit(moved, { when: '1m' })
  advance(MIN)
  const job = p.claimJob()
  advance(-MIN)
  assert.throws(() => undo(next), { status: 409 })
  assert.equal(p.isCurrent(job), true)
  p.finish(job, 'sent')
  assert.throws(() => undo(next), { status: 409 })
  assert.equal(edit(next, { when: '3h' }).undoUntil, undefined)
  assert.equal(records(p).length, 0)
})
for (const [name, from, to, minutes] of [
  ['five-minute limit', '10m', '30m', 5],
  ['old time', '1m', '30m', 1],
  ['new time', '30m', '2m', 2],
])
  test('Undo closes at the ' + name + ' even before cleanup runs', (t) => {
    const { p, uid, original, edit, undo, advance } = setup(t, { ...basic, when: from })
    const changed = edit(original, { action: 'reschedule', when: to })
    assert.equal(changed.undoUntil, p.clock() + minutes * MIN)
    advance(minutes * MIN - 1)
    assert.ok(p.list(uid)[0].undoUntil)
    advance(1)
    assert.throws(() => undo(changed), { status: 409 })
    assert.equal(p.list(uid)[0].undoUntil, undefined)
    p.clear()
    assert.deepEqual(records(p), [])
  })
for (const reason of ['cancel', 'done', 'advance series', 'suspend', 'revoke'])
  test('forget Undo on ' + reason, (t) => {
    const { p, uid, original, edit, undo, advance } = setup(t, { ...basic, rule: 'daily' })
    const changed = edit(original, { note: 'After edit' })
    if (reason === 'suspend') {
      const { handle, version } = p.access.read(uid)
      p.access.moderate({ handle, version, action: 'suspend' }, 'monitor')
      assert.throws(() => undo(changed), { status: 403 })
      p.access.moderate({ handle, version: version + 1, action: 'restore' }, 'monitor')
    } else if (reason === 'revoke') p.revokeGrant(uid, p.clock())
    else if (reason === 'advance series') {
      advance(26 * 60 * MIN)
      p.advance()
    } else edit(changed, { action: reason })
    assert.deepEqual(records(p), [])
    assert.throws(() => undo(changed))
  })
test('a failed batch write rolls back every job, version and undo record', (t) => {
  const { p, uid, original } = setup(t)
  const other = p.create(uid, { ...basic, note: 'Second' })
  const batch = id()
  for (const m of [original, other])
    p.change(uid, { ...target(m), action: 'edit', when: '2h' }, { id: batch, count: 2 })
  const state = () => [p.list(uid), p.all('SELECT * FROM queue'), records(p)]
  const saved = state()
  p.db.exec(`CREATE TEMP TRIGGER fail_last BEFORE UPDATE ON reminders
    WHEN (SELECT count(*) FROM reminders WHERE version=3)>0 BEGIN SELECT raise(ABORT,'synthetic failure'); END;`)
  assert.throws(() => p.undo(uid, { batch }), /synthetic failure/)
  assert.deepEqual(state(), saved)
})

const closedRows = (p) => p.all('SELECT * FROM recent_closed')
const close = (p, uid, m, action = 'cancel') => {
  assert.equal(p.change(uid, { ...target(m), action }), null)
  return p.closed(uid, m.id, m.version + 1)
}
for (const [rule, action, kind] of [
  ['once', 'cancel', 'cancel'],
  ['once', 'done', 'done'],
  ['weekly', 'cancel', 'series'],
])
  test(
    'recover ' + kind + ' once with its original identity, source and future deliveries',
    (t) => {
      const src = { guild: '@me', channel: '330000000000000003', message: '320000000000000001' }
      const { p, uid, original, undo, advance } = setup(
        t,
        {
          ...basic,
          rule,
          important: true,
          phone: true,
          when: '2027-11-07T01:30 [second]',
        },
        src,
      )
      const previousJobs = p.all('SELECT job FROM queue').map((r) => r.job)
      const receipt = close(p, uid, original, action)
      assert.deepEqual(receipt, {
        id: original.id,
        version: 2,
        undoUntil: p.clock() + 5 * MIN,
        undoKind: kind,
      })
      assert.deepEqual(p.list(uid), [])
      assert.equal(p.one('SELECT count(*) n FROM queue').n, 0)
      assert.doesNotMatch(
        JSON.stringify(closedRows(p)),
        /rehearsal|320000000000000001|Toronto|weekly/,
      )
      const stranger = p.enter(other, true)
      assert.deepEqual(p.recent(stranger).items, [])
      assert.equal(p.closed(stranger, original.id, 2), undefined)
      assert.throws(() => p.undo(stranger, target(receipt)), { status: 409 })
      assert.throws(() => undo(original), { status: 409 })
      advance(5 * MIN - 1)
      assert.deepEqual(p.recent(uid).items, [
        { ...receipt, note: original.note, due: original.due, rule },
      ])
      assert.deepEqual(undo(receipt), { ...original, version: 3 })
      assert.ok(p.all('SELECT job FROM queue').every((r) => !previousJobs.includes(r.job)))
      assert.equal(p.one("SELECT count(*) n FROM hits WHERE kind='create'").n, 1)
      assert.equal(p.recentCount(uid), 0)
      assert.throws(() => undo(receipt), { status: 409 })
      assert.throws(() => close(p, uid, original), { status: 409 })
    },
  )
test('Done then Undo while SMS and call leases are active never duplicates delivery or follow-ups', (t) => {
  const { p, uid, original, undo, advance } = setup(t, { ...basic, important: true, phone: true })
  const { rev, limits } = p.policy()
  p.setLimits({ rev, limits: { ...limits, sms: 3, allSms: 5 } }, 'monitor')
  p.preferences(uid, { callDelay: 0 })
  const planned = p.change(uid, { ...target(original), action: 'edit', when: '30m' })
  advance(30 * MIN)
  const dm = p.claimJob(true, 'dm')
  p.finish(dm, 'sent')
  const sms = p.claimJob(true, 'sms'),
    call = p.claimJob(true, 'call')
  assert.ok(p.isCurrent(sms) && p.isCurrent(call))
  const receipt = close(p, uid, planned, 'done')
  assert.equal(p.isCurrent(call), false)
  const item = undo(receipt)
  assert.deepEqual(item.state, {})
  assert.equal(item.due, planned.due)
  assert.equal(p.current(sms), null)
  p.finish(sms, 'sent')
  p.finish(call, 'line_busy')
  for (let i = 0; i < 17; i++) {
    assert.equal(p.claimJob(), null)
    advance(MIN)
  }
  p.change(uid, { ...target(item), action: 'snooze', when: '10m' })
  advance(10 * MIN)
  assert.equal(p.claimJob(true, 'dm').kind, 'dm')
})
test('undo of a due repeat restores this occurrence quietly, then the original cadence resumes', (t) => {
  const { p, uid, original, undo, advance } = setup(t, { ...basic, rule: 'hourly' })
  advance(60 * MIN)
  p.finish(p.claimJob(), 'sent')
  const next = p.change(uid, { ...target(original), action: 'done' })
  assert.equal(next.undoKind, 'complete')
  assert.equal(next.due, original.next)
  assert.equal(p.recentCount(uid), 0)
  assert.equal(p.list(uid)[0].undoUntil, p.clock() + 5 * MIN)
  const restored = undo(next)
  assert.equal(restored.due, original.due)
  assert.equal(restored.next, original.next)
  assert.equal(p.claimJob(), null)
  advance(60 * MIN)
  p.advance()
  const dm = p.claimJob()
  assert.equal(p.current(dm).due, original.next)
  assert.equal(p.claimJob(), null)
})
test('a skipped snoozed occurrence keeps its exact anchor and expires before a new alert', (t) => {
  const { p, uid, original, edit, undo, advance } = setup(t, { ...basic, rule: 'hourly' })
  const nap = edit(original, { action: 'snooze', when: '10m' })
  const skipped = edit(nap, { action: 'skip' })
  assert.equal(skipped.undoKind, 'skip')
  assert.equal(skipped.due, original.next)
  assert.throws(() => undo(nap), { status: 409 })
  const restored = undo(skipped)
  assert.equal(restored.due, nap.due)
  assert.equal(restored.next, original.next)
  assert.equal(p.read(uid, restored.id).anchor, original.due)
  advance(119 * MIN)
  assert.throws(() => edit(restored, { action: 'skip' }), { status: 409 })
  const completed = edit(restored, { action: 'done' })
  assert.equal(completed.undoUntil, original.next)
  advance(MIN)
  assert.throws(() => undo(completed), { status: 409 })
  assert.equal(p.current(p.claimJob()).due, original.next)
})
test('Undo across a missed time restores only the current slot of a cancelled series', (t) => {
  const { p, uid, original, advance, undo } = setup(t, { ...basic, rule: 'hourly' })
  advance(119 * MIN)
  const receipt = close(p, uid, original)
  advance(2 * MIN)
  const restored = undo(receipt)
  assert.equal(restored.due, original.next)
  assert.equal(restored.next, original.next + 60 * MIN)
  assert.equal(p.claimJob(), null)
})
test('restoration respects capacity and consumes no recovery record on failure', (t) => {
  const { p, uid, original, undo } = setup(t)
  const receipt = close(p, uid, original)
  const { rev, limits } = p.policy()
  p.setLimits({ rev, limits: { ...limits, active: 1 } }, 'monitor')
  const b = p.create(uid, { ...basic, note: 'Other' })
  assert.throws(() => undo(receipt), { status: 429 })
  assert.equal(p.recentCount(uid), 1)
  assert.deepEqual(p.list(uid), [b])
  close(p, uid, b)
  assert.deepEqual(undo(receipt), { ...original, version: 3 })
})
for (const reason of ['expire', 'purge', 'suspend', 'revoke'])
  test('closed items cannot survive ' + reason, (t) => {
    const { p, uid, original, advance, undo } = setup(t)
    const receipt = close(p, uid, original)
    if (reason === 'expire') {
      advance(5 * MIN)
      assert.equal(p.recentCount(uid), 0)
      assert.equal(p.closed(uid, original.id, 2), undefined)
      assert.throws(() => undo(receipt), { status: 409 })
      p.clear()
    } else if (reason === 'purge') p.purge(uid)
    else if (reason === 'suspend') {
      const { handle, version } = p.access.read(uid)
      p.access.moderate({ handle, version, action: 'suspend' }, 'monitor')
      assert.throws(() => p.recent(uid), { status: 403 })
    } else p.revokeGrant(uid, p.clock())
    assert.deepEqual(closedRows(p), [])
    assert.throws(() => undo(receipt))
  })
test('a changed sibling blocks a mixed group, preserving the other recovery records', (t) => {
  const { p, uid, original, edit, undo } = setup(t)
  const siblings = [
    original,
    p.create(uid, { ...basic, rule: 'daily' }),
    p.create(uid, { ...basic, note: 'Third' }),
  ]
  const group = { id: id(), count: 3 }
  const [first, second] = siblings.map((m, i) =>
    p.change(uid, { ...target(m), action: ['cancel', 'skip', 'edit'][i], note: 'Changed' }, group),
  )
  assert.equal(first, null)
  edit(second, { note: 'Another change' })
  const current = p.list(uid)
  assert.throws(() => p.undo(uid, { batch: group.id }), { status: 409 })
  assert.deepEqual(p.list(uid), current)
  assert.equal(undo(p.recent(uid).items[0]).id, original.id)
})
