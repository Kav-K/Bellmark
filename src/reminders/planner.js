'use strict'

// Wire the scheduler stores to a single connection and clock. The public API is shared by Discord and HTTP.

const { deliveries } = require('./deliveries')
const { createAccess } = require('./access')
const { conversations } = require('./conversations')
const { createAccounts } = require('./accounts')
const { createDrafts } = require('./drafts')
const { installations } = require('./installations')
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
  const controls = createPolicy({ sql, v: storage, clock })
  const { inc, claim, hit, policy } = controls
  const access = createAccess({ sql, clock, inc })
  const chat = conversations({ sql, v: storage, clock })
  const { get, ...accounts } = createAccounts({ sql, v: storage, clock, access, chat })
  const { member } = accounts
  const drafts = createDrafts({ sql, v: storage, clock, get: access.guard })
  const delivery = deliveries({ sql, clock })
  const items = createItems({
    delivery,
    sql,
    v: storage,
    clock,
    member,
    hit,
    inc,
    policy,
    claim,
    guard: access.guard,
  })
  const installs = installations({ sql, clock, get, accounts, access, inc })
  const retention = createRetention({
    installs,
    sql,
    clock,
    inc,
    get,
    claim,
    beforeRemoval: access.beforeRemoval,
  })
  const queue = createQueue({
    delivery,
    sql,
    clock,
    policy,
    member,
    inc,
    hit,
    read: items.read,
    project: items.project,
    details: items.details,
  })
  return {
    ...sql,
    clock,
    access,
    installs,
    delivery,
    chat,
    ...accounts,
    ...controls,
    ...drafts,
    ...items,
    ...retention,
    ...queue,
  }
}

module.exports = { planner }
