'use strict'
const { randomBytes } = require('node:crypto')
const { planner } = require('../../src/reminders/planner')
const { APP } = require('../../src/shared/constants')
const { interact } = require('../../src/discord/interactions')
const { intake } = require('../../src/discord/intake')

const member = '220000000000000001',
  other = '220000000000000002'
const limits = { ai: 150, allAi: 20000, aiDayCents: 500, aiCapCents: 2500 }
const phrase = 'halfway through next Tuesday afternoon'
const answer = (at = '2027-01-05T15:00', repeat = 'once') => ({
  status: 'answer',
  times: [{ at, repeat, approximate: true }],
})
const controls = (r) => r.data.components.flatMap((row) => row.components)
const pick = (r, i = 0) => controls(r).filter((c) => c.custom_id?.startsWith('pick:'))[i]?.custom_id
const option = (r, action) =>
  controls(r).find((c) => c.custom_id?.startsWith(action + ':'))?.custom_id
function clockRig(t, adapter = async () => answer()) {
  let now = Date.parse('2026-12-30T20:52:00Z'),
    sequence = 210000000000000010n
  const key = randomBytes(32),
    p = planner(':memory:', key, () => now)
  t.after(() => p.db.close())
  const uid = p.enter(member, true)
  p.preferences(uid, { zone: 'America/Toronto' })
  p.setLimits({ rev: 1, limits: { ...p.policy().limits, ...limits } }, 'monitor')
  const calls = []
  p.timeClient = {
    suggest: async (x) => {
      calls.push(x)
      return adapter(x, p)
    },
  }
  const interaction = (type, data, who = member) => ({
    type,
    application_id: APP,
    id: String(sequence++),
    user: { id: who },
    context: 2,
    authorizing_integration_owners: { 1: who },
    data,
    channel_id: '330000000000000003',
    token: 'synthetic',
  })
  const dispatch = (...args) => interact(p, intake(interaction(...args)))
  const cmd = (opts) => ({
    type: 1,
    name: 'remind',
    options: Object.entries(opts).map(([name, value]) => ({ name, value })),
  })
  const slash = (when = phrase, opts = {}) =>
    dispatch(2, cmd({ thing: 'Private sample', when, ...opts }))
  const press = (custom_id, who) => dispatch(3, { custom_id }, who)
  const form = (custom_id, fields) =>
    dispatch(5, {
      custom_id,
      components: Object.entries(fields).map(([custom_id, value]) => ({
        type: 18,
        component: { custom_id, value },
      })),
    })
  return {
    key,
    p,
    uid,
    calls,
    dispatch,
    interaction,
    cmd,
    slash,
    press,
    form,
    advance: (ms) => (now += ms),
  }
}
module.exports = { other, clockRig, limits, phrase, answer, controls, pick, option }
