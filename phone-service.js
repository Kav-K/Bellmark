'use strict'
const {rpc}=require('./rpc')
const {phoneStore,provider}=require('./phone')
const fs=require('node:fs')
const {SMS_ENABLED}=require('./planner')
function services(store,measurement=()=>({checked:false})){
  return {
    profile:({ref})=>store.profile(ref),
    request:data=>store.request(data),
    verify:data=>store.verify(data),
    consent:data=>store.consent(data.ref,data),
    remove:({ref})=>store.remove(ref),
    deliver:data=>store.send(data),
    sample:data=>store.sample(data),
    measurement,
    summary:()=>store.summary()
  }
}
module.exports={services}
if(require.main===module){
  process.on('uncaughtException',()=>{console.error('Carrier service stopped safely.');process.exit(1)})
  process.on('unhandledRejection',()=>{console.error('Carrier service interrupted.');process.exit(1)})
  if(process.getuid()===0||process.getgroups().includes(0))process.exit(1)
  const measurement=require('./runtime').observe()
  const input=fs.readFileSync(4);fs.closeSync(4)
  const c=provider({...JSON.parse(input.subarray(32).toString('utf8')),smsEnabled:SMS_ENABLED,usSmsApproved:false})
  const db=phoneStore('/var/lib/bellmark-phone/carrier.sqlite',input.subarray(0,32),c)
  input.fill(0)
  const server=rpc(services(db,measurement));server.maxConnections=24;server.listen({fd:3})
  const accounting=require('./billing').billing()
  let busy=false
  async function cleanup(){if(busy)return;busy=true;try{await db.reconcile();await accounting.ready;await db.flush(accounting)}catch{console.warn('Reconciliation will retry.')}finally{busy=false}}
  void cleanup()
  const timer=setInterval(cleanup,15000)
  process.on('SIGTERM',()=>{clearInterval(timer);server.close(()=>{if(!busy)db.db.close();process.exit(0)})})
}
