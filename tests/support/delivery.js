'use strict'

// Full scheduler, broker, template and Twilio adapter. Only the HTTP
// transport and clock are simulated. All phone fixtures use reserved 555s.
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { phoneStore } = require('../../src/phone/store')
const { provider } = require('../../src/phone/twilio')
const { TEXT_CONSENT } = require('../../src/phone/policy')
const { planner } = require('../../src/reminders/planner')
const { deliveryResult } = require('../../src/shared/rpc')
const { scheduler } = require('../../src/reminders/worker')
const { id } = require('../../src/shared/crypto')
const { MIN } = require('../../src/shared/constants')

const primary = '+12125550100',
  secondary = '+12125550101'
const zone = 'America/Toronto'
const settings = {
  account: 'AC' + 'a'.repeat(32),
  voiceKey: 'SK' + 'b'.repeat(32),
  voiceSecret: 'test-only-voice-key',
  smsKey: 'SK' + 'c'.repeat(32),
  smsSecret: 'test-only-messaging',
  from: primary,
  service: 'MG' + 'd'.repeat(32),
  voiceNumbers: [primary, secondary],
  smsEnabled: true,
  usSmsApproved: true,
}

async function scenario(
  t,
  {
    people = 2,
    lines = 2,
    duration = 18000,
    persist = false,
    at = '2027-01-04T17:00:00Z',
    limits = {},
    calls = true,
    details = false,
    notes = false,
    cohort = people,
    submit,
  } = {},
) {
  const dir = persist ? mkdtempSync(join(tmpdir(), 'bellmark-fixture-')) : null
  const file = (name) => (dir ? join(dir, name) : ':memory:')
  const phoneKey = randomBytes(32),
    scheduleKey = randomBytes(32)
  const start = Date.parse(at)
  const rolloutDays = Math.floor((people - 1) / cohort)
  let now = start - people * 1500 - rolloutDays * 24 * 60 * MIN,
    seq = 0,
    otp
  const clock = () => now
  const posts = [],
    dms = [],
    requests = [],
    receipts = new Map(),
    errors = [],
    accounts = []
  const response = (body) => ({ ok: true, status: 201, json: async () => body })
  async function mock(url, options) {
    const fromVoice = url.includes('/Calls')
    if (options.method === 'GET') {
      const sid = url.split('/').at(-1).split('.')[0]
      const { data, time } = receipts.get(sid)
      const active = now - time < duration
      const state = fromVoice ? (active ? 'in-progress' : 'completed') : 'delivered'
      return response({
        ...data,
        status: state,
        price: active && fromVoice ? null : fromVoice ? '-0.014' : '-0.0083',
      })
    }
    const form = Object.fromEntries(options.body)
    const kind = fromVoice ? (form.Twiml.includes('verification') ? 'verify' : 'call') : 'sms'
    const req = { at: now, kind, form }
    posts.push(req)
    const sid = (fromVoice ? 'CA' : 'SM') + String(++seq).padStart(32, '0')
    const data = {
      from: form.From,
      to: form.To,
      direction: 'outbound-api',
      account_sid: settings.account,
      status: kind === 'verify' ? 'completed' : 'queued',
      sid,
      price_unit: 'USD',
      price: kind === 'verify' ? '-0.014' : null,
      num_segments: fromVoice ? undefined : '1',
      messaging_service_sid: form.MessagingServiceSid,
    }
    if (kind !== 'verify' && submit) {
      const custom = await submit(req, data, posts)
      if (custom) return custom
    }
    receipts.set(sid, { data, time: now })
    return response(data)
  }
  const adapter = provider(
    {
      ...settings,
      smsDetailsApproved: details,
      smsNotesApproved: notes,
      voiceNumbers: settings.voiceNumbers.slice(0, lines),
    },
    mock,
  )
  const carrier = {
    ...adapter,
    submit(...args) {
      if (args[0] === 'verify') otp = args[2]
      return adapter.submit(...args)
    },
  }
  const ctx = {
    clock,
    posts,
    dms,
    requests,
    accounts,
    receipts,
    errors,
    carrier,
    hop: (ms) => (now += ms),
    voice: () => posts.filter((p) => p.kind === 'call'),
    texts: () => posts.filter((p) => p.kind === 'sms'),
    poll: async (ms = 1500) => {
      now += ms
      if (ctx.b.voiceDue()) await ctx.b.reconcile()
      await ctx.worker.tick()
    },
    allow: (i, enabled = true) =>
      ctx.b.consent(accounts[i].ref, { zone, calls: enabled, confirm: true }),
    enroll: (i, enabled = true, extra = {}) =>
      ctx.b.texts({
        ref: accounts[i].ref,
        zone,
        policy: TEXT_CONSENT,
        limits: ctx.p.policy().limits,
        enabled,
        confirm: true,
        ...extra,
      }),
    make: (i, extra = {}) =>
      ctx.p.create(accounts[i].uid, {
        note: 'private fixture ' + i,
        important: true,
        escalate: false,
        when: 'in 1 minute',
        ...extra,
      }),
    data: (i, kind = 'call') => ({
      kind,
      ref: accounts[i].ref,
      job: id(),
      at: now,
      limits: ctx.p.policy().limits,
    }),
    open() {
      ctx.p = planner(file('plan.db'), scheduleKey, clock)
      ctx.b = phoneStore(file('phone.db'), phoneKey, carrier, clock)
      ctx.worker = scheduler(
        ctx.p,
        {
          status: () => ({ connected: true }),
          dm: async (job) => {
            dms.push({ uid: job.uid, at: now })
            return 'sent'
          },
        },
        {
          textPermission: async (ref, at) => ctx.b.textPermission({ ref, at }),
          send: async (d) => {
            requests.push(d)
            try {
              return deliveryResult(await ctx.b.send(d))
            } catch (e) {
              errors.push(e)
              throw e
            }
          },
        },
      )
    },
    close() {
      ctx.p.db.close()
      ctx.b.db.close()
    },
    restart() {
      assert.ok(dir)
      ctx.close()
      ctx.open()
    },
  }
  ctx.open()
  t.after(() => {
    ctx.close()
    if (dir) rmSync(dir, { recursive: true, force: true })
    assert.deepEqual(errors, [])
  })
  ctx.p.setLimits(
    { rev: 1, limits: { ...ctx.p.policy().limits, call: 3, sms: 3, allSms: 12, ...limits } },
    'monitor',
  )
  for (let i = 0; i < people; i++) {
    if (i && i % cohort === 0) now += 24 * 60 * MIN
    const uid = ctx.p.enter(String(210000000000000000n + BigInt(i)), true)
    ctx.p.preferences(uid, { zone, callDelay: 0 })
    const ref = ctx.p.phoneRef(uid),
      number = (i % 2 ? '+1416555' : '+1206555') + String(110 + i).padStart(4, '0')
    accounts.push({ uid, ref, number })
    await ctx.b.request({ ref, number, ip: id(32), confirm: true, limits: ctx.p.policy().limits })
    ctx.b.verify({ ref, code: otp, zone })
    if (calls) ctx.allow(i)
    now += 1500
  }
  assert.equal(now, start)
  return ctx
}
module.exports = { scenario, primary, secondary, settings, zone, MIN }
