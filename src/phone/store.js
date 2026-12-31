'use strict'

const { accountUsage } = require('./usage')
const { createLines } = require('./lines')
const { createTexts } = require('./texts')
const { createBudget } = require('./budget')
const { createContacts } = require('./contacts')
const { createDelivery } = require('./delivery')
const { createReceipts } = require('./receipts')
const { createVerification } = require('./verification')
const { vault, same } = require('../shared/crypto')
const { check, validId } = require('../shared/validation')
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
  const { log, profile, revision, block, consent, remove } = createContacts({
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
  // Compare inside the broker, immediately before synchronous mutation or
  // reservation. Web and Discord share this single writer.
  function current(data, required = false) {
    if (!required && data.revision === undefined) return
    check(
      validId(data.revision) && same(revision(data.ref), data.revision),
      'Phone settings changed. Refresh and try again.',
      409,
    )
  }
  return {
    db,
    all,
    one,
    clock,
    profile,
    usage: (data) => accountUsage(sql, clock(), data),
    async request(data) {
      current(data)
      return request(data)
    },
    verify(data) {
      current(data)
      return verify(data)
    },
    consent(ref, data) {
      current({ ...data, ref })
      return consent(ref, data)
    },
    async texts(data) {
      current(data)
      return texts.save(data, dispatch)
    },
    delivery(data) {
      current(data, true)
      if (data.paused === false)
        check(profile(data.ref).smsAvailable, 'Text delivery is unavailable.', 409)
      return texts.delivery(data)
    },
    format: texts.format,
    textPermission: texts.permission,
    voiceDue: lines.due,
    remove(ref, revision) {
      current({ ref, revision })
      return remove(ref)
    },
    send,
    sample,
    summary,
    reconcile,
    flush,
  }
}

module.exports = { phoneStore }
