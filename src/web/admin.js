'use strict'

// One policy store serves both owner interfaces. Only the dedicated users action resolves names.

const { directory } = require('./directory')
const { capacity } = require('./capacity')
const { rpc } = require('../shared/rpc')

// Monitor can roll out independently from the bot. Its previous native
// adapter pins these input ranges. Preserve that contract while it can
// represent the saved values and advertise the wider controls separately.
// Never round, hide or clamp the actual policy in either direction.
function monitorState(state) {
  const previous = {
    verify: 3,
    call: 3,
    allCall: 25,
    sms: 10,
    allSms: 80,
    dayCents: 1000,
    capCents: 1000,
  }
  const spec = { ...state.spec }
  for (const [key, max] of Object.entries(previous)) {
    if (state.limits[key] > max) return state
    spec[key] = [...spec[key]]
    spec[key][2] = max
  }
  return { ...state, spec, expandedSpec: state.spec }
}
function admin(planner, discord, phoneClient) {
  const users = directory(planner, discord, phoneClient)
  const readState = async () => {
    const [phone, assistant] = await Promise.all([
      phoneClient.summary().catch(() => null),
      planner.timeClient?.summary().catch(() => null),
    ])
    const state = {
      ...planner.summary(),
      delivery: planner.delivery.summary(),
      push: planner.mobilePush?.health?.(),
      gateway: discord.status(),
      phone,
      assistant,
    }
    return { ...state, capacity: capacity(state) }
  }
  async function edit(body, via) {
    planner.setLimits(body, via)
    return readState()
  }
  return {
    readState,
    edit,
    users,
    monitor: rpc({
      users: (body) => users(body, 'monitor'),
      read: async () => monitorState(await readState()),
      save: async (body) => monitorState(await edit(body, 'monitor')),
    }),
  }
}

module.exports = { admin, monitorState }
