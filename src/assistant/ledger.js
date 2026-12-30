'use strict'

// This process cannot read the account, reminder or phone databases.
// Management receives only the approved projection of the active list.
// The only durable state is a financial receipt. No input or output text,
// location, user key, OpenAI resource ID or request body is persisted.
const { randomUUID } = require('node:crypto')
const { database } = require('../shared/sqlite')
const { DAY, MIN } = require('../shared/constants')
const { dict, check } = require('../shared/validation')
const { enabled, AI_FIELDS, MODEL, HOLD, CENT } = require('./policy')
const management = require('./management')
const { prompt } = require('./request')

function ledger(file, provider, accounting, clock = Date.now) {
  const { db, one, run, all, tx } = database(file)
  db.exec(
    'CREATE TABLE IF NOT EXISTS attempts(id TEXT PRIMARY KEY,at INTEGER NOT NULL,state TEXT NOT NULL,held INTEGER NOT NULL,cost INTEGER,input INTEGER,cached INTEGER,output INTEGER,elapsed INTEGER,exported INTEGER NOT NULL DEFAULT 0);CREATE INDEX IF NOT EXISTS time_usage ON attempts(at);CREATE INDEX IF NOT EXISTS export_due ON attempts(exported,state);',
  )
  if (!all('PRAGMA table_info(attempts)').some((c) => c.name === 'operation'))
    db.exec("ALTER TABLE attempts ADD COLUMN operation TEXT NOT NULL DEFAULT 'time.parse'")
  // The gateway is a single process. After an interrupted request, retain
  // its full reservation. Never repeat a paid call to recover an answer.
  run("UPDATE attempts SET state='unknown' WHERE state='running'")
  let flushing,
    active = 0,
    blockedUntil = 0
  function stats() {
    const day = clock() - DAY
    const sum = one(
      "SELECT count(*) requests, coalesce(sum(held),0) committed, coalesce(sum(cost),0) charged, coalesce(sum(input),0) input, coalesce(sum(cached),0) cached, coalesce(sum(output),0) output, coalesce(sum(state='running'),0) running, coalesce(sum(state='unknown'),0) unknown,coalesce(sum(state='review'),0) review,coalesce(sum(exported=0),0) pending FROM attempts",
    )
    const today = one(
      "SELECT count(*) recent,coalesce(sum(held),0) day,coalesce(sum(cost),0) dayCharged,coalesce(sum(state='answer'),0) answered,coalesce(sum(state NOT IN ('answer','empty','running')),0) issues FROM attempts WHERE at>?",
      day,
    )
    return {
      ...sum,
      ...today,
      model: MODEL,
      management: one(
        "SELECT count(*) requests,coalesce(sum(cost),0) charged,coalesce(sum(held),0) committed FROM attempts WHERE operation='reminder.manage'",
      ),
      asOf: clock(),
      reserve: HOLD,
      cooling: clock() < blockedUntil,
    }
  }
  function hold(limits, reserve, operation) {
    dict(limits, Object.keys(AI_FIELDS))
    for (const [key, [, min, max]] of Object.entries(AI_FIELDS))
      check(Number.isSafeInteger(limits[key]) && limits[key] >= min && limits[key] <= max)
    return tx(() => {
      const s = stats(),
        at = clock(),
        id = randomUUID()
      check(
        enabled(limits) && !s.review && s.pending < 60 && !s.cooling,
        'Time suggestions are temporarily unavailable.',
        503,
      )
      check(
        s.recent < limits.allAi &&
          s.committed + reserve <= limits.aiCapCents * CENT &&
          s.day + reserve <= limits.aiDayCents * CENT,
        'The time suggestion budget is fully reserved. You can still pick a date.',
        429,
      )
      check(
        active < 12 && one('SELECT count(*) n FROM attempts WHERE at>?', at - MIN).n < 240,
        'Time suggestions are busy. Try again shortly.',
        429,
      )
      run(
        "INSERT INTO attempts(id,at,state,held,operation) VALUES(?,?,'running',?,?)",
        id,
        at,
        reserve,
        operation,
      )
      return { id, at }
    })
  }
  async function flushBatch() {
    for (const row of all(
      "SELECT * FROM attempts WHERE exported=0 AND state!='running' ORDER BY at LIMIT 60",
    )) {
      await accounting.emit(row)
      run('UPDATE attempts SET exported=1 WHERE id=?', row.id)
    }
  }
  function flush() {
    return (flushing ??= flushBatch().finally(() => {
      flushing = null
    }))
  }
  async function complete(data, manage) {
    dict(data, ['limits', manage ? 'session' : 'time'])
    const body = manage ? management.managementBody(data.session) : prompt(data.time)
    const reserve = manage ? management.HOLD : HOLD
    const { id, at } = hold(data.limits, reserve, manage ? 'reminder.manage' : 'time.parse')
    active++
    let result
    try {
      result = await provider(body)
    } catch {
      result = { failure: 'unknown' }
    } finally {
      active--
    }
    const { receipt: r, times = [], failure } = result
    const safe = r && Number.isSafeInteger(r.cost) && r.cost >= 0
    const state = safe
      ? r.cost > reserve
        ? 'review'
        : result.finished
          ? (manage ? !!result.plan : times.length)
            ? 'answer'
            : 'empty'
          : 'incomplete'
      : failure && ['busy', 'access', 'request'].includes(failure)
        ? 'rejected'
        : 'unknown'
    // A request explicitly refused before inference consumed no token budget.
    // Ambiguous failures keep the maximum hold and have no price.
    const settled = safe ? r.cost : state === 'rejected' ? 0 : null
    run(
      'UPDATE attempts SET state=?,held=?,cost=?,input=?,cached=?,output=?,elapsed=? WHERE id=?',
      state,
      settled ?? reserve,
      settled,
      r?.input ?? null,
      r?.cached ?? null,
      r?.output ?? null,
      Math.max(0, clock() - at),
      id,
    )
    if (failure)
      blockedUntil =
        clock() +
        (failure === 'busy' ? 15000 : failure === 'access' || failure === 'request' ? MIN : 3000)
    void flush().catch(() => {})
    if (manage) return { status: state, plan: state === 'answer' ? result.plan : null }
    return {
      times: state === 'answer' ? times : [],
      status: state === 'answer' || state === 'empty' ? state : 'unavailable',
    }
  }
  return {
    stats,
    suggest: (data) => complete(data, false),
    manage: (data) => complete(data, true),
    flush,
    close: () => db.close(),
  }
}
module.exports = { ledger }
