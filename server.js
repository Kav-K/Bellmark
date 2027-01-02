'use strict'

// Web and Discord process. The phone broker runs under a separate operating system identity.

const { timeClient } = require('./src/assistant/access')
const { notifications, configured } = require('./src/companion/push')
const { gateway } = require('./src/discord/gateway')
const { createPhoneControls } = require('./src/discord/phone')
const { planner } = require('./src/reminders/planner')
const { scheduler } = require('./src/reminders/worker')
const { phoneClient } = require('./src/shared/rpc')
const { observe } = require('./src/shared/runtime')
const { admin } = require('./src/web/admin')
const { ownerGate } = require('./src/web/owner')
const { site } = require('./src/web/site')

const fs = require('node:fs')
const measurement = observe()
let closing = false
function stopNow() {
  if (closing) return
  console.error('Bellmark process interrupted.')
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
  const credential = (file) => fs.readFileSync(process.env.CREDENTIALS_DIRECTORY + '/' + file)
  const key = credential('storage')
  const reminders = planner('/var/lib/bellmark/schedule.sqlite', key)
  reminders.measure = measurement
  reminders.timeClient = timeClient()
  reminders.mobilePush = notifications(reminders, key, configured(credential, reminders.inc))
  const discord = gateway(reminders, credential('discord').toString('utf8').trim(), key)
  const phone = phoneClient(),
    ownerControls = admin(reminders, discord, phone)
  reminders.phoneProfile = (ref) => phone.profile(ref)
  reminders.phoneControls = createPhoneControls(reminders, phone, key)
  const owner = ownerGate()
  const { server, auth, stopWaiting, countRefusals } = site({
    p: reminders,
    gw: discord,
    tel: phone,
    owner,
    config: ownerControls,
    key,
    sendTest: discord.test,
  })
  const worker = scheduler(reminders, discord, phone)
  ownerControls.monitor.listen({ fd: 3 })
  server.listen(18961, '127.0.0.1')
  const tick = () => void worker.tick().catch(() => reminders.inc('tick_error'))
  const sweep = () => {
    auth.expire()
    countRefusals()
    // The gateway reconnects independently, including on a cold start.
    void discord.maintain()
    void worker.sweep().catch(() => reminders.inc('sweep_error'))
  }
  tick()
  sweep()
  const runTimer = setInterval(tick, 1500),
    sweepTimer = setInterval(sweep, 15000)
  console.log('Bellmark ready. Delivery worker started.')
  async function stop() {
    if (closing) return
    closing = true
    setTimeout(() => process.exit(1), 19000).unref()
    clearInterval(runTimer)
    clearInterval(sweepTimer)
    stopWaiting()
    await Promise.all([
      worker.stop(),
      new Promise((end) => server.close(end)),
      new Promise((end) => ownerControls.monitor.close(end)),
    ])
    await discord.stop()
    countRefusals()
    reminders.db.close()
    process.exit(0)
  }
  process.on('SIGTERM', () => void stop())
  process.on('SIGINT', () => void stop())
}
boot().catch(stopNow)
