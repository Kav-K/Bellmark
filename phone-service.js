'use strict'

// Phone broker entry point. FD 3 accepts private RPC and FD 4 provides the broker key and carrier configuration.

const { billing } = require('./src/phone/billing')
const { phoneStore } = require('./src/phone/store')
const { provider } = require('./src/phone/twilio')
const { rpc } = require('./src/shared/rpc')
const { observe } = require('./src/shared/runtime')

const fs = require('node:fs')
function services(store, measurement = () => ({ checked: false })) {
  return {
    profile: ({ ref }) => store.profile(ref),
    usage: (data) => store.usage(data),
    outcomes: (data) => store.outcomes(data),
    request: (data) => store.request(data),
    verify: (data) => store.verify(data),
    consent: (data) => store.consent(data.ref, data),
    texts: (data) => store.texts(data),
    format: (data) => store.format(data),
    zone: (data) => store.zone(data),
    textPermission: (data) => ({ grant: store.textPermission(data) }),
    delivery: (data) => store.delivery(data),
    remove: ({ ref, revision }) => store.remove(ref, revision),
    keypad: (data) => store.keypad(data),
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
  // The protected launcher explicitly asserts campaign approval and the
  // registered sender. Older launchers default to voice only.
  const carrier = provider(JSON.parse(input.subarray(32).toString('utf8')))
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
  const voiceTimer = setInterval(() => {
    if (!busy && phoneBook.voiceDue()) void cleanup()
  }, 1500)
  process.on('SIGTERM', () => {
    clearInterval(voiceTimer)
    clearInterval(timer)
    server.close(() => {
      if (!busy) phoneBook.db.close()
      process.exit(0)
    })
  })
}
