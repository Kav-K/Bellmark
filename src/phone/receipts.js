'use strict'

// Keep uncertain attempts reserved. Reconcile provider receipts and export only accounting facts.

const { proof } = require('./keypad')
const { rollingUsage } = require('./usage')
const { MAX, RESERVED, isSid } = require('./policy')
const { DAY, HOUR, MIN } = require('../shared/constants')

function createReceipts({
  sql,
  v: storage,
  clock,
  carrier,
  block,
  lines,
  texts,
  totals,
  smsEnabled,
  usSms,
}) {
  const { one, all, run, tx } = sql
  function record(job, result) {
    return tx(() => {
      const spend = one('SELECT * FROM spend WHERE job=?', job)
      if (!spend) return 'off'
      if (result.state === 'capacity') {
        const detail = one('SELECT sample FROM delivery_details WHERE job=?', job)
        if (!result.sid && !detail?.sample && lines.refused(job)) return 'line_busy'
        result = { state: 'failed', why: result.why }
      }
      const pollAt = lines.receipt(spend, result)
      texts.receipt(spend, result)
      const price =
        Number.isSafeInteger(result.price) && result.price >= 0
          ? result.price
          : (spend.price ?? null)
      let held = spend.held
      const excessParts = spend.kind === 'sms' && result.segments > Math.floor(held / RESERVED.sms)
      if (result.invalidPrice || excessParts || (price !== null && price > held)) {
        run("INSERT OR REPLACE INTO safe VALUES(1,'price review')")
        held = Math.max(held, price || 0)
      }
      // Provider prices can exclude carrier charges, taxes and opt-out traffic.
      // Keep the original conservative reservation for the lifetime cap.
      const sid = result.sid ? storage.seal('provider/' + job, result.sid) : spend.sid
      const safeStatuses = [
        'queued',
        'accepted',
        'scheduled',
        'ringing',
        'in-progress',
        'completed',
        'busy',
        'canceled',
        'no-answer',
        'sending',
        'sent',
        'delivered',
        'undelivered',
        'failed',
      ]
      if (safeStatuses.includes(result.providerStatus))
        run('UPDATE delivery_details SET status=? WHERE job=?', result.providerStatus, job)
      // Do not consume the price retry budget, or duplicate accounting
      // updates, on every interim ringing / in-progress poll.
      if (pollAt && spend.state === 'accepted' && spend.sid && !result.invalidPrice) {
        run('UPDATE spend SET next=? WHERE job=?', pollAt, job)
        return 'accepted'
      }
      // A carrier can initially say "sent" and later return an undelivered receipt.
      const needsReceipt = price === null || (result.providerStatus === 'sent' && spend.checks < 4)
      const next =
        pollAt ??
        (needsReceipt && sid && spend.checks < 9
          ? clock() +
            [10000, 25000, MIN, 3 * MIN, 8 * MIN, 30 * MIN, 2 * HOUR, 8 * HOUR, DAY][spend.checks]
          : null)
      const state = result.state || 'uncertain'
      if (result.state === 'blocked' && spend.kind !== 'sms' && spend.ph) block(spend.ph)
      run(
        'UPDATE spend SET state=?,price=?,held=?,sid=?,next=?,checks=checks+1,why=? WHERE job=?',
        state,
        price,
        held,
        next ? sid : null,
        next,
        result.why || null,
        job,
      )
      run(
        'INSERT INTO billing(job,resource,segments) VALUES (?,?,?) ON CONFLICT(job) DO UPDATE SET resource=coalesce(excluded.resource,resource),segments=coalesce(excluded.segments,segments),revision=revision+1',
        job,
        sid,
        result.segments ?? null,
      )
      return state
    })
  }
  async function flush(accounting) {
    run(
      "INSERT OR IGNORE INTO billing(job,resource) SELECT job,sid FROM spend WHERE state='uncertain'",
    )
    for (const row of all(
      'SELECT b.job,b.revision,b.resource,b.segments,s.kind,s.state,s.at,s.price FROM billing b JOIN spend s USING(job) WHERE b.reported<b.revision ORDER BY s.at LIMIT 30',
    )) {
      const sid = row.resource ? storage.open('provider/' + row.job, row.resource) : null
      await accounting.emit({
        job: row.job,
        kind: row.kind,
        state: row.state,
        sid,
        at: row.at,
        price: row.price,
        segments: row.segments,
      })
      run(
        'UPDATE billing SET reported=?,resource=CASE WHEN revision=? THEN NULL ELSE resource END WHERE job=?',
        row.revision,
        row.revision,
        row.job,
      )
    }
  }
  async function dispatch(
    job,
    kind,
    num,
    code,
    channel,
    test = false,
    slot,
    signup = false,
    content = null,
  ) {
    let result
    try {
      result = await carrier.submit(
        kind,
        num,
        code,
        channel,
        test,
        slot,
        signup,
        content,
        kind === 'call' && !test ? proof(storage, job) : undefined,
      )
    } catch {
      result = { state: 'uncertain' }
    }
    return record(job, result)
  }
  async function reconcile() {
    const now = clock()
    run('DELETE FROM codes WHERE expires<=?', now)
    run('DELETE FROM people WHERE until<=?', now)
    run('DELETE FROM consent WHERE expires<=?', now)
    run("UPDATE spend SET state='uncertain' WHERE state='reserved' AND at<?", now - 2 * MIN)
    run(
      'UPDATE spend SET ip=NULL,ref=NULL,ph=NULL WHERE at<? AND (ref IS NOT NULL OR ph IS NOT NULL OR ip IS NOT NULL) AND next IS NULL',
      now - 2 * DAY,
    )
    for (const row of all(
      'SELECT s.*,v.slot,v.busy_until FROM spend s LEFT JOIN voice_routes v USING(job) WHERE next<=? AND sid IS NOT NULL ORDER BY (v.busy_until>?) DESC,next LIMIT 10',
      now,
      now,
    )) {
      try {
        const channel =
          one('SELECT channel FROM delivery_details WHERE job=?', row.job)?.channel ||
          (row.kind === 'call' ? 'voice' : 'sms')
        const sid = storage.open('provider/' + row.job, row.sid)
        const parts = row.kind === 'sms' ? Math.floor(row.held / RESERVED.sms) : 1
        const result = await carrier.query(row.kind, sid, channel, row.slot ?? 0, parts)
        if (result.sid !== sid || !isSid(row.kind, result.sid, channel)) throw Error('No receipt')
        record(row.job, result)
      } catch {
        if (row.busy_until > clock()) {
          run('UPDATE spend SET next=? WHERE job=?', clock() + 8000, row.job)
          continue
        }
        run(
          'UPDATE spend SET checks=checks+1,next=?,sid=CASE WHEN checks>=8 THEN NULL ELSE sid END WHERE job=?',
          row.checks >= 8 ? null : now + (row.checks < 3 ? MIN : 30 * MIN),
          row.job,
        )
      }
    }
  }
  function summary() {
    return {
      ...totals(),
      usage: rollingUsage(sql, clock()),
      line: lines.status(),
      smsDetails: carrier.detailsEnabled === true,
      smsParts: one('SELECT coalesce(sum(segments),0) n FROM billing WHERE segments>0').n,
      usSms,
      smsEnabled,
      pendingExport: one('SELECT count(*) n FROM billing WHERE reported<revision').n,
      asOf: clock(),
      max: MAX,
      reservations: RESERVED,
      byKind: all(
        "SELECT kind,count(*) n,sum(held) AS held,coalesce(sum(price),0) AS billed,count(price) AS priced,sum(CASE WHEN state IN ('blocked','failed') THEN 1 ELSE 0 END) AS failed,sum(CASE WHEN state IN ('reserved','uncertain') THEN 1 ELSE 0 END) AS unknown FROM spend GROUP BY kind",
      ),
      byDay: all(
        'SELECT CAST(at/86400000 AS INTEGER) day,coalesce(sum(price),0) billed,sum(held) held,count(*) n FROM spend WHERE at>? GROUP BY day ORDER BY day DESC',
        clock() - 31 * DAY,
      ),
      verified: one('SELECT count(*) n FROM people WHERE until>?', clock()).n,
    }
  }
  return { dispatch, flush, reconcile, summary }
}

module.exports = { createReceipts }
