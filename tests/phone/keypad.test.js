'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { Readable } = require('node:stream')
const { scenario, MIN } = require('../support/delivery')
const { keypad } = require('../../src/web/keypad')

async function sample(t, extra = {}) {
  const x = await scenario(t, { people: 1, persist: true })
  const m = x.make(0, { persistent: 15, ...extra })
  await x.poll(MIN)
  const { form } = x.voice()[0]
  assert.doesNotMatch(form.Twiml, /private fixture/)
  assert.match(form.Twiml, /numDigits="1"/)
  const ticket = form.Twiml.match(/\/keypad\/([a-zA-Z0-9_-]{43})"/)[1]
  const sid = [...x.receipts.keys()].at(-1)
  async function press(digit, token = ticket, call = sid) {
    const bytes = Buffer.from(
      new URLSearchParams({ CallSid: call, Digits: digit, From: '+14165550123' }).toString(),
    )
    const req = Object.assign(Readable.from([bytes]), {
      headers: {
        'content-length': String(bytes.length),
        'content-type': 'application/x-www-form-urlencoded',
      },
      method: 'POST',
    })
    let answer
    await keypad(req, { setHeader() {}, end: (r) => (answer = r) }, token, x.p, x.b)
    return answer
  }
  return { x, m, press, uid: x.accounts[0].uid }
}
test('keypad checks the live provider, never sends notes, survives a restart and rejects replay', async (t) => {
  const { x, press, uid } = await sample(t)
  await assert.rejects(press('1', 'x'.repeat(43)))
  await assert.rejects(press('1', undefined, 'CA' + 'f'.repeat(32)))
  assert.match(await press('9'), /Nothing changed/)
  x.restart()
  const replies = await Promise.all([press('1'), press('1')])
  assert.equal(replies.filter((x) => x.includes('Marked done')).length, 1)
  assert.equal(x.p.list(uid).length, 0)
  await x.poll(15 * MIN)
  assert.equal(x.dms.length, 1)
  await assert.rejects(press('1'))
})
test('phone snooze sends the next Discord alert without a second paid call or text', async (t) => {
  const { x, press, uid } = await sample(t)
  assert.match(await press('2'), /Snoozed/)
  assert.equal(x.p.list(uid)[0].due, x.clock() + 10 * MIN)
  await x.poll(10 * MIN)
  assert.equal(x.dms.length, 2)
  assert.equal(x.voice().length, 1)
  assert.equal(x.requests.filter((x) => x.kind === 'sms').length, 1)
})
test('a completed series occurrence cannot be pressed into the next slot', async (t) => {
  const { x, press, uid } = await sample(t, { rule: 'daily' })
  assert.match(await press('1'), /Marked done/)
  assert.match(await press('1'), /Nothing changed/)
  assert.equal(x.p.list(uid)[0].version, 2)
})
test('call cannot change anything after opt-out or a hang-up', async (t) => {
  const { x, press, uid } = await sample(t)
  x.allow(0, false)
  await assert.rejects(press('1'))
  x.hop(95000)
  await assert.rejects(press('1'))
  assert.equal(x.p.list(uid).length, 1)
})
