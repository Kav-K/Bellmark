'use strict'

// Phone broker entry point. FD 3 accepts private RPC and FD 4 provides the broker key and carrier configuration.

const { billing } = require('./src/phone/billing')
const { phoneStore } = require('./src/phone/store')
const { provider } = require('./src/phone/twilio')
const { SMS_ENABLED } = require('./src/reminders/limits')
const { rpc } = require('./src/shared/rpc')
const { observe } = require('./src/shared/runtime')

const fs = require('node:fs')
function services(store, measurement = () => ({ checked: false })) {
  return {
    profile: ({ ref }) => store.profile(ref),
    request: (data) => store.request(data),
    verify: (data) => store.verify(data),
    consent: (data) => store.consent(data.ref, data),
    remove: ({ ref }) => store.remove(ref),
    deliver: (data) => store.send(data),
    sample: (data) => store.sample(data),
    measurement,
    summary: () => store.summary(),
  }
}
module.exports = { services }
if (require.main === module) {
  process.on('uncaughtException', () => {
    console.error('Carrier service stopped safely.')
    process.exit(1)
  })
  process.on('unhandledRejection', () => {
    console.error('Carrier service interrupted.')
    process.exit(1)
  })
  if (process.getuid() === 0 || process.getgroups().includes(0)) process.exit(1)
  const measurement = observe()
  const input = fs.readFileSync(4)
  fs.closeSync(4)
  const carrier = provider({
    ...JSON.parse(input.subarray(32).toString('utf8')),
    smsEnabled: SMS_ENABLED,
    usSmsApproved: false,
  })
  const phoneBook = phoneStore(
    '/var/lib/bellmark-phone/carrier.sqlite',
    input.subarray(0, 32),
    carrier,
  )
  input.fill(0)
  const server = rpc(services(phoneBook, measurement))
  server.maxConnections = 24
  server.listen({ fd: 3 })
  const accounting = billing()
  let busy = false
  async function cleanup() {
    if (busy) return
    busy = true
    try {
      await phoneBook.reconcile()
      await accounting.ready
      await phoneBook.flush(accounting)
    } catch {
      console.warn('Reconciliation will retry.')
    } finally {
      busy = false
    }
  }
  void cleanup()
  const timer = setInterval(cleanup, 15000)
  process.on('SIGTERM', () => {
    clearInterval(timer)
    server.close(() => {
      if (!busy) phoneBook.db.close()
      process.exit(0)
    })
  })
}
