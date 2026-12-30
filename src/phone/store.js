'use strict'

const { accountUsage } = require('./usage')
const { createLines } = require('./lines')
const { createTexts } = require('./texts')
const { createBudget } = require('./budget')
const { createContacts } = require('./contacts')
const { createDelivery } = require('./delivery')
const { createReceipts } = require('./receipts')
const { createVerification } = require('./verification')
const { vault } = require('../shared/crypto')
const { database } = require('../shared/sqlite')

// A separate Unix-socket service. No Discord credentials or message bodies.
// An optional SMS detail grant is bound to the verified text enrollment.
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
    usSms = smsEnabled && carrier.usSms === true,
    detailsEnabled = smsEnabled && carrier.detailsEnabled === true,
    notesEnabled = detailsEnabled || (smsEnabled && carrier.notesEnabled === true)
  const { log, profile, block, consent, remove } = createContacts({
    sql,
    v: storage,
    clock,
    smsEnabled,
    usSms,
    detailsEnabled,
    notesEnabled,
  })
  const lines = createLines({ sql, clock, count: carrier.voiceCount ?? 1 })
  const { reserve, totals } = createBudget({ sql, clock, smsEnabled, usSms, lines })
  const texts = createTexts({
    sql,
    clock,
    v: storage,
    log,
    profile,
    reserve,
    detailsEnabled,
    notesEnabled,
  })
  const { dispatch, flush, reconcile, summary } = createReceipts({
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
  const { send, sample } = createDelivery({
    sql,
    v: storage,
    clock,
    reserve,
    log,
    dispatch,
    permission: texts.permission,
    lines,
  })
  return {
    db,
    all,
    one,
    clock,
    profile,
    usage: (data) => accountUsage(sql, clock(), data),
    request,
    verify,
    consent,
    texts: (data) => texts.save(data, dispatch),
    format: texts.format,
    textPermission: texts.permission,
    voiceDue: lines.due,
    remove,
    send,
    sample,
    summary,
    reconcile,
    flush,
  }
}

module.exports = { phoneStore }
