'use strict'

// Both stores use these connection settings and synchronous, rollback-safe transactions.

const { DatabaseSync } = require('node:sqlite')
function database(file) {
  const db = new DatabaseSync(file, { allowExtension: false })
  db.exec(
    'PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON; PRAGMA busy_timeout=3000; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA journal_mode=WAL;',
  )
  function one(q, ...p) {
    return db.prepare(q).get(...p)
  }
  function all(q, ...p) {
    return db.prepare(q).all(...p)
  }
  function run(q, ...p) {
    return db.prepare(q).run(...p)
  }
  function tx(fn) {
    // Nested writes participate in the outer all-or-nothing review transaction.
    if (db.isTransaction) {
      const result = fn()
      if (result?.then) throw Error('Async transaction')
      return result
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      if (result?.then) throw Error('Async transaction')
      db.exec('COMMIT')
      return result
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  return { db, one, all, run, tx }
}

module.exports = { database }
