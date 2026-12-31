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
