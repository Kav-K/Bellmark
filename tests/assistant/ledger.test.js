'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { DAY, MIN } = require('../../src/shared/constants')
const { ledger } = require('../../src/assistant/ledger')
const { event } = require('../../src/assistant/billing')
const { timeCapacity } = require('../../src/assistant/summary')
const { HOLD, MODEL, CENT, PRICE, MAX_OUTPUT } = require('../../src/assistant/policy')
const { meter, extract, prompt, openAI } = require('../../src/assistant/request')
const { limits, answer, phrase } = require('../support/time')

const time = { phrase, clock: 'Wed 2026-12-30 15:52:00' }
const complete = {
  model: MODEL,
  status: 'completed',
  service_tier: 'default',
  usage: { input_tokens: 702, output_tokens: 100, input_tokens_details: { cached_tokens: 200 } },
  output: [
    {
      type: 'message',
      role: 'assistant',
      content: [
        {
          type: 'output_text',
          text: JSON.stringify({ times: [{ at: '15:00', repeat: 'once', approximate: true }] }),
        },
      ],
    },
  ],
}
const receipt = { input: 702, cached: 200, output: 100, cost: 502 * 200 + 200 * 20 + 100 * 1250 }
const provider = async () => ({ receipt, times: answer().times, finished: true })
function fixture(t, request = provider, exportTo) {
  let now = Date.parse('2026-12-30T20:52:00Z')
  const events = []
  const service = ledger(
    ':memory:',
    request,
    {
      emit: async (row) => {
        if (exportTo) await exportTo(row)
        events.push(row)
      },
    },
    () => now,
  )
  t.after(async () => {
    await service.flush()
    service.close()
  })
  return {
    service,
    events,
    suggest: (change = {}, info = time) =>
      service.suggest({ time: info, limits: { ...limits, ...change } }),
    advance: (ms) => (now += ms),
  }
}
test('the bounded responses request contains only the phrase and local calendar facts', async () => {
  const raw = prompt(time)
  const body = JSON.parse(raw),
    data = JSON.parse(body.input)
  assert.equal(data.targetDate, '2027-01-05')
  assert.equal(data.time, phrase)
  assert.deepEqual(Object.keys(data).sort(), ['local', 'targetDate', 'time', 'week'])
  assert.equal(body.model, MODEL)
  assert.equal(body.store, false)
  assert.equal(body.max_output_tokens, MAX_OUTPUT)
  assert.equal(body.text.format.strict, true)
  assert.ok(!body.tools && !body.previous_response_id && !body.metadata)
  assert.ok(Buffer.byteLength(raw) < 5500)
  assert.ok(HOLD > (5500 + 512) * PRICE.input + MAX_OUTPUT * PRICE.output)
  assert.throws(() => prompt({ ...time, uid: 'do-not-send' }))
  assert.throws(() => prompt({ ...time, note: 'do-not-send' }))
  const send = openAI('a'.repeat(30), async (url, options) => {
    assert.equal(url, 'https://api.openai.com/v1/responses')
    assert.equal(options.redirect, 'error')
    assert.equal(options.body, raw)
    return new Response(JSON.stringify(complete))
  })
  const r = await send(raw)
  assert.deepEqual(r.receipt, receipt)
  assert.equal(r.times[0].at, '2027-01-05T15:00')
  assert.ok(r.finished)
})
test('a refusal, wrong model, unexpected fields, or unsupported output cannot execute anything', () => {
  for (const patch of [
    { status: 'incomplete' },
    { model: 'other' },
    { output: [{ type: 'tool_call' }] },
    { output: [] },
  ]) {
    assert.deepEqual(extract({ ...complete, ...patch }), [])
  }
  for (const data of [
    { times: [], note: 'x' },
    { times: answer().times.map((x) => ({ ...x, phone: true })) },
    { times: [{ at: 'tomorrow', repeat: 'hourly', approximate: false }] },
  ]) {
    const bad = structuredClone(complete)
    bad.output[0].content[0].text = JSON.stringify(data)
    assert.deepEqual(extract(bad), [])
  }
  for (const patch of [
    { service_tier: 'priority' },
    { model: 'other' },
    { usage: { input_tokens: 1, output_tokens: -1 } },
    { usage: { input_tokens: 3, output_tokens: 1, input_tokens_details: { cached_tokens: 4 } } },
  ]) {
    assert.equal(meter({ ...complete, ...patch }), null)
  }
})
test('all private controls have hard bounds and no malformed request reaches the provider', async (t) => {
  let n = 0
  const { suggest, service } = fixture(t, async () => {
    n++
    return provider()
  })
  for (const patch of [
    { ai: 0 },
    { allAi: 0 },
    { ai: 501 },
    { allAi: 50001 },
    { aiCapCents: 5001 },
    { aiDayCents: 1001 },
    { aiDayCents: -1 },
    { aiDayCents: 1.3 },
    { phone: 1 },
  ])
    await assert.rejects(suggest(patch))
  await assert.rejects(suggest({}, { ...time, username: 'someone' }))
  assert.equal(n, 0)
  assert.equal(service.stats().committed, 0)
})
test('concurrent requests reserve before the network and cannot overshoot the rolling or total cap', async (t) => {
  let release
  const gate = new Promise((r) => (release = r))
  const { service, advance, suggest } = fixture(t, async () => {
    await gate
    return { receipt: { ...receipt, cost: HOLD }, times: [], finished: true }
  })
  const tight = { aiDayCents: 1, aiCapCents: 2 }
  const count = Math.floor(CENT / HOLD)
  const attempts = Array.from({ length: count }, () => suggest(tight))
  assert.equal(service.stats().committed, count * HOLD)
  await assert.rejects(suggest(tight), (e) => e.status === 429)
  assert.equal(service.stats().running, count)
  release()
  await Promise.all(attempts)
  await assert.rejects(suggest(tight))
  advance(DAY + 1)
  for (let i = 0; i < count; i++) await suggest(tight)
  await assert.rejects(suggest(tight))
  advance(DAY + 1)
  await suggest(tight)
  await assert.rejects(suggest(tight))
  assert.ok(service.stats().committed <= 2 * CENT)
})
test('metered token costs and uncertain outcomes export as anonymous accounting events with safe retries', async (t) => {
  let ok = false
  const { service, suggest, events } = fixture(t, provider, async () => {
    if (!ok) throw Error('offline')
  })
  const result = await suggest()
  assert.equal(result.status, 'answer')
  await service.flush().catch(() => {})
  assert.equal(service.stats().pending, 1)
  ok = true
  await Promise.all([service.flush(), service.flush()])
  assert.equal(service.stats().charged, receipt.cost)
  assert.equal(service.stats().committed, receipt.cost)
  assert.equal(service.stats().pending, 0)
  assert.equal(events.length, 1)
  const payload = event(events[0], (body, metadata) => ({ body, metadata }))
  assert.equal(payload.body.usage.input_tokens_details.cached_tokens, 200)
  assert.equal(payload.metadata.cost_usd, receipt.cost / 1e9)
  assert.equal(payload.metadata.service, 'bellmark-ai')
  assert.equal(payload.metadata.operation, 'time.parse')
  assert.ok(!JSON.stringify([payload, events, service.stats()]).includes(phrase))
  assert.ok(!JSON.stringify(events).includes('2027-01-05'))
})
test('an ambiguous timeout is held, a provider refusal releases, and price drift stops new work', async (t) => {
  let result
  const { service, suggest, advance } = fixture(t, async () => {
    if (!result) throw Error()
    return result
  })
  assert.equal((await suggest()).status, 'unavailable')
  assert.equal(service.stats().unknown, 1)
  assert.equal(service.stats().committed, HOLD)
  await assert.rejects(suggest())
  advance(MIN)
  result = { failure: 'busy' }
  await suggest()
  assert.equal(service.stats().committed, HOLD)
  advance(MIN)
  result = { receipt: { ...receipt, cost: HOLD + 1 }, times: [], finished: true }
  await suggest()
  assert.equal(service.stats().review, 1)
  await assert.rejects(suggest())
})
test('a restart preserves both the original reservation and the unexported attempt', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bellmark-attempt-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const file = join(dir, 'usage.db'),
    events = [],
    sink = { emit: async (row) => events.push(row) }
  const interrupted = ledger(file, () => new Promise(() => {}), sink)
  void interrupted.suggest({ time, limits })
  assert.equal(interrupted.stats().running, 1)
  interrupted.close()
  const after = ledger(file, provider, sink)
  assert.equal(after.stats().unknown, 1)
  assert.equal(after.stats().committed, HOLD)
  await after.flush()
  assert.equal(events.length, 1)
  assert.equal(events[0].state, 'unknown')
  assert.equal(events[0].cost, null)
  after.close()
})
test('personal and global warnings account for the last hold and missing service independently', () => {
  assert.equal(timeCapacity(limits, null, 0).alerts[0].key, 'timeService')
  assert.equal(timeCapacity({ ...limits, ai: 0 }, null, 0).alerts.length, 0)
  const usage = {
    day: 375 * CENT,
    committed: 2500 * CENT - HOLD + 1,
    recent: 18000,
    unknown: 0,
    pending: 0,
    running: 0,
  }
  const { alerts, rows } = timeCapacity(limits, usage, 113)
  assert.equal(alerts.length, 4)
  assert.deepEqual(
    rows.map((r) => r.level),
    ['warn', 'full', 'critical', 'warn'],
  )
  assert.equal(rows[0].reading, '$3.75 of $5.00')
})

test('Astra charges the shared cap, reports a separate operation and excludes private inputs from receipts', async (t) => {
  const m = require('../../src/assistant/management')
  const session = {
    clock: time.clock,
    turns: ['Move sample'],
    rows: [{ note: 'Private sample', due: '2027-01-01T09:00', repeat: 'daily', important: true }],
  }
  const response = {
    ...complete,
    model: m.MODEL,
    usage: {
      input_tokens: 900,
      output_tokens: 115,
      input_tokens_details: { cached_tokens: 100, cache_write_tokens: 60 },
    },
  }
  const cost = 740 * 8000 + 100 * 400 + 60 * 10000 + 115 * 40000
  const metered = meter(response, true)
  assert.equal(metered.cost, cost)
  assert.equal(meter(response), null)
  const { service, events, suggest } = fixture(t, async (raw) =>
    JSON.parse(raw).model === m.MODEL
      ? { receipt: metered, plan: { question: 'Which sample?', actions: [] }, finished: true }
      : provider(),
  )
  await assert.rejects(service.manage({ session, limits: { ...limits, aiDayCents: 34 } }))
  const r = await service.manage({ session, limits })
  assert.equal(r.plan.question, 'Which sample?')
  await service.flush()
  assert.equal(events[0].operation, 'reminder.manage')
  assert.equal(event(events[0], (_, fields) => fields).model, m.MODEL)
  assert.doesNotMatch(JSON.stringify(events), /sample|Private/)
  await suggest()
  assert.equal(service.stats().charged, cost + receipt.cost)
  assert.deepEqual(
    { ...service.stats().management },
    { requests: 1, charged: cost, committed: cost },
  )
  await assert.rejects(service.manage({ session, limits: { ...limits, aiCapCents: 35 } }))
})
