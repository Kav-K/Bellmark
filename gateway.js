'use strict'
const {intake}=require('./intake')
const {REST}=require('@discordjs/rest')
const {WebSocketManager}=require('@discordjs/ws')
const {APP,DAY,MIN,HOUR,id,validSnow,vault,check,ORIGIN}=require('./util')
const {commands,interact,delivery,secure}=require('./discord')
const {setTimeout:later}=require('node:timers/promises')

function api(token){
  return new REST({version:'10',retries:0,timeout:8000,globalRequestsPerSecond:30,userAgentAppendix:'Bellmark/1.0'}).setToken(token)
}
async function install(rest){
  const me=await rest.get('/oauth2/applications/@me')
  check(me.id===APP&&me.name==='Bellmark'&&me.bot_public!==false,'Wrong app or private bot.')
  const base='/applications/'+APP+'/commands'
  const prior=await rest.get(base)
  check(Array.isArray(prior)&&prior.every(x=>commands.some(c=>x.name===c.name&&x.type===c.type)),'Unrelated commands found. Registration halted.')
  await rest.put(base,{body:commands})
  const after=await rest.get(base)
  check(after.length===commands.length&&commands.every(c=>after.some(x=>x.name===c.name&&x.type===c.type&&x.integration_types?.join()==='1'&&x.contexts?.slice().sort().join()==='0,1,2')),'Command registration could not be verified.')
  return after.map(x=>x.name)
}
function classify(error){
  if([50007,50001,50013,50278,10013].includes(+error?.code)||error?.status===403)return 'blocked'
  return (!error?.status||error.status===429||error.status>=500)?'retry':'failed'
}
function messenger(p,rest,key){
  const v=vault(key)
  p.db.exec('CREATE TABLE IF NOT EXISTS receipts(k TEXT PRIMARY KEY,rid TEXT,version INTEGER,addr TEXT,at INTEGER,tries INTEGER DEFAULT 0,ready INTEGER)')
  function metric(err,path){
    const code=Number(err?.code)
    p.inc(path+'_'+(Number.isInteger(code)&&code>=1000&&code<1000000?String(code):classify(err)))
  }
  async function send(uid,body,nonce,ok=()=>true){
    const recipient=p.who(uid)
    const channel=await rest.post('/users/@me/channels',{body:{recipient_id:recipient}})
    check(validSnow(channel.id)&&channel.type===1&&(!channel.recipients||channel.recipients.some(x=>x.id===recipient)),'Private channel unavailable.')
    if(!ok())return null
    const reply=await rest.post('/channels/'+channel.id+'/messages',{body:{...body,nonce,enforce_nonce:true,allowed_mentions:secure}})
    check(validSnow(reply.id)&&reply.channel_id===channel.id&&reply.author?.id===APP,'Unable to confirm private delivery.')
    return {channel:channel.id,message:reply.id}
  }
  async function dm(q,m){
    try{
      const addr=await send(q.uid,delivery(m,q.kind),q.job,()=>!!p.current(q))
      if(!addr)return 'off'
      p.run('INSERT OR IGNORE INTO receipts(k,rid,version,addr,at,ready) VALUES (?,?,?,?,?,?)',q.job,q.rid,q.version,v.seal('receipt/'+q.job,addr),p.clock(),p.clock())
      return 'sent'
    }catch(e){metric(e,'dm_error');return classify(e)}
  }
  async function clean(){
    const now=p.clock()
    // Delete only copies that this very bot delivered. Never touch a selected source.
    const pending=p.all('SELECT t.* FROM receipts t WHERE ready<=? AND NOT EXISTS (SELECT 1 FROM reminders r WHERE r.id=t.rid AND r.version=t.version) ORDER BY t.ready LIMIT 6',now)
    for(const t of pending){
      const a=v.open('receipt/'+t.k,t.addr)
      try{
        check(validSnow(a.message)&&validSnow(a.channel))
        await rest.delete('/channels/'+a.channel+'/messages/'+a.message)
        p.inc('dm_cleaned')
      }catch(e){
        if(e?.status!==404&&e?.code!==10008&&t.tries<5){
          p.run('UPDATE receipts SET ready=?,tries=tries+1 WHERE k=?',now+[1,3,10,60,300][t.tries]*MIN,t.k)
          continue
        }
        if(e?.status!==404)p.inc('dm_cleanup_error')
      }
      p.run('DELETE FROM receipts WHERE k=?',t.k)
    }
  }
  async function dispatch(i){
    let result
    try{
      result=interact(p,i)
      if(!result)return
      const {testFor,...body}=result
      await rest.post('/interactions/'+i.id+'/'+i.token+'/callback',{body,auth:false})
      if(testFor){
        let state='sent'
        try{await send(testFor,{content:'**Your Bellmark DMs work.**\nA reminder will arrive here at your chosen time. Manage it with /reminders.',allowed_mentions:secure},id())}
        catch(e){metric(e,'test');state=classify(e)==='blocked'?'blocked':'failed'}
        p.run('UPDATE members SET dmState=? WHERE uid=?',state,testFor);p.inc('test_'+state)
        const content=state==='sent'?'A private test message was accepted by Discord. Check your DMs and message requests.':'Discord didn’t accept the DM. Check that Bellmark is installed on your account, open a DM with the app, review your privacy settings, then retry.'
        await rest.patch('/webhooks/'+APP+'/'+i.token+'/messages/@original',{body:{content,allowed_mentions:secure},auth:false})
      }
    }catch(e){metric(e,'callback')}
  }
  return {send,dm,clean,dispatch}
}
function gateway(p,token,key){
  const rest=api(token),m=messenger(p,rest,key)
  const ws=new WebSocketManager({rest,token,intents:0,shardCount:1})
  let eventKey=null
  let up=false,readyAt=null,lastAck=null,started=Date.now(),stopped=false
  const live=()=>{up=true;readyAt=lastAck=Date.now()}
  ws.on('ready',({data})=>{if(data.user.id===APP){live();p.inc('gateway_ready')}})
  ws.on('resumed',()=>{live();p.inc('gateway_resumed')})
  ws.on('heartbeat',()=>{lastAck=Date.now()})
  ws.on('closed',()=>{up=false;if(!stopped)p.inc('disconnect')})
  ws.on('error',()=>{if(!stopped)p.inc('gateway_error')})
  ws.on('dispatch',({data})=>{
    if(data.t!=='INTERACTION_CREATE')return
    try{void m.dispatch(intake(data.d)).catch(()=>p.inc('dispatch_error'))}
    catch{p.inc('dispatch_error')}
  })
  function status(){return {connected:up&&Date.now()-lastAck<120000,readyAt,lastAck}}
  return {status,dm:m.dm,clean:m.clean,
    async test(uid){
      let state='sent',address
      try { address=await m.send(uid,{content:'**Your Bellmark DMs work.**\nA reminder will arrive here at your chosen time. Manage it with /reminders.'},id()) }
      catch(e){state=classify(e)==='blocked'?'blocked':'failed'}
      p.run('UPDATE members SET dmState=? WHERE uid=?',state,uid);p.inc('test_'+state)
      return {result:state,...address&&{jump:'https://discord.com/channels/@me/'+address.channel+'/'+address.message}}
    },
    eventKey:()=>eventKey,
    start:async()=>{
      const application=await rest.get('/applications/@me')
      check(application.id===APP)
      eventKey=require('./events').publicKey(application.verify_key)
      return ws.connect()
    },stop:()=>{stopped=true;return ws.destroy()},
    stalled:()=>!stopped&&Date.now()-(lastAck||started)>5*MIN}
}
function scheduler(p,gw,phone){
  let active=false,sweeping=false,stopping=false
  async function one(){
    if(stopping)return false
    const q=p.claimJob(gw.status().connected)
    if(!q)return false
    try{
      const item=p.current(q)
      if(!item){p.finish(q,'off');return true}
      const state=q.phone?await phone.send(p.phoneRef(q.uid),q,item,p.policy().limits,()=>p.current(q)):await gw.dm(q,item)
      p.finish(q,state)
    }catch{p.inc('worker_error');p.finish(q,q.phone?'uncertain':'retry')}
    return true
  }
  async function tick(){
    if(active||stopping)return
    active=true
    try{
      p.advance()
      const worker=async()=>{for(let i=0;i<12;i++)if(!await one())break}
      await Promise.all([worker(),worker(),worker(),worker()])
    }finally{active=false}
  }
  async function sweep(){
    if(sweeping||stopping)return
    sweeping=true
    try{
      p.clear()
      for(const {uid}of p.all('SELECT uid FROM erase_phone ORDER BY requested LIMIT 12')){
        try{await phone.remove(p.phoneRef(uid));p.run('DELETE FROM erase_phone WHERE uid=?',uid)}
        catch{p.inc('phone_purge_error')}
      }
      await gw.clean()
    }finally{sweeping=false}
  }
  return {tick,sweep,stop:async()=>{stopping=true;for(let i=0;i<100&&(active||sweeping);i++)await later(100)}}
}
module.exports={api,gateway,install,messenger,scheduler,classify}
