'use strict'

// At most one first alert per device and occurrence. Persistent app
// follow-ups have their own clock, even while the Discord gateway is down.
const { deviceAccess } = require('./devices')
const { apple } = require('./apple')
const { firebase } = require('./firebase')
const { id, vault } = require('../shared/crypto')
const { MIN, DAY } = require('../shared/constants')

function configured(credential, inc) {
  const result = {}
  for (const [name, provider] of [
    ['ios', () => apple(credential('apns-cert'), credential('apns-key'))],
    [
      'android',
      () => firebase(JSON.parse(credential('fcm-config').toString()), credential('fcm-key')),
    ],
  ]) {
    try {
      result[name] = provider()
    } catch (e) {
      if (e.code !== 'ENOENT') inc('push_config_error')
    }
  }
  return result
}

function notifications(p, key, providers) {
  const devices = deviceAccess(p, key),
    v = vault(key)
  let draining = false,
    stopping = false
  const ttl = (job) => (job.followup ? 4 * MIN : 15 * MIN)
  function populate() {
    const now = p.clock()
    p.tx(() => {
      // A lost response from a push provider might already be visible to the
      // user. A restart cannot convert it into a new send.
      for (const job of p.all(
        "SELECT j.*,d.uid FROM push_jobs j JOIN devices d ON d.id=j.device WHERE j.state='working' AND j.ready<? LIMIT 100",
        now,
      ))
        finish(job, 'uncertain')
      p.run(
        `INSERT OR IGNORE INTO push_jobs(job,source,rid,version,device,revision,at,ready,state)
     SELECT lower(hex(randomblob(16))),q.job,r.id,r.version,d.id,d.revision,q.at,q.at,'waiting'
     FROM queue q JOIN reminders r ON r.id=q.rid AND q.version=r.version
     JOIN devices d ON d.uid=r.uid
     WHERE q.kind='dm' AND q.at BETWEEN ? AND ? AND q.state NOT IN ('paused','off')
     AND d.enabledAt<=q.at AND d.expires>? AND (r.next IS NULL OR r.next>?)
     AND NOT EXISTS(SELECT 1 FROM push_jobs j WHERE j.source=q.job AND j.device=d.id)
     ORDER BY q.at,q.rowid LIMIT 250`,
        now - 15 * MIN,
        now,
        now,
        now,
      )
    })
  }
  function validDevice(d) {
    return !!p.one(
      `SELECT 1 FROM devices d JOIN members m ON m.uid=d.uid JOIN account_access a ON a.uid=m.uid
       WHERE d.id=? AND d.revision=? AND d.enabledAt IS NOT NULL AND d.expires>? AND m.installed=1 AND a.suspended=0`,
      d.id,
      d.revision,
      p.clock(),
    )
  }
  function current(job) {
    const now = p.clock()
    const record = p.one(
      `SELECT r.* FROM push_jobs j JOIN reminders r ON j.rid=r.id AND j.version=r.version
       JOIN devices d ON j.device=d.id AND j.revision=d.revision AND d.uid=r.uid
       JOIN members m ON m.uid=r.uid JOIN account_access a ON a.uid=m.uid
       WHERE j.job=? AND j.tries=? AND j.state='working' AND j.ready>?
       AND d.expires>? AND d.enabledAt<=j.at AND m.installed=1 AND m.enabled=1 AND a.suspended=0
       AND (a.changed IS NULL OR r.due>a.changed) AND (r.next IS NULL OR r.next>?) AND r.erase>?
       AND (j.followup=0 OR m.follow>0)`,
      job.job,
      job.tries,
      now,
      now,
      now,
      now,
    )
    return record && (!job.followup || p.policy().limits.repeats) ? record : null
  }
  function record(job, state) {
    p.inc('push_' + state)
    p.delivery.record({ ...job, kind: 'push' }, state)
  }
  function removeEndpoint(device, revision) {
    p.run(
      `UPDATE devices SET address=NULL,endpoint=NULL,environment=NULL,enabledAt=NULL,previews=0,revision=revision+1 WHERE id=? AND revision=?`,
      device,
      revision,
    )
  }
  function finish(job, result) {
    const now = p.clock()
    p.tx(() => {
      const item = current(job)
      const retry = ['retry', 'unavailable'].includes(result)
      const later = now + (job.tries === 1 ? 60000 : 120000)
      if (retry && job.tries < 3 && later < job.at + ttl(job) && item) {
        p.run(
          "UPDATE push_jobs SET state='waiting',ready=? WHERE job=? AND tries=? AND state='working'",
          later,
          job.job,
          job.tries,
        )
        return
      }
      const state = ['sent', 'uncertain', 'off', 'limit', 'missed'].includes(result)
        ? result
        : 'failed'
      if (
        !p.run(
          "UPDATE push_jobs SET state=? WHERE job=? AND state='working' AND tries=?",
          state,
          job.job,
          job.tries,
        ).changes
      )
        return
      record(job, state)
      if (result === 'gone') {
        removeEndpoint(job.device, job.revision)
        return
      }
      if (!item || state === 'off' || !p.policy().limits.repeats || !p.member(job.uid).follow)
        return
      const minutes = p.details(item).persistent,
        at = now + minutes * MIN
      if (!minutes || at >= item.erase || (item.next && at >= item.next)) return
      p.run(
        `INSERT INTO push_jobs(job,source,rid,version,device,revision,at,ready,state,followup)
       VALUES(?,?,?,?,?,?,?,?,'waiting',1)`,
        id(),
        job.job,
        job.rid,
        job.version,
        job.device,
        job.revision,
        at,
        at,
      )
    })
  }
  function take() {
    return p.tx(() => {
      const job = p.one(
        `SELECT j.*,d.uid FROM push_jobs j JOIN devices d ON d.id=j.device
       WHERE j.state='waiting' AND j.ready<=? ORDER BY j.ready,j.rowid LIMIT 1`,
        p.clock(),
      )
      if (!job) return null
      p.run(
        "UPDATE push_jobs SET state='working',tries=tries+1,ready=? WHERE job=?",
        p.clock() + 30000,
        job.job,
      )
      return { ...job, tries: job.tries + 1 }
    })
  }
  async function deliver(job) {
    const item = current(job)
    if (!item) return 'off'
    const left = job.at + ttl(job) - p.clock()
    if (left < 1000) return 'missed'
    const d = devices.byID(job.device)
    const provider = providers[d.platform]
    if (!provider) return 'unavailable'
    // Limit each installation without spending the Discord or carrier quota.
    const limits = p.policy().limits
    const counter = 'push/' + d.id
    if (
      job.tries === 1 &&
      (!p.hit(d.uid, counter, limits.dmburst, 10 * MIN, false) ||
        !p.hit(d.uid, counter, limits.dm, DAY))
    )
      return 'limit'
    const body = d.previews
      ? p.details(item).note
      : job.followup
        ? 'A reminder is still waiting.'
        : 'A reminder is due.'
    return provider({
      token: devices.address(d),
      environment: d.environment,
      body,
      tag: v.tag('push/' + d.id, item.id),
      seconds: Math.max(1, Math.floor(Math.min(left, (item.next ?? Infinity) - p.clock()) / 1000)),
      valid: () => !!current(job) && p.clock() < job.at + ttl(job),
    })
  }
  async function drain() {
    for (let i = 0; i < 10 && !stopping; i++) {
      const job = take()
      if (!job) return
      let state = 'uncertain'
      try {
        state = await deliver(job)
      } catch {
        p.inc('push_error')
      }
      finish(job, state)
    }
  }
  async function tick() {
    if (draining || stopping) return
    draining = true
    try {
      populate()
      await Promise.allSettled(Array.from({ length: 4 }, drain)).then((results) => {
        if (results.some((x) => x.status === 'rejected')) p.inc('push_error')
      })
    } finally {
      draining = false
    }
  }
  async function sample(d) {
    if (!validDevice(d)) return 'off'
    const provider = providers[d.platform]
    if (!provider) return 'off'
    let status
    try {
      status = await provider({
        token: devices.address(d),
        environment: d.environment,
        tag: id(),
        seconds: 120,
        body: 'Your test notification arrived. You’re all set.',
        valid: () => validDevice(d),
      })
    } catch {
      status = 'uncertain'
    }
    if (status === 'gone') removeEndpoint(d.id, d.revision)
    const state = ['sent', 'uncertain', 'off'].includes(status) ? status : 'failed'
    record({ uid: d.uid }, state)
    return state
  }
  return {
    providers,
    sample,
    tick,
    get busy() {
      return draining
    },
    stop() {
      stopping = true
    },
    close() {
      for (const send of Object.values(providers)) send.close?.()
    },
  }
}
module.exports = { notifications, configured }
