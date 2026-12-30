'use strict'

// One policy store serves both owner interfaces. The Monitor socket returns aggregates only.

const { rpc } = require('../shared/rpc')

function admin(planner, discord, phoneClient) {
  const readState = async () => {
    const phone = await phoneClient.summary().catch(() => null)
    return { ...planner.summary(), gateway: discord.status(), phone }
  }
  async function edit(body, via) {
    planner.setLimits(body, via)
    return readState()
  }
  return {
    readState,
    edit,
    monitor: rpc({ read: readState, save: (body) => edit(body, 'monitor') }),
  }
}

module.exports = { admin }
