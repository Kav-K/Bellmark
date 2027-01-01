'use strict'

// Drain leased deliveries and sweep stale data. Check the lease again before sending.

const { setTimeout: later } = require('node:timers/promises')
const { plainNote } = require('../phone/content')
const { mornings } = require('./briefing')
function scheduler(planner, discord, phone) {
  const active = new Set()
  let sweeping = false,
    stopping = false
  async function processNext(lane) {
    if (stopping) return false
    const job = planner.claimJob(discord.status().connected, lane)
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
        // Discreet alerts and calls never open or forward the reminder.
        // Re-check the lease after the broker round trip. Do not send a
        // stale note if the owner pressed Done or edited it in the meantime.
        if (job.kind === 'sms' && phone.textPermission && planner.isCurrent(job)) {
          const grant = await phone.textPermission(delivery.ref, job.at)
          if (grant && planner.isCurrent(job)) {
            const reminder = planner.read(job.uid, job.rid, job.version)
            const { src, note } = planner.details(reminder)
            const important = !!reminder.important
            const detail = src
              ? { src, important }
              : { note, important, zone: reminder.zone, rule: reminder.rule }
            if (!grant.notesOnly || plainNote(detail)) {
              delivery.grant = grant.notesOnly ? grant.grant : grant
              delivery.detail = detail
            }
          }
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
  async function drain(lane, workers) {
    if (active.has(lane)) return
    active.add(lane)
    const worker = async () => {
      for (let i = 0; i < 12; i++) if (!(await processNext(lane))) break
    }
    try {
      await Promise.all(Array.from({ length: workers }, worker))
    } finally {
      active.delete(lane)
    }
  }
  // Briefings share Discord’s REST limits. Never make the morning cohort wait
  // on receipt cleanup, a carrier response or a slow second briefing worker.
  async function brief(lane) {
    if (stopping || active.has(lane)) return
    active.add(lane)
    try {
      await mornings(planner, discord, () => !stopping)
    } finally {
      active.delete(lane)
    }
  }
  async function tick() {
    if (stopping) return
    planner.advance()
    // Keep one FIFO dispatcher per paid channel. The broker owns call
    // capacity, so a call can be ringing while another line starts.
    await Promise.all([
      planner.mobilePush?.tick().catch(() => planner.inc('push_error')),
      drain('dm', 4),
      drain('call', 1),
      drain('sms', 1),
      brief('morning-a'),
      brief('morning-b'),
    ])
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
      try {
        await planner.delivery.sync(phone)
      } catch {
        planner.inc('delivery_receipt_error')
      }
      if (discord.status().connected) await discord.clean()
    } finally {
      sweeping = false
    }
  }
  return {
    tick,
    sweep,
    stop: async () => {
      stopping = true
      planner.mobilePush?.stop()
      for (let i = 0; i < 145 && (active.size || sweeping || planner.mobilePush?.busy); i++)
        await later(100)
      planner.mobilePush?.close()
    },
  }
}

module.exports = { scheduler }
