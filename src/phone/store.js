'use strict'

const { createBudget } = require('./budget')
const { createContacts } = require('./contacts')
const { createDelivery } = require('./delivery')
const { createReceipts } = require('./receipts')
const { createVerification } = require('./verification')
const { vault } = require('../shared/crypto')
const { database } = require('../shared/sqlite')

// A separate Unix-socket service. No Discord credentials, content, message links,
// or Discord IDs are accepted. Only fixed verification and reminder templates.
const schema = require('node:fs').readFileSync(
  require('node:path').join(__dirname, 'schema.sql'),
  'utf8',
)
function phoneStore(file, key, carrier, clock = Date.now) {
  const sql = database(file),
    storage = vault(key)
  const { db, one, all } = sql
  db.exec(schema)
  const smsEnabled = carrier.smsEnabled === true,
    usSms = smsEnabled && carrier.usSms === true
  const { log, profile, block, consent, remove } = createContacts({
    sql,
    v: storage,
    clock,
    smsEnabled,
    usSms,
  })
  const { reserve, totals } = createBudget({ sql, clock, smsEnabled, usSms })
  const { dispatch, flush, reconcile, summary } = createReceipts({
    sql,
    v: storage,
    clock,
    carrier,
    block,
    totals,
    smsEnabled,
    usSms,
  })
  const { request, verify } = createVerification({
    sql,
    v: storage,
    clock,
    log,
    profile,
    dispatch,
    reserve,
  })
  const { send, sample } = createDelivery({ sql, v: storage, clock, reserve, log, dispatch })
  return {
    db,
    all,
    one,
    clock,
    profile,
    request,
    verify,
    consent,
    remove,
    send,
    sample,
    summary,
    reconcile,
    flush,
  }
}

module.exports = { phoneStore }
