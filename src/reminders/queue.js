'use strict'

// Lease only the current version. After a crash a paid call is uncertain and must never be replayed.

const { SMS_ENABLED } = require('./limits')
const { DAY, MIN } = require('../shared/constants')
const { check } = require('../shared/validation')

function createQueue({ sql, clock, policy, member, inc, hit, read, project }) {
  const { one, all, run, tx } = sql
  const cutoff = (kind) => (kind === 'dm' ? DAY : kind.startsWith('again') ? 4 * MIN : 2 * MIN)
  function claimJob(canSendDM = true) {
    const now = clock()
    return tx(() => {
      run(
        "UPDATE queue SET state=CASE WHEN kind IN ('call','sms') THEN 'uncertain' ELSE 'waiting' END WHERE state='working' AND lease<?",
        now,
      )
      for (const job of all(
        "SELECT q.*,r.uid,r.next FROM queue q JOIN reminders r ON r.id=q.rid AND r.version=q.version WHERE q.state='waiting' AND q.ready<=? AND (r.next IS NULL OR r.next>?) AND (? OR q.kind IN ('sms','call')) ORDER BY q.ready,(q.kind='dm') DESC LIMIT 40",
        now,
        now,
        +canSendDM,
      )) {
        const limits = policy().limits,
          preferences = member(job.uid)
        function skip(reason) {
          run('UPDATE queue SET state=? WHERE job=?', reason, job.job)
          inc(job.kind + '_' + reason)
        }
        if (!preferences.enabled) {
          skip('paused')
          continue
        }
        if (now - job.at > cutoff(job.kind)) {
          skip('missed')
          continue
        }
        if (
          job.kind.startsWith('again') &&
          Math.min(preferences.follow, limits.repeats) < Number(job.kind.at(-1))
        ) {
          skip('off')
          continue
        }
        const phone = ['call', 'sms'].includes(job.kind)
        if ((phone && !limits.phone) || (job.kind === 'sms' && !SMS_ENABLED)) {
          skip('off')
          continue
        }
        if (!phone && job.tries === 0) {
          if (
            !hit(job.uid, 'dm', limits.dm, DAY, false) ||
            !hit(job.uid, 'dm', limits.dmburst, 10 * MIN, false)
          ) {
            skip('limit')
            continue
          }
          hit(job.uid, 'dm', limits.dm)
        }
        run(
          "UPDATE queue SET state='working',tries=tries+1,lease=? WHERE job=?",
          now + 60 * 1000,
          job.job,
        )
        return { ...job, phone, tries: job.tries + 1 }
      }
      return null
    })
  }
  // A phone lease needs a yes/no answer. Only a Discord DM needs the decrypted note.
  function isCurrent(job) {
    const lease = one(
      `SELECT reminders.next FROM queue
      JOIN reminders ON reminders.id=queue.rid AND reminders.version=queue.version
      WHERE queue.job=? AND queue.state='working' AND queue.tries=?
        AND queue.rid=? AND queue.version=? AND queue.kind=? AND reminders.uid=?`,
      job.job,
      job.tries,
      job.rid,
      job.version,
      job.kind,
      job.uid,
    )
    if (!lease || (lease.next && lease.next <= clock())) return false
    const preferences = member(job.uid)
    const limits = policy().limits
    if (!preferences.enabled || (job.phone && !limits.phone)) return false
    if (job.kind.startsWith('again'))
      return Math.min(preferences.follow, limits.repeats) >= Number(job.kind.at(-1))
    return job.kind !== 'sms' || SMS_ENABLED
  }
  function current(job) {
    if (!isCurrent(job)) return null
    if (job.phone) return true
    return project(read(job.uid, job.rid, job.version))
  }
  function finish(job, state) {
    if (!one("SELECT 1 FROM queue WHERE job=? AND tries=? AND state='working'", job.job, job.tries))
      return
    const now = clock()
    if (!job.phone && state === 'retry' && job.tries < 4 && now < job.at + cutoff(job.kind)) {
      run(
        "UPDATE queue SET state='waiting',ready=? WHERE job=?",
        now + [0, 4000, 15000, 45000][job.tries],
        job.job,
      )
      return
    }
    if (state === 'retry') state = 'failed'
    check(
      [
        'sent',
        'accepted',
        'failed',
        'uncertain',
        'blocked',
        'off',
        'limit',
        'quiet',
        'unverified',
        'paused',
        'missed',
        'expired',
      ].includes(state),
    )
    run('UPDATE queue SET state=? WHERE job=?', state, job.job)
    if (!job.phone && ['sent', 'blocked'].includes(state)) {
      run('UPDATE members SET dmState=? WHERE uid=?', state, job.uid)
      if (state === 'blocked')
        run(
          "UPDATE queue SET state='blocked' WHERE rid=? AND kind IN ('again1','again2') AND state='waiting'",
          job.rid,
        )
    }
    inc(job.kind + '_' + state)
  }
  return { claimJob, current, isCurrent, finish }
}

module.exports = { createQueue }
