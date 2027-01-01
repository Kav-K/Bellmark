'use strict'

// Lease only the current version. After a crash a paid call is uncertain and must never be replayed.

const { followups } = require('./persistence')
const { textAllowed } = require('./limits')
const {
  DAY,
  MIN,
  CALL_WINDOW,
  BUSY_CALL_WINDOW,
  SMS_WINDOW,
  PHONE_FRESH,
} = require('../shared/constants')
const { check } = require('../shared/validation')

function createQueue({ delivery, sql, clock, policy, member, inc, hit, read, project, details }) {
  const rearm = followups({ sql, clock, details, member, policy })
  const { one, all, run, tx } = sql
  // The broker alone knows who chose the longer line wait. It checks
  // both that choice and actual line pressure before every late dispatch.
  const paidWindow = (kind) => (kind === 'call' ? BUSY_CALL_WINDOW : SMS_WINDOW)
  const cutoff = (kind) =>
    kind === 'dm' ? DAY : kind === 'nudge' || kind.startsWith('again') ? 4 * MIN : PHONE_FRESH
  function claimJob(canSendDM = true, lane = 'all') {
    check(['all', 'dm', 'call', 'sms'].includes(lane))
    if (lane === 'dm' && !canSendDM) return null
    const now = clock()
    return tx(() => {
      for (const job of all(
        "SELECT q.*,r.uid FROM queue q JOIN reminders r ON q.rid=r.id WHERE q.state='working' AND q.lease<? AND q.kind IN ('sms','call')",
        now,
      ))
        delivery.record(job, 'uncertain')
      run(
        "UPDATE queue SET state=CASE WHEN kind IN ('call','sms') THEN 'uncertain' ELSE 'waiting' END WHERE state='working' AND lease<?",
        now,
      )
      if (lane !== 'dm') {
        // Admit the entire due cohort before choosing its head. Do not revive
        // old phone jobs first seen after a long outage.
        run(
          `INSERT OR IGNORE INTO call_wait(job,joined)
           SELECT job,? FROM queue WHERE state='waiting' AND kind IN ('call','sms') AND at BETWEEN ? AND ? AND (?='all' OR kind=?)`,
          now,
          now - PHONE_FRESH,
          now,
          lane,
          lane,
        )
      }
      // Keep the worker queries in index order. Prepare a fixed plan per
      // channel instead of sorting all future notifications for each lease.
      const selection =
        lane === 'dm'
          ? {
              filter: "AND q.kind IN ('dm','again1','again2','nudge')",
              order: "q.ready,(q.kind='dm') DESC,(q.kind='nudge'),q.rowid",
              args: [],
            }
          : lane === 'all'
            ? {
                filter: "AND (? OR q.kind IN ('sms','call'))",
                order:
                  "CASE WHEN q.kind IN ('call','sms') THEN q.at ELSE q.ready END,(q.kind='dm') DESC,(q.kind='nudge'),q.rowid",
                args: [+canSendDM],
              }
            : { filter: 'AND q.kind=?', order: 'q.at,q.rowid', args: [lane] }
      const jobs = all(
        `SELECT q.*,r.uid,r.next,w.joined,r.due AS occurrence,a.changed AS accessChanged FROM queue q
         JOIN reminders r ON r.id=q.rid AND r.version=q.version
         JOIN account_access a ON a.uid=r.uid
         LEFT JOIN call_wait w ON w.job=q.job
         WHERE q.state='waiting' AND q.at<=? AND (r.next IS NULL OR r.next>?)
           AND (q.ready<=? OR q.kind='call')
           AND NOT EXISTS(SELECT 1 FROM recipient_wait d WHERE d.job=q.job AND d.until>?)
           ${selection.filter}
         ORDER BY ${selection.order} LIMIT 40`,
        now,
        now,
        now,
        now,
        ...selection.args,
      )
      let held = false
      for (const job of jobs) {
        // A deferred head keeps its place. Other channels are independent.
        if (job.kind === 'call' && (held || job.ready > now)) {
          held = true
          continue
        }
        const limits = policy().limits,
          preferences = member(job.uid)
        function skip(reason) {
          run('UPDATE queue SET state=? WHERE job=?', reason, job.job)
          inc(job.kind + '_' + reason)
          delivery.record(job, reason)
          rearm(job, reason)
        }
        // Even after a long outage, never replay a suspended occurrence.
        if (
          !preferences.enabled ||
          (job.accessChanged != null && job.occurrence <= job.accessChanged)
        ) {
          skip('paused')
          continue
        }
        const window = job.joined != null ? paidWindow(job.kind) : cutoff(job.kind)
        if (now - job.at > window) {
          skip('missed')
          continue
        }
        if (job.kind === 'nudge' && (!preferences.follow || !limits.repeats)) {
          skip('off')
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
        if ((phone && !limits.phone) || (job.kind === 'sms' && !textAllowed(limits))) {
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
        AND queue.rid=? AND queue.version=? AND queue.kind=? AND reminders.uid=? AND queue.lease>?`,
      job.job,
      job.tries,
      job.rid,
      job.version,
      job.kind,
      job.uid,
      clock(),
    )
    if (!lease || (lease.next && lease.next <= clock())) return false
    const preferences = member(job.uid)
    const limits = policy().limits
    if (!preferences.enabled || (job.phone && !limits.phone)) return false
    if (job.kind === 'nudge') return !!(preferences.follow && limits.repeats)
    if (job.kind.startsWith('again'))
      return Math.min(preferences.follow, limits.repeats) >= Number(job.kind.at(-1))
    if (job.phone && clock() - job.at > paidWindow(job.kind)) return false
    return job.kind !== 'sms' || textAllowed(limits)
  }
  function current(job) {
    if (!isCurrent(job)) return null
    if (job.phone) return true
    return project(read(job.uid, job.rid, job.version))
  }
  function finish(job, state) {
    return tx(() => finishLease(job, state))
  }
  function finishLease(job, state) {
    if (!one("SELECT 1 FROM queue WHERE job=? AND tries=? AND state='working'", job.job, job.tries))
      return
    const now = clock()
    // Only the broker can defer an unsent job for this recipient. The
    // original deadline stays fixed across restarts and repeated deferrals.
    if (job.phone && Number.isSafeInteger(state?.retryAt)) {
      const until = Math.max(state.retryAt, now + 1)
      // Extra time on a busy line never stretches an individual quota.
      if (until <= job.at + (job.kind === 'call' ? CALL_WINDOW : SMS_WINDOW)) {
        tx(() => {
          run('INSERT OR REPLACE INTO recipient_wait(job,until) VALUES (?,?)', job.job, until)
          run("UPDATE queue SET state='waiting',ready=?,lease=NULL WHERE job=?", until, job.job)
          inc(job.kind + '_spaced')
        })
        return
      }
      state = 'limit'
    }
    // This response is exclusive to a rolled-back reservation or an
    // explicit carrier refusal before a call was created. Never replay a
    // timeout, a lost RPC response or a call the recipient did not answer.
    if (job.kind === 'call' && state === 'line_busy') {
      if (now < job.at + BUSY_CALL_WINDOW) {
        run(
          "UPDATE queue SET state='waiting',ready=?,lease=NULL WHERE job=?",
          Math.min(now + 1500, job.at + BUSY_CALL_WINDOW),
          job.job,
        )
        if (job.tries === 1) inc('call_waiting')
        return
      }
      state = 'missed'
    }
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
          "UPDATE queue SET state='blocked' WHERE rid=? AND kind IN ('again1','again2','nudge') AND state='waiting'",
          job.rid,
        )
    }
    delivery.record(job, state)
    inc(job.kind + '_' + state)
    rearm(job, state)
  }
  return { claimJob, current, isCurrent, finish }
}

module.exports = { createQueue }
