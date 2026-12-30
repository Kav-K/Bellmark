'use strict'

// Wire the scheduler stores to a single connection and clock. The public API is shared by Discord and HTTP.

const { createAccounts } = require('./accounts')
const { createDrafts } = require('./drafts')
const { createItems } = require('./items')
const { createPolicy } = require('./policy')
const { createQueue } = require('./queue')
const { createRetention } = require('./retention')
const { vault } = require('../shared/crypto')
const { database } = require('../shared/sqlite')

const schema = require('node:fs').readFileSync(
  require('node:path').join(__dirname, 'schema.sql'),
  'utf8',
)
function planner(file, key, clock = Date.now) {
  const sql = database(file),
    storage = vault(key)
  sql.db.exec(schema)
  const { get, ...accounts } = createAccounts({ sql, v: storage, clock })
  const { member } = accounts
  const controls = createPolicy({ sql, v: storage, clock })
  const { inc, claim, hit, policy } = controls
  const drafts = createDrafts({ sql, v: storage, clock, get })
  const items = createItems({ sql, v: storage, clock, member, hit, inc, policy, claim })
  const retention = createRetention({ sql, clock, inc, get, claim })
  const queue = createQueue({
    sql,
    clock,
    policy,
    member,
    inc,
    hit,
    read: items.read,
    project: items.project,
  })
  return { ...sql, clock, ...accounts, ...controls, ...drafts, ...items, ...retention, ...queue }
}

module.exports = { planner }
