'use strict'
const fs=require('node:fs')
const measurement=require('./runtime').observe()
const {ownerGate}=require('./owner')
const {planner}=require('./planner')
const {gateway,scheduler}=require('./gateway')
const {site,admin}=require('./web')
const {phoneClient}=require('./rpc')
let closing=false
function stopNow(){if(closing)return;console.error('Bellmark process interrupted.');process.exit(1)}
process.on('uncaughtException',stopNow)
process.on('unhandledRejection',stopNow)
async function boot(){
  if(process.getuid()===0||process.getgroups().includes(0)||Number(process.env.LISTEN_FDS)!==1)throw Error()
  const cred=file=>fs.readFileSync(process.env.CREDENTIALS_DIRECTORY+'/'+file)
  const key=cred('storage')
  const p=planner('/var/lib/bellmark/schedule.sqlite',key)
  p.measure=measurement
  const gw=gateway(p,cred('discord').toString('utf8').trim(),key)
  const tel=phoneClient(),config=admin(p,gw,tel)
  const owner=ownerGate()
  const {server,auth}=site({p,gw,tel,owner,config,key,sendTest:gw.test})
  const worker=scheduler(p,gw,tel)
  config.monitor.listen({fd:3})
  server.listen(18961,'127.0.0.1')
  await gw.start()
  const tick=()=>void worker.tick().catch(()=>p.inc('tick_error'))
  const sweep=()=>{auth.expire();if(gw.stalled())stopNow();void worker.sweep().catch(()=>p.inc('sweep_error'))}
  tick();sweep()
  const runTimer=setInterval(tick,1500),sweepTimer=setInterval(sweep,15000)
  console.log('Bellmark ready. Discord connection established.')
  async function stop(){
    if(closing)return
    closing=true
    setTimeout(()=>process.exit(1),19000).unref()
    clearInterval(runTimer);clearInterval(sweepTimer)
    await Promise.all([worker.stop(),new Promise(end=>server.close(end)),new Promise(end=>config.monitor.close(end))])
    await gw.stop();p.db.close();process.exit(0)
  }
  process.on('SIGTERM',()=>void stop());process.on('SIGINT',()=>void stop())
}
boot().catch(stopNow)
