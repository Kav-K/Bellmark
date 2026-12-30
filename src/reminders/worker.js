'use strict'

// Drain leased deliveries and sweep stale data. Check the lease again before sending.

const { setTimeout: later } = require('node:timers/promises')
function scheduler(planner, discord, phone) {
  let active = false,
    sweeping = false,
    stopping = false
  async function processNext() {
    if (stopping) return false
    const job = planner.claimJob(discord.status().connected)
    if (!job) return false
    try {
      let state = 'off'
      if (job.phone) {
        // Construct a new, minimal payload instead of forwarding a row or reminder.
        const delivery = {
          ref: planner.phoneRef(job.uid),
          job: job.job,
          kind: job.kind,
          at: job.at,
          limits: planner.policy().limits,
        }
        if (planner.isCurrent(job)) state = await phone.send(delivery)
      } else {
        const reminder = planner.current(job)
        if (reminder) state = await discord.dm(job, reminder)
      }
      planner.finish(job, state)
    } catch {
      planner.inc('worker_error')
      planner.finish(job, job.phone ? 'uncertain' : 'retry')
    }
    return true
  }
  async function tick() {
    if (active || stopping) return
    active = true
    try {
      planner.advance()
      const worker = async () => {
        for (let i = 0; i < 12; i++) if (!(await processNext())) break
      }
      await Promise.all([worker(), worker(), worker(), worker()])
    } finally {
      active = false
    }
  }
  async function sweep() {
    if (sweeping || stopping) return
    sweeping = true
    try {
      planner.clear()
      for (const { uid } of planner.all(
        'SELECT uid FROM erase_phone ORDER BY requested LIMIT 12',
      )) {
        try {
          await phone.remove(planner.phoneRef(uid))
          planner.run('DELETE FROM erase_phone WHERE uid=?', uid)
        } catch {
          planner.inc('phone_purge_error')
        }
      }
      await discord.clean()
    } finally {
      sweeping = false
    }
  }
  return {
    tick,
    sweep,
    stop: async () => {
      stopping = true
      for (let i = 0; i < 100 && (active || sweeping); i++) await later(100)
    },
  }
}

module.exports = { scheduler }
