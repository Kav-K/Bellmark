'use strict'

// Private socket only. The system manager supplies an isolated identity,
// its own financial storage, and a read-only model credential.
const fs = require('node:fs')
const { observe } = require('./src/shared/runtime')
const { rpc } = require('./src/shared/rpc')
const { openAI } = require('./src/assistant/request')
const { billing } = require('./src/assistant/billing')
const { ledger } = require('./src/assistant/ledger')
function stopNow() {
  console.error('Time service interrupted.')
  process.exit(1)
}
process.on('uncaughtException', stopNow)
process.on('unhandledRejection', stopNow)
async function boot() {
  if (
    process.getuid() === 0 ||
    process.getgroups().includes(0) ||
    Number(process.env.LISTEN_FDS) !== 1
  )
    throw Error()
  const measurement = observe()
  const provider = openAI(
    fs.readFileSync(process.env.CREDENTIALS_DIRECTORY + '/openai-key', 'utf8'),
  )
  const costs = billing()
  await costs.ready
  const engine = ledger('/var/lib/bellmark-ai/receipts.sqlite', provider, costs)
  const server = rpc({
    manage: engine.manage,
    suggest: engine.suggest,
    summary: engine.stats,
    measurement,
  })
  const retry = () => void engine.flush().catch(() => {})
  const interval = setInterval(retry, 5000)
  server.listen({ fd: 3 })
  retry()
  async function stop() {
    clearInterval(interval)
    setTimeout(() => process.exit(1), 15000).unref()
    await new Promise((resolve) => server.close(resolve))
    await engine.flush().catch(() => {})
    await costs.close()
    engine.close()
    process.exit(0)
  }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
}
boot().catch(stopNow)
