'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { scenario, primary, settings, zone, MIN } = require('../support/delivery')
const { smsParts, detailedText, MAX_PARTS } = require('../../src/phone/content')
const { bodyFor } = require('../../src/phone/templates')
const { DETAIL_CONSENT } = require('../../src/phone/policy')
const { provider } = require('../../src/phone/twilio')
const { intake } = require('../../src/discord/intake')
const { interact } = require('../../src/discord/interactions')
const { APP } = require('../../src/shared/constants')
const { scheduler } = require('../../src/reminders/worker')
const { services } = require('../../phone-service')

const detailChoice = { details: DETAIL_CONSENT }
const contact = (x, i = 0) => ({ ref: x.accounts[i].ref, confirm: true, ...detailChoice })
const source = { guild: '@me', channel: '1222222222222222222', message: '1333333333333333333' }
const typed = { note: 'Return the library books', important: true, rule: 'weekly', zone }
function discord(x, i) {
  const who = x.p.who(x.accounts[i].uid)
  return {
    id: '144444444444444444' + i,
    type: 2,
    application_id: APP,
    token: 'fake-handle',
    context: 2,
    channel_id: source.channel,
    user: { id: who },
    authorizing_integration_owners: { 1: who },
  }
}
test('DM and server context menus produce only the official Discord jump link, without fetching message contents', async (t) => {
  const x = await scenario(t, { details: true, persist: true, calls: false })
  for (const i of [0, 1]) {
    const profile = await x.enroll(i, true, detailChoice)
    assert.ok(profile.detailed)
    const event = discord(x, i)
    if (i) Object.assign(event, { context: 0, guild_id: '1555555555555555555' })
    event.data = {
      type: 3,
      name: 'Remind me',
      target_id: source.message,
      get resolved() {
        throw Error('looked at the selected message')
      },
    }
    const form = interact(x.p, intake(event))
    assert.equal(form.type, 9)
    const custom_id = form.data.custom_id
    const scheduled = interact(
      x.p,
      intake({
        ...event,
        id: '166666666666666666' + i,
        type: 5,
        data: {
          custom_id,
          components: [
            { component: { custom_id: 'when', value: 'in 1 minute' } },
            { component: { custom_id: 'note', value: 'confidential note goes only to Discord' } },
          ],
        },
      }),
    )
    assert.equal(scheduled.type, 4)
    assert.equal(x.p.list(x.accounts[i].uid).length, 1)
  }
  x.restart()
  await x.poll(MIN)
  assert.equal(x.dms.length, 2)
  assert.equal(x.texts().length, 4)
  for (const [i, { form }] of x.texts().slice(2).entries()) {
    const guild = i ? '1555555555555555555' : '@me'
    assert.equal(
      form.Body.split('\n')[1],
      'https://discord.com/channels/' + guild + '/' + source.channel + '/' + source.message,
    )
    assert.equal(form.ContentRetention, 'discard')
    assert.equal(form.From, primary)
    assert.equal(form.MessagingServiceSid, settings.service)
    assert.match(form.Body, /HELP.*STOP/)
    assert.equal(smsParts(form.Body), 1)
    assert.doesNotMatch(JSON.stringify(form), /confidential|fake-handle|210000000000000000/)
  }
  assert.ok(!JSON.stringify(x.requests).includes('confidential'))
  assert.ok(!JSON.stringify(x.b.summary()).includes(source.message))
})
test('/remind sends its own full note, local time, priority and recurrence without adding a jump link', async (t) => {
  const x = await scenario(t, { people: 1, details: true })
  await x.enroll(0, true, detailChoice)
  const event = discord(x, 0)
  event.data = {
    name: 'remind',
    type: 1,
    options: [
      { name: 'thing', value: typed.note },
      { name: 'when', value: 'in 1 minute' },
      { name: 'important', value: true },
      { name: 'repeat', value: 'weekly' },
    ],
  }
  interact(x.p, intake(event))
  await x.poll(MIN)
  assert.equal(x.texts().length, 2)
  const sms = x.texts()[1].form
  assert.equal(
    sms.Body,
    'Bellmark: Important Reminder\nReturn the library books\nMon, Jan 4, 2027 12:01 PM EST - Every week\nHELP for help. STOP to unsubscribe.',
  )
  assert.equal(x.voice().length, 1)
  assert.ok(!JSON.stringify(x.voice()).includes(typed.note))
  const receipts = []
  await x.b.flush({ emit: async (row) => receipts.push(row) })
  for (const row of [
    receipts,
    x.b.summary(),
    x.b.profile(x.accounts[0].ref),
    x.b.all('SELECT * FROM consent'),
    x.b.all('SELECT * FROM delivery_details'),
  ]) {
    assert.ok(!JSON.stringify(row).includes(typed.note))
    assert.ok(!JSON.stringify(row).includes(x.requests.find((r) => r.kind === 'sms').grant))
  }
})
test('a campaign without details permission cannot send a detailed template or open a note for the broker', async (t) => {
  const x = await scenario(t, { people: 1 })
  await assert.rejects(x.enroll(0, true, detailChoice), { status: 409 })
  assert.equal(x.texts().length, 0)
  await x.enroll(0)
  assert.throws(() => x.b.format(contact(x)), { status: 409 })
  assert.equal(x.b.textPermission({ ref: x.accounts[0].ref, at: x.clock() }), null)
  const p = provider(settings, () => assert.fail('Unexpected request'))
  await assert.rejects(
    p.submit('sms', x.accounts[0].number, null, 'sms', false, 0, false, {
      at: x.clock(),
      detail: typed,
    }),
  )
  x.make(0)
  x.p.details = () => assert.fail('No SMS detail permission')
  await x.poll(MIN)
  for (const req of x.requests) assert.equal('detail' in req, false)
  assert.equal(x.texts()[1].form.Body, bodyFor('sms'))
  assert.equal(x.p.summary().metrics.worker_error, undefined)
})
test('consent is private to one enrollment, can be removed while delivery waits, and never follows a phone change', async (t) => {
  const x = await scenario(t, { details: true })
  const { ref } = x.accounts[0]
  await x.enroll(0)
  await x.enroll(1)
  assert.equal(x.b.profile(ref).detailed, false)
  assert.throws(() => x.b.format({ ...contact(x), confirm: false }))
  assert.throws(() => x.b.format({ ...contact(x), details: 'old' }))
  x.b.format(contact(x))
  const d = x.data(0, 'sms')
  const { grant } = services(x.b).textPermission(d)
  assert.ok(grant)
  assert.ok(!JSON.stringify(x.b.profile(ref)).includes(grant))
  assert.equal(x.b.textPermission(x.data(1, 'sms')), null)
  assert.equal((await x.b.send({ ...x.data(1, 'sms'), grant, detail: typed })).state, 'accepted')
  assert.equal(x.texts().at(-1).form.Body, bodyFor('sms'))
  x.b.format({ ref, details: false })
  assert.equal((await x.b.send({ ...d, grant, detail: typed })).state, 'accepted')
  assert.equal(x.texts().at(-1).form.Body, bodyFor('sms'))
  x.hop(2 * MIN)
  x.b.format(contact(x))
  assert.notEqual(x.b.textPermission(x.data(0, 'sms')), grant)
  await x.enroll(0, false)
  assert.equal(x.b.one('SELECT count(*) n FROM text_formats').n, 0)
  x.hop(10 * MIN)
  await x.enroll(0)
  assert.equal(x.b.profile(ref).detailed, false)
  x.b.format(contact(x))
  x.b.remove(ref)
  assert.equal(x.b.one('SELECT count(*) n FROM text_formats').n, 0)
  assert.equal(x.b.textPermission(x.data(0, 'sms')), null)
})
test('Done racing the SMS permission lookup prevents disclosure, delivery and reservation', async (t) => {
  const x = await scenario(t, { people: 1, details: true, calls: false })
  await x.enroll(0, true, detailChoice)
  const { uid } = x.accounts[0]
  const { id, version } = x.make(0, { important: false })
  const original = x.b.summary().committed
  const worker = scheduler(
    x.p,
    { status: () => ({ connected: false }) },
    {
      textPermission: async (ref, at) => {
        const result = x.b.textPermission({ ref, at })
        x.p.change(uid, { id, version, action: 'done' })
        return result
      },
      send: async () => assert.fail('stale send'),
    },
  )
  x.hop(MIN)
  await worker.tick()
  assert.equal(x.p.summary().metrics.worker_error, undefined)
  assert.equal(x.b.summary().committed, original)
  assert.equal(x.texts().length, 1)
  assert.equal(x.p.summary().active, 0)
})
test('GSM extensions and Unicode use bounded multipart reservations without splitting a note', async (t) => {
  for (const [body, parts] of [
    ['a'.repeat(160), 1],
    ['a'.repeat(161), 2],
    ['^'.repeat(80), 1],
    ['€'.repeat(81), 2],
    ['漢'.repeat(70), 1],
    ['漢'.repeat(71), 2],
    ['🌎'.repeat(35), 1],
    ['🌎'.repeat(36), 2],
    ['🌎'.repeat(67), 3],
  ])
    assert.equal(smsParts(body), parts)
  const note = '🌅'.repeat(120)
  const x = await scenario(t, {
    people: 1,
    details: true,
    calls: false,
    submit: (req, data) => {
      if (req.kind === 'sms') data.num_segments = String(smsParts(req.form.Body))
    },
  })
  await x.enroll(0, true, detailChoice)
  const before = x.b.summary().committed
  x.make(0, { note, rule: 'biweekly', when: 'in 65 seconds' })
  await x.poll(65000)
  const body = x.texts().at(-1).form.Body
  assert.ok(body.includes(note))
  assert.match(body, /12:01:05 PM EST - Every two weeks/)
  assert.equal(smsParts(body), MAX_PARTS)
  assert.equal(x.b.summary().committed - before, MAX_PARTS * 50000)
  x.hop(11000)
  await x.b.reconcile()
  const ledger = []
  await x.b.flush({ emit: async (row) => ledger.push(row) })
  assert.ok(ledger.some((row) => row.segments === MAX_PARTS))
  assert.equal(x.b.summary().stopped, false)
  const y = await scenario(t, { people: 1, details: true, calls: false, limits: { dayCents: 30 } })
  await y.enroll(0, true, detailChoice)
  y.make(0, { note })
  await y.poll(MIN)
  assert.equal(y.texts().length, 1)
  assert.equal(y.b.summary().committed, 110000)
  assert.equal(y.dms.length, 1)
})
test('no arbitrary target URLs, pasted bodies, invalid timing, or cross-channel detail injection', async (t) => {
  const now = Date.parse('2027-07-04T17:30:00Z')
  assert.match(detailedText(typed, now), /1:30 PM EDT/)
  for (const d of [
    { ...typed, note: 'a'.repeat(241) },
    { ...typed, rule: 'invalid' },
    { ...typed, body: 'fake' },
    { ...typed, src: source },
    { src: { ...source, guild: '../malicious' }, important: false },
    { src: { ...source, extra: 'url' }, important: false },
    { src: null, important: false },
  ]) {
    assert.throws(() => detailedText(d, now))
  }
  const longest = detailedText(
    {
      src: { guild: '9'.repeat(20), channel: '9'.repeat(20), message: '9'.repeat(20) },
      important: true,
    },
    now,
  )
  assert.equal(smsParts(longest), 1)
  const x = await scenario(t, { people: 1, details: true, calls: false })
  await x.enroll(0, true, detailChoice)
  const { ref } = x.accounts[0]
  assert.equal(x.b.textPermission({ ref, at: x.clock() - 3 * MIN }), null)
  assert.equal(x.b.textPermission({ ref, at: x.clock() + 2 * MIN }), null)
  assert.equal(x.b.textPermission({ ref, at: x.clock() - 1 }), null)
  const p = provider({ ...settings, smsDetailsApproved: true }, () =>
    assert.fail('Unexpected request'),
  )
  for (const kind of ['verify', 'call', 'sms'])
    await assert.rejects(
      p.submit(
        kind,
        x.accounts[0].number,
        '123456',
        kind === 'sms' ? 'sms' : 'voice',
        false,
        0,
        true,
        { detail: typed, at: now },
      ),
    )
})
test('a delivery that reports more segments than reserved stops new spend', async (t) => {
  const x = await scenario(t, {
    people: 1,
    details: true,
    submit: (req, data) => {
      if (req.kind === 'sms' && req.form.ContentRetention) data.num_segments = '2'
    },
  })
  await x.enroll(0, true, detailChoice)
  x.make(0, { note: 'Bring lunch', important: false })
  await x.poll(MIN)
  assert.equal(x.b.summary().stopped, true)
  assert.equal(x.texts().length, 2)
})

test('combined release carries six simultaneous reminders through the real private broker socket', async (t) => {
  const { mkdtempSync, rmSync } = require('node:fs')
  const { join } = require('node:path')
  const { tmpdir } = require('node:os')
  const { once } = require('node:events')
  const { rpc, phoneClient } = require('../../src/shared/rpc')
  const dir = mkdtempSync(join(tmpdir(), 'bm-'))
  const path = join(dir, 'b.sock')
  const x = await scenario(t, { people: 6, details: true, duration: 45000, persist: true })
  const granted = services(x.b)
  const service = rpc(granted)
  service.listen(path)
  await once(service, 'listening')
  try {
    const client = phoneClient(path)
    let direct = 0
    const worker = scheduler(
      x.p,
      {
        status: () => ({ connected: true }),
        dm: async () => {
          direct++
          return 'sent'
        },
      },
      client,
    )
    for (const i of x.accounts.keys()) {
      await x.enroll(i)
      if (i % 2 === 0) await client.format(contact(x, i))
      x.make(i)
    }
    const start = x.clock() + MIN
    x.hop(MIN)
    await worker.tick()
    assert.equal(direct, 6)
    assert.equal(x.texts().length, 12)
    assert.equal(x.voice().length, 1)
    for (const [i, { form }] of x.texts().slice(6).entries()) {
      assert.equal(form.From, primary)
      assert.equal(form.To, x.accounts[i].number)
      if (i % 2 === 0) {
        assert.ok(form.Body.includes('private fixture ' + i))
        assert.equal(form.ContentRetention, 'discard')
      } else assert.equal(form.Body, bodyFor('sms'))
    }
    for (let i = 0; i < 90 && x.voice().length < 6; i++) {
      x.hop(1500)
      if (x.b.voiceDue()) await x.b.reconcile()
      await worker.tick()
    }
    assert.equal(x.voice().length, 6)
    assert.deepEqual(
      x.voice().map((x) => x.form.To),
      x.accounts.map((a) => a.number),
    )
    assert.deepEqual(
      x.voice().map((x) => x.form.From),
      Array(3).fill(settings.voiceNumbers).flat(),
    )
    assert.equal(x.voice().at(-1).at - start, 91500)
    assert.ok(x.voice().every((x) => !x.form.Twiml.includes('private fixture')))
    assert.equal(x.b.summary().smsParts, 12)
    assert.equal(x.b.summary().committed, 1320000)
    assert.equal(x.p.summary().callQueue.waiting, 0)
    assert.equal(x.p.summary().metrics.worker_error, undefined)
    assert.equal(x.b.summary().stopped, false)
    assert.equal(x.texts().length, 12)
    await worker.stop()
  } finally {
    await new Promise((resolve) => service.close(resolve))
    rmSync(dir, { force: true, recursive: true })
  }
})

test('carrier pricing can arrive after delivery and update one receipt without a resend', async (t) => {
  const x = await scenario(t, { people: 1, details: true })
  const query = x.carrier.query
  let priced = false
  x.carrier.query = async (...args) => {
    const response = await query(...args)
    if (!priced) response.price = null
    return response
  }
  await x.enroll(0, true, detailChoice)
  const events = []
  const flush = () =>
    x.b.flush({
      emit: async (event) => {
        if (event.kind === 'sms') events.push(event)
      },
    })
  await flush()
  for (const delay of [11000, 30000, MIN, 3 * MIN, 8 * MIN]) {
    x.hop(delay)
    await x.b.reconcile()
    await flush()
    assert.equal(x.b.profile(x.accounts[0].ref).recent[0].status, 'delivered')
    assert.equal(events.at(-1).price, null)
  }
  priced = true
  x.hop(30 * MIN)
  await x.b.reconcile()
  await flush()
  assert.equal(events.at(-1).price, 8300)
  assert.equal(new Set(events.map((x) => x.sid)).size, 1)
  assert.equal(x.b.summary().billed, 22300)
  assert.equal(x.b.summary().smsParts, 1)
  assert.equal(x.texts().length, 1)
  assert.equal(x.b.summary().pendingExport, 0)
})

test('Notes are a separate revocable preference, never a sender authorization or a grant for links', async (t) => {
  const { NOTE_CONSENT } = require('../../src/phone/policy')
  for (const notes of [false, true]) {
    const x = await scenario(t, { people: 1, calls: false, notes })
    const ref = x.accounts[0].ref
    await x.enroll(0)
    assert.throws(() => x.b.format({ ref, details: NOTE_CONSENT, confirm: false }))
    const profile = x.b.format({ ref, details: NOTE_CONSENT, confirm: true })
    assert.equal(profile.notesRequested, true)
    assert.equal(profile.detailed, notes)
    assert.equal(profile.detailsAvailable, false)
    x.make(0, { note: 'Return library books' })
    await x.poll(MIN)
    const sms = x.texts().at(-1).form
    if (notes) {
      assert.match(sms.Body, /Return library books\nMon, Jan 4, 2027 12:01 PM EST/)
      assert.equal(sms.ContentRetention, 'discard')
    } else {
      assert.equal(sms.Body, bodyFor('sms'))
      assert.ok(!x.requests.some((r) => r.detail))
    }
    x.b.format({ ref, details: false })
    assert.equal(x.b.profile(ref).notesRequested, false)
    assert.equal(x.b.textPermission({ ref, at: x.clock() }), null)
  }
})
test('Restricted notes do not disclose a Discord link, an embedded URL or a phone number', async (t) => {
  const x = await scenario(t, { people: 3, calls: false, notes: true })
  const { NOTE_CONSENT } = require('../../src/phone/policy')
  for (const [i, note] of [
    'See message',
    'See https://example.org',
    'Call (415) 555-0123',
  ].entries()) {
    await x.enroll(i)
    x.b.format({ ref: x.accounts[i].ref, details: NOTE_CONSENT, confirm: true })
    x.p.create(x.accounts[i].uid, { note, when: 'in 1 minute' }, i === 0 ? source : null)
  }
  await x.poll(MIN)
  assert.ok(!x.requests.some((r) => r.detail))
  assert.equal(x.texts().filter((r) => r.form.Body === bodyFor('sms')).length, 3)
})

test('US and Canadian signups can choose plain notes separately from the text agreement', async (t) => {
  const { NOTE_CONSENT } = require('../../src/phone/policy')
  const x = await scenario(t, { people: 2, calls: false, notes: true, persist: true })
  const choice = { details: NOTE_CONSENT }
  await assert.rejects(x.enroll(0, true, { ...choice, confirm: false }), { status: 409 })
  await assert.rejects(x.enroll(0, true, detailChoice), { status: 409 })
  assert.equal(x.texts().length, 0)
  for (const i of [0, 1]) {
    const saved = await x.enroll(i, true, choice)
    assert.ok(saved.sms && saved.notesRequested && saved.detailed && !saved.detailsAvailable)
    assert.doesNotMatch(x.texts().at(-1).form.Body, /library books/i)
    x.make(i, { note: 'Return library books' })
  }
  x.restart()
  await x.poll(MIN)
  assert.equal(x.voice().length, 0)
  assert.equal(x.texts().length, 4)
  for (const { form } of x.texts().slice(2)) {
    assert.match(form.Body, /Return library books\nMon, Jan 4, 2027 12:01 PM EST/)
    assert.equal(form.ContentRetention, 'discard')
    assert.equal(form.From, primary)
    assert.equal(smsParts(form.Body), 1)
    assert.doesNotMatch(form.Body, /https?:|discord.com/)
  }
  await x.enroll(0, false)
  assert.equal(x.b.profile(x.accounts[0].ref).notesRequested, false)
  assert.equal(x.b.profile(x.accounts[1].ref).notesRequested, true)
})
test('no notes grant at signup before sender approval', async (t) => {
  const { NOTE_CONSENT } = require('../../src/phone/policy')
  const x = await scenario(t, { people: 1, calls: false, notes: false })
  await assert.rejects(x.enroll(0, true, { details: NOTE_CONSENT }), { status: 409 })
  assert.equal(x.b.profile(x.accounts[0].ref).sms, false)
  assert.equal(x.texts().length, 0)
})
