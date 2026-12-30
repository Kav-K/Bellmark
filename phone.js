'use strict'
// A separate Unix-socket service. No Discord credentials, content, message links,
// or Discord IDs are accepted. Only fixed verification and reminder templates.
const phoneNumber=require('libphonenumber-js/max')
const {randomInt}=require('node:crypto')
const {database,validateLimits}=require('./planner')
const {MIN,HOUR,DAY,Problem,check,bool,text,id,vault,same,validId}=require('./util')
const {DT,zone}=require('./time')
const PROGRAM='Bellmark', MAX=10000000, CONSENT='2026-12-30.a'
const RESERVED={verify:60000,sms:50000,call:60000}
const validRef=r=>typeof r==='string'&&/^[a-zA-Z0-9_-]{43}$/.test(r)
const isSid=(kind,sid)=>typeof sid==='string'&&(kind==='call'?/^CA[0-9a-f]{32}$/i:/^SM[0-9a-f]{32}$/i).test(sid)
function destination(raw){
  check(typeof raw==='string'&&raw.length<=24&&/^\+?[\d\s().-]+$/.test(raw),'Enter your own Canadian mobile number.')
  const p=phoneNumber(raw,'CA')
  check(p?.country==='CA'&&p.isValid()&&['MOBILE','FIXED_LINE_OR_MOBILE'].includes(p.getType())&&
    /^\+1[2-9]\d{2}[2-9]\d{6}$/.test(p.number)&&!/^\+1(?:867|600|622|900|976|500|800|833|844|855|866|877|888)/.test(p.number)
    &&!/^\+1\d{3}(?:[2-9]11|976|900)/.test(p.number),
    'Phone delivery is available for standard Canadian mobile numbers outside +1 867. Discord works everywhere.')
  return p.number
}
function bodyFor(kind,code){
  if(kind==='verify'){
    check(/^\d{6}$/.test(code))
    return 'Bellmark: '+code+' is your phone verification code. Expires in 5 minutes. Never share it. Reply STOP to unsubscribe.'
  }
  if(kind==='sms')return 'Bellmark: Your personal reminder is due. Open Discord to view it. Manage alerts at remind.kaveenk.com. Reply STOP to unsubscribe.'
  check(kind==='call')
  return '<Response><Say language="en-US" voice="woman">This is Bellmark, calling with an important reminder you requested. Please check your private Discord messages. To stop these calls, turn off phone alerts at remind dot kaveen k dot com. Goodbye.</Say><Hangup/></Response>'
}
function provider(cfg,fetchImpl=fetch){
  const {account,from,smsKey,smsSecret,voiceKey,voiceSecret,service}=cfg
  check(/^AC[\da-f]{32}$/i.test(account)&&/^\+1\d{10}$/.test(from)&&[smsKey,voiceKey].every(s=>/^SK[\da-f]{32}$/i.test(s))&&[smsSecret,voiceSecret].every(s=>s?.length>=16)&&(!service||/^MG[\da-f]{32}$/i.test(service)),'Carrier unavailable.',503)
  const endpoint='https://api.twilio.com/2010-04-01/Accounts/'+account+'/'
  const auth=(sid,secret)=>'Basic '+Buffer.from(sid+':'+secret).toString('base64')
  const smsAuth=auth(smsKey,smsSecret),callAuth=auth(voiceKey,voiceSecret)
  async function request(kind,sid,params){
    const calls=kind==='call'
    if(sid)check(isSid(kind,sid))
    const url=endpoint+(calls?'Calls':'Messages')+(sid?'/'+sid:'')+'.json'
    const r=await fetchImpl(url,{method:params?'POST':'GET',redirect:'error',cache:'no-store',headers:{Authorization:calls?callAuth:smsAuth,Accept:'application/json'},body:params&&new URLSearchParams(params),signal:AbortSignal.timeout(9000)})
    const data=await r.json()
    if(!r.ok)return {state:data.code===21610?'blocked':r.status>=500?'uncertain':'failed',why:Number(data.code)||r.status}
    if(data.account_sid!==account||!isSid(kind,data.sid)||sid&&sid!==data.sid||data.from!==from||params&&data.to!==params.To||!/^outbound/.test(data.direction||''))return {state:'uncertain'}
    const segments=!calls?+data.num_segments:0
    if(segments>1)return {state:'uncertain',invalidPrice:true}
    let micros=null
    if(data.price_unit==='USD'&&/^-?\d+(\.\d{1,8})?$/.test(String(data.price))){
      micros=Math.round(Math.abs(Number(data.price))*1000000)
      if(!Number.isSafeInteger(micros))return {state:'uncertain',invalidPrice:true}
    }
    const terminal=calls?['completed','busy','failed','no-answer','canceled']:['delivered','undelivered','failed','canceled','sent']
    const stopped=data.error_code===21610
    const state=stopped?'blocked':['failed','undelivered','busy','no-answer','canceled'].includes(data.status)?'failed':terminal.includes(data.status)?'sent':'accepted'
    return {sid:data.sid,state,segments:!calls&&segments===1?segments:null,price:terminal.includes(data.status)?micros:null,providerStatus:String(data.status).slice(0,20)}
  }
  async function submit(kind,to,code){
    check(destination(to)===to&&to!==from,'Invalid recipient.')
    const fixed=bodyFor(kind,code)
    const params={From:from,To:to}
    if(kind==='call')Object.assign(params,{Twiml:fixed,Timeout:'18',TimeLimit:'30',Record:'false'})
    else{
      check(fixed.length<=150&&/^[\x20-\x7E]+$/.test(fixed),'SMS must fit one segment.')
      Object.assign(params,{Body:fixed,ValidityPeriod:kind==='verify'?'240':'90',SmartEncoded:'false'})
      if(service)params.MessagingServiceSid=service
    }
    return request(kind,null,params)
  }
  return {submit,query:(kind,sid)=>request(kind,sid)}
}
function phoneStore(file,key,carrier,clock=Date.now){
  const {db,one,all,run,tx}=database(file),v=vault(key)
  db.exec([
    'CREATE TABLE IF NOT EXISTS people(ref TEXT PRIMARY KEY,ph TEXT UNIQUE,num TEXT,verified INTEGER,until INTEGER,sms INTEGER,calls INTEGER,urgent INTEGER,zone TEXT,updated INTEGER)',
    'CREATE TABLE IF NOT EXISTS codes(ref TEXT PRIMARY KEY,ph TEXT,num TEXT,mac TEXT,expires INTEGER,tries INTEGER,requested INTEGER,challenge TEXT)',
    'CREATE INDEX IF NOT EXISTS otp_phone ON codes(ph)',
    'CREATE TABLE IF NOT EXISTS consent(seq INTEGER PRIMARY KEY,ph TEXT,ref TEXT,at INTEGER,event TEXT,policy TEXT,expires INTEGER)',
    'CREATE TABLE IF NOT EXISTS spend(job TEXT PRIMARY KEY,kind TEXT,ref TEXT,ph TEXT,ip TEXT,at INTEGER,held INTEGER,price INTEGER,sid TEXT,state TEXT,checks INTEGER,next INTEGER,why INTEGER)',
    'CREATE INDEX IF NOT EXISTS spend_ref ON spend(ref,at)',
    'CREATE INDEX IF NOT EXISTS spend_num ON spend(ph,at)',
    'CREATE INDEX IF NOT EXISTS spend_checks ON spend(next)',
    'CREATE TABLE IF NOT EXISTS billing(job TEXT PRIMARY KEY,resource TEXT,segments INTEGER,revision INTEGER DEFAULT 1,reported INTEGER DEFAULT 0)',
    'CREATE TABLE IF NOT EXISTS safe(k INTEGER PRIMARY KEY,reason TEXT)',
    'CREATE TABLE IF NOT EXISTS suppressed(ph TEXT PRIMARY KEY,at INTEGER)'
  ].join(';'))
  function valid(ref){check(validRef(ref),'Invalid phone profile.')}
  function log(ref,ph,event){
    run('INSERT INTO consent(ph,ref,at,event,policy,expires) VALUES(?,?,?,?,?,?)',ph,ref,clock(),event,CONSENT,clock()+180*DAY)
  }
  function consent(ref,info){
    valid(ref);const current=one('SELECT * FROM people WHERE ref=? AND until>?',ref,clock())
    check(current,'Verify your number first.',409)
    const sms=bool(info.sms),calls=bool(info.calls),urgent=bool(info.urgent)&&calls,z=zone(info.zone)
    check(!one('SELECT 1 FROM suppressed WHERE ph=?',current.ph),'This number opted out. Reverify after opting in with your carrier.',409)
    check(info.confirm===true||!sms&&!calls,'Confirm your preferred delivery methods.')
    run('UPDATE people SET sms=?,calls=?,urgent=?,zone=?,updated=? WHERE ref=?',+sms,+calls,+urgent,z,clock(),ref)
    log(ref,current.ph,'prefs:'+Number(sms)+Number(calls)+Number(urgent))
    return profile(ref)
  }
  function profile(ref){
    valid(ref)
    const r=one('SELECT * FROM people WHERE ref=? AND until>?',ref,clock())
    const code=one('SELECT expires FROM codes WHERE ref=? AND expires>?',ref,clock())
    if(!r)return {verified:false,pending:code?.expires||null}
    const last=v.open('contact/'+ref,r.num).slice(-4)
    return {verified:true,last,sms:!!r.sms,calls:!!r.calls,urgent:!!r.urgent,zone:r.zone,until:r.until,pending:code?.expires||null}
  }
  function block(ph){
    run('INSERT OR REPLACE INTO suppressed VALUES(?,?)',ph,clock())
    run('DELETE FROM codes WHERE ph=?',ph);run('DELETE FROM people WHERE ph=?',ph)
  }
  function remove(ref){
    valid(ref)
    tx(()=>{
      const r=one('SELECT ph FROM people WHERE ref=?',ref)
      if(r)log(ref,r.ph,'revoked')
      run('DELETE FROM people WHERE ref=?',ref);run('DELETE FROM codes WHERE ref=?',ref)
    })
    return {verified:false}
  }
  function totals(){
    const row=one('SELECT coalesce(sum(held),0) AS committed,coalesce(sum(price),0) AS billed,coalesce(sum(CASE WHEN price IS NULL THEN held ELSE 0 END),0) AS unpriced,coalesce(sum(CASE WHEN at>? THEN held ELSE 0 END),0) AS day, count(*) n FROM spend',clock()-DAY)
    return {...row,stopped:!!one('SELECT 1 FROM safe WHERE k=1')}
  }
  function reserve({job,kind,ref,ph,ip,limits}){
    validateLimits(limits);valid(ref);check(validId(job)&&Object.hasOwn(RESERVED,kind))
    const now=clock(),held=RESERVED[kind],money=totals()
    check(!money.stopped&&limits.phone===1,'Phone delivery is paused.',503)
    check(money.committed+held<=Math.min(MAX,limits.capCents*10000)&&money.day+held<=limits.dayCents*10000,
      'The shared phone budget is fully reserved. Discord reminders still work.',429)
    const ceiling={verify:limits.allVerify,sms:limits.allSms,call:limits.allCall}[kind]
    const usage=one('SELECT count(*) n,coalesce(sum(ref=? OR ph=?),0) AS personal,coalesce(sum(ip=?),0) AS network,max(CASE WHEN ref=? OR ph=? THEN at END) AS last FROM spend WHERE kind=? AND at>?',ref,ph,ip,ref,ph,kind,now-DAY)
    check(usage.n<ceiling&&usage.personal<limits[kind]&&(kind!=='verify'||usage.network<4),'Daily phone limit reached. You can still use Discord.',429)
    if(usage.last)check(now-usage.last>=(kind==='call'?HOUR:kind==='verify'?120000:2*MIN),'Please wait before using phone delivery again.',429)
    check(!one('SELECT 1 FROM spend WHERE job=?',job),'Already reserved.',409)
    check(!one('SELECT 1 FROM suppressed WHERE ph=?',ph),'This number is opted out.',409)
    run("INSERT INTO spend(job,kind,ref,ph,ip,at,held,state,checks) VALUES (?,?,?,?,?,?,?,'reserved',0)",job,kind,ref,ph,ip,now,held)
  }
  function record(job,result){
    return tx(()=>{
      const r=one('SELECT * FROM spend WHERE job=?',job)
      if(!r)return 'off'
      const price=Number.isSafeInteger(result.price)&&result.price>=0?result.price:null
      let held=r.held
      if(result.invalidPrice||price!==null&&price>held){
        run("INSERT OR REPLACE INTO safe VALUES(1,'price review')")
        held=Math.max(held,price||0)
      }
      // Provider prices can exclude carrier charges, taxes and opt-out traffic.
      // Keep the original conservative reservation for the lifetime cap.
      const sid=result.sid?v.seal('provider/'+job,result.sid):r.sid
      const next=price===null&&sid&&r.checks<8?clock()+[MIN,3*MIN,8*MIN,30*MIN,2*HOUR,8*HOUR,DAY,2*DAY][r.checks]:null
      let state=result.state||'uncertain'
      if(result.state==='blocked'&&r.ph)block(r.ph)
      run('UPDATE spend SET state=?,price=?,held=?,sid=?,next=?,checks=checks+1,why=? WHERE job=?',state,price,held,next?sid:null,next,result.why||null,job)
      run('INSERT INTO billing(job,resource,segments) VALUES (?,?,?) ON CONFLICT(job) DO UPDATE SET resource=coalesce(excluded.resource,resource),segments=coalesce(excluded.segments,segments),revision=revision+1',job,sid,result.segments??null)
      return state
    })
  }
  async function flush(accounting){
    run("INSERT OR IGNORE INTO billing(job,resource) SELECT job,sid FROM spend WHERE state='uncertain'")
    for(const row of all('SELECT b.job,b.revision,b.resource,b.segments,s.kind,s.state,s.at,s.price FROM billing b JOIN spend s USING(job) WHERE b.reported<b.revision ORDER BY s.at LIMIT 30')){
      const sid=row.resource?v.open('provider/'+row.job,row.resource):null
      await accounting.emit({job:row.job,kind:row.kind,state:row.state,sid,at:row.at,price:row.price,segments:row.segments})
      run('UPDATE billing SET reported=?,resource=CASE WHEN revision=? THEN NULL ELSE resource END WHERE job=?',row.revision,row.revision,row.job)
    }
  }
  async function dispatch(job,kind,num,code){
    let result
    try{result=await carrier.submit(kind,num,code)}catch{result={state:'uncertain'}}
    return record(job,result)
  }
  async function request({ref,number,ip,confirm,limits}){
    valid(ref);check(validRef(ip)&&confirm===true,'Confirm that you own this number and want a verification text.')
    const num=destination(number),ph=v.tag('phone',num)
    const job=id(),code=String(randomInt(0,1000000)).padStart(6,'0')
    const mac=v.tag('code',ref+':'+job+':'+code)
    tx(()=>{
      check(!one('SELECT 1 FROM people WHERE ph=? AND ref<>? AND until>?',ph,ref,clock()),'Unable to verify this number. Try another number you own.',409)
      reserve({job,kind:'verify',ph,ref,ip,limits})
      log(ref,ph,'requested')
      run('DELETE FROM codes WHERE ph=? OR ref=?',ph,ref)
      run('INSERT INTO codes VALUES (?,?,?,?,?,0,?,?)',ref,ph,v.seal('pending/'+ref,num),mac,clock()+5*MIN,clock(),job)
    })
    const state=await dispatch(job,'verify',num,code)
    if(!['sent','accepted','uncertain'].includes(state)){
      run('DELETE FROM codes WHERE challenge=?',job)
      throw new Problem(state==='blocked'?'This number is opted out. Manage consent with your carrier.':'The provider could not send the code. Please use Discord for now.',503)
    }
    return {pending:clock()+5*MIN,uncertain:state==='uncertain'}
  }
  function verify({ref,code,zone:z}){
    valid(ref);check(typeof code==='string'&&/^\d{6}$/.test(code),'Enter the six-digit code.')
    z=zone(z)
    const c=one('SELECT * FROM codes WHERE ref=? AND expires>? AND tries<5',ref,clock())
    const correct=c&&same(c.mac,v.tag('code',ref+':'+c.challenge+':'+code))
    if(!correct){
      run('UPDATE codes SET tries=tries+1 WHERE ref=?',ref)
      run('DELETE FROM codes WHERE ref=? AND tries>=5',ref)
      throw new Problem('The code is incorrect or expired. Check the text or request another code.')
    }
    return tx(()=>{
      check(!one('SELECT 1 FROM suppressed WHERE ph=?',c.ph),'This number is opted out.')
      check(!one('SELECT 1 FROM people WHERE ph=? AND ref<>? AND until>?',c.ph,ref,clock()),'Unable to verify this number.')
      const num=v.open('pending/'+ref,c.num)
      run('DELETE FROM people WHERE ph=? OR ref=?',c.ph,ref)
      run('INSERT INTO people VALUES(?,?,?,?,?,0,0,0,?,?)',ref,c.ph,v.seal('contact/'+ref,num),clock(),clock()+90*DAY,z,clock())
      run('DELETE FROM codes WHERE ref=?',ref)
      log(ref,c.ph,'verified')
      return profile(ref)
    })
  }
  async function send({kind,ref,job,at,limits}){
    valid(ref);check(validId(job)&&['sms','call'].includes(kind)&&Number.isSafeInteger(at))
    const now=clock()
    if(at>now+3000||at<now-2*MIN)return {state:'missed'}
    let phone
    try{
      phone=tx(()=>{
        const user=one('SELECT * FROM people WHERE ref=? AND until>?',ref,now)
        if(!user)return {state:'unverified'}
        if(!(kind==='call'?user.calls:user.sms)||user.updated>at)return {state:'off'}
        const t=DT(now,user.zone)
        if(kind==='call'&&!user.urgent&&(t.weekday>5?(t.hour<10||t.hour>=18):(t.hour<9||t.hour>=21)))return {state:'quiet'}
        if(kind==='sms'&&(t.hour<8||t.hour>=21))return {state:'quiet'}
        const num=v.open('contact/'+ref,user.num)
        reserve({kind,ref,job,ph:user.ph,ip:null,limits})
        return {num}
      })
    }catch(e){
      if(e instanceof Problem)return {state:e.status===429?'limit':'off'}
      throw e
    }
    if(phone.state)return phone
    return {state:await dispatch(job,kind,phone.num)}
  }
  async function reconcile(){
    const now=clock()
    run('DELETE FROM codes WHERE expires<=?',now);run('DELETE FROM people WHERE until<=?',now)
    run('DELETE FROM consent WHERE expires<=?',now)
    run("UPDATE spend SET state='uncertain' WHERE state='reserved' AND at<?",now-2*MIN)
    run('UPDATE spend SET ip=NULL,ref=NULL,ph=NULL WHERE at<? AND (ref IS NOT NULL OR ph IS NOT NULL OR ip IS NOT NULL) AND next IS NULL',now-2*DAY)
    for(const row of all('SELECT * FROM spend WHERE next<=? AND sid IS NOT NULL ORDER BY next LIMIT 10',now)){
      try{
        const result=await carrier.query(row.kind,v.open('provider/'+row.job,row.sid))
        if(!result.sid||!isSid(row.kind,result.sid))throw Error('No receipt')
        record(row.job,result)
      }catch{
        run('UPDATE spend SET checks=checks+1,next=?,sid=CASE WHEN checks>=8 THEN NULL ELSE sid END WHERE job=?',row.checks>=8?null:now+30*MIN,row.job)
      }
    }
  }
  function summary(){
    return {...totals(),pendingExport:one('SELECT count(*) n FROM billing WHERE reported<revision').n,asOf:clock(),max:MAX,reservations:RESERVED,
      byKind:all('SELECT kind,count(*) n,sum(held) AS held,coalesce(sum(price),0) AS billed,count(price) AS priced,sum(CASE WHEN state IN (\'blocked\',\'failed\') THEN 1 ELSE 0 END) AS failed,sum(CASE WHEN state IN (\'reserved\',\'uncertain\') THEN 1 ELSE 0 END) AS unknown FROM spend GROUP BY kind'),
      byDay:all('SELECT CAST(at/86400000 AS INTEGER) day,coalesce(sum(price),0) billed,sum(held) held,count(*) n FROM spend WHERE at>? GROUP BY day ORDER BY day DESC',clock()-31*DAY),
      verified:one('SELECT count(*) n FROM people WHERE until>?',clock()).n}
  }
  return {db,all,one,clock,profile,request,verify,consent,remove,send,summary,reconcile,flush}
}
module.exports={provider,phoneStore,destination,bodyFor,RESERVED,MAX,CONSENT}
