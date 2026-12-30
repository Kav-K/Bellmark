'use strict'
// A separate Unix-socket service. No Discord credentials, content, message links,
// or Discord IDs are accepted. Only fixed verification and reminder templates.
const phoneNumber=require('libphonenumber-js/max')
const {randomInt}=require('node:crypto')
const {database,validateLimits}=require('./planner')
const {MIN,HOUR,DAY,Problem,check,bool,text,id,vault,same,validId}=require('./util')
const {DT,zone}=require('./time')
const PROGRAM='Bellmark', MAX=10000000, CONSENT='2026-12-30.b'
const VERIFY_RETRY_MS=15_000
const RESERVED={verify:60000,sms:50000,call:60000}
const validRef=r=>typeof r==='string'&&/^[a-zA-Z0-9_-]{43}$/.test(r)
const isVoice=(kind,channel)=>kind==='call'||kind==='verify'&&channel==='voice'
const isSid=(kind,sid,channel)=>typeof sid==='string'&&(isVoice(kind,channel)?/^CA[0-9a-f]{32}$/i:/^SM[0-9a-f]{32}$/i).test(sid)
function destination(raw){
  check(typeof raw==='string'&&raw.length<=24&&/^\+?[\d\s().-]+$/.test(raw),'Enter your own US or Canadian number.')
  const p=phoneNumber(raw,'CA')
  check(['US','CA'].includes(p?.country)&&p.isValid()&&['MOBILE','FIXED_LINE_OR_MOBILE'].includes(p.getType())&&
    /^\+1[2-9]\d{2}[2-9]\d{6}$/.test(p.number)&&!/^\+1(?:600|622|900|976|500|800|833|844|855|866|877|888)/.test(p.number)
    &&!/^\+1\d{3}(?:[2-9]11|976|900)/.test(p.number),
    'Enter a standard US or Canadian phone number. Premium, service, toll-free and other +1 destinations are unsupported.')
  return p.number
}
function canText(num,usApproved){
  return phoneNumber(num).country==='CA'||usApproved===true
}
const usNotice='Texting is paused. Verification and important reminders are available by call.'
function reservation(kind,num,via){
  if(isVoice(kind,via)){
    // Alaska and northern Canada have higher rates. One call is capped at 30s.
    if(num.startsWith('+1867'))return 300000
    if(num.startsWith('+1907'))return 150000
  }
  return RESERVED[kind]
}
function bodyFor(kind,code,channel='sms',test=false){
  if(kind==='verify'){
    check(/^\d{6}$/.test(code))
    if(channel==='voice'){
      const names=['zero','one','two','three','four','five','six','seven','eight','nine']
      const digits=[...code].map(d=>names[+d])
      const say=s=>'<Say language="en-US" voice="woman">'+s+'</Say>'
      const pause='<Pause length="1"/>'
      const triplets=say(digits.slice(0,3).join(', ')+'.')+pause+say(digits.slice(3).join(', ')+'.')
      return '<Response>'+say('This is Bellmark. Your verification code is.')+triplets+pause+say('Again.')+triplets+say('Enter this code only on Bellmark. Goodbye.')+'<Hangup/></Response>'
    }
    return 'Bellmark: '+code+' is your phone verification code. Expires in 5 minutes. Never share it. Reply STOP to unsubscribe.'
  }
  if(test&&kind==='sms')return 'Bellmark: This is the one-time reminder test you requested. Your text alerts can reach this phone. Reply STOP to unsubscribe.'
  if(test&&kind==='call')return '<Response><Say language="en-US" voice="woman">This is Bellmark. This is the one-time important reminder test you requested. Your phone can receive Bellmark calls. Goodbye.</Say><Hangup/></Response>'
  if(kind==='sms')return 'Bellmark by Kaveen: Your personal reminder is due. Open Discord to view it. Reply HELP for help or STOP to unsubscribe.'
  check(kind==='call')
  return '<Response><Say language="en-US" voice="woman">This is Bellmark, calling with an important reminder you requested. Please check your private Discord messages. To stop these calls, turn off phone alerts at remind dot kaveen k dot com. Goodbye.</Say><Hangup/></Response>'
}
function provider(cfg,fetchImpl=fetch){
  const {account,from,smsKey,smsSecret,voiceKey,voiceSecret,service}=cfg
  check(/^AC[\da-f]{32}$/i.test(account)&&/^\+1\d{10}$/.test(from)&&[smsKey,voiceKey].every(s=>/^SK[\da-f]{32}$/i.test(s))&&[smsSecret,voiceSecret].every(s=>s?.length>=16)&&(!service||/^MG[\da-f]{32}$/i.test(service)),'Carrier unavailable.',503)
  const smsEnabled=cfg.smsEnabled===true
  const usSms=smsEnabled&&!!service&&cfg.usSmsApproved===true
  const endpoint='https://api.twilio.com/2010-04-01/Accounts/'+account+'/'
  const auth=(sid,secret)=>'Basic '+Buffer.from(sid+':'+secret).toString('base64')
  const smsAuth=auth(smsKey,smsSecret),callAuth=auth(voiceKey,voiceSecret)
  async function request(kind,sid,params,channel){
    const calls=isVoice(kind,channel)
    if(sid)check(isSid(kind,sid,channel))
    const url=endpoint+(calls?'Calls':'Messages')+(sid?'/'+sid:'')+'.json'
    const r=await fetchImpl(url,{method:params?'POST':'GET',redirect:'error',cache:'no-store',headers:{Authorization:calls?callAuth:smsAuth,Accept:'application/json'},body:params&&new URLSearchParams(params),signal:AbortSignal.timeout(9000)})
    const data=await r.json()
    if(!r.ok)return {state:data.code===21610?'blocked':r.status>=500?'uncertain':'failed',why:Number(data.code)||r.status}
    const awaitingSender=!calls&&!data.from&&service&&data.messaging_service_sid===service&&['accepted','queued'].includes(data.status)
    if(data.account_sid!==account||!isSid(kind,data.sid,channel)||sid&&sid!==data.sid||(!awaitingSender&&data.from!==from)||params&&data.to!==params.To||!/^outbound/.test(data.direction||''))return {state:'uncertain'}
    const segments=!calls?+data.num_segments:0
    if(segments>1)return {state:'uncertain',invalidPrice:true}
    let micros=null
    if(data.price_unit==='USD'&&/^-?\d+(\.\d{1,8})?$/.test(String(data.price))){
      micros=Math.round(Math.abs(Number(data.price))*1000000)
      if(!Number.isSafeInteger(micros))return {state:'uncertain',invalidPrice:true}
    }
    const terminal=calls?['completed','busy','failed','no-answer','canceled']:['delivered','undelivered','failed','canceled','sent']
    const stopped=Number(data.error_code)===21610
    const state=stopped?'blocked':['failed','undelivered','busy','no-answer','canceled'].includes(data.status)?'failed':terminal.includes(data.status)?'sent':'accepted'
    return {sid:data.sid,state,segments:!calls&&segments===1?segments:null,price:terminal.includes(data.status)?micros:null,providerStatus:String(data.status).slice(0,20),why:Number(data.error_code)||null}
  }
  async function submit(kind,to,code,channel='sms',test=false){
    check(destination(to)===to&&to!==from,'Invalid recipient.')
    check(['sms','voice'].includes(channel)&&(!test||kind!=='verify'))
    const calls=isVoice(kind,channel)
    if(!calls)check(smsEnabled&&canText(to,usSms),usNotice,409)
    const fixed=bodyFor(kind,code,channel,test)
    const params={From:from,To:to}
    if(calls)Object.assign(params,{Twiml:fixed,Timeout:'18',TimeLimit:'30',Record:'false'})
    else{
      check(fixed.length<=150&&/^[\x20-\x7E]+$/.test(fixed),'SMS must fit one segment.')
      Object.assign(params,{Body:fixed,ValidityPeriod:kind==='verify'?'240':'90',SmartEncoded:'false'})
      if(service)params.MessagingServiceSid=service
    }
    return request(kind,null,params,channel)
  }
  return {submit,usSms,smsEnabled,query:(kind,sid,channel)=>request(kind,sid,null,channel)}
}
function phoneStore(file,key,carrier,clock=Date.now){
  const {db,one,all,run,tx}=database(file),v=vault(key)
  db.exec([
    'CREATE TABLE IF NOT EXISTS people(ref TEXT PRIMARY KEY,ph TEXT UNIQUE,num TEXT,verified INTEGER,until INTEGER,sms INTEGER,calls INTEGER,urgent INTEGER,zone TEXT,updated INTEGER)',
    'CREATE TABLE IF NOT EXISTS codes(ref TEXT PRIMARY KEY,ph TEXT,num TEXT,mac TEXT,expires INTEGER,tries INTEGER,requested INTEGER,challenge TEXT)',
    'CREATE INDEX IF NOT EXISTS otp_phone ON codes(ph)',
    'CREATE TABLE IF NOT EXISTS consent(seq INTEGER PRIMARY KEY,ph TEXT,ref TEXT,at INTEGER,event TEXT,policy TEXT,expires INTEGER)',
    'CREATE TABLE IF NOT EXISTS spend(job TEXT PRIMARY KEY,kind TEXT,ref TEXT,ph TEXT,ip TEXT,at INTEGER,held INTEGER,price INTEGER,sid TEXT,state TEXT,checks INTEGER,next INTEGER,why INTEGER)',
    'CREATE TABLE IF NOT EXISTS delivery_details(job TEXT PRIMARY KEY REFERENCES spend(job) ON DELETE CASCADE,channel TEXT NOT NULL,sample INTEGER NOT NULL,status TEXT)',
    'CREATE INDEX IF NOT EXISTS spend_ref ON spend(ref,at)',
    'CREATE INDEX IF NOT EXISTS spend_num ON spend(ph,at)',
    'CREATE INDEX IF NOT EXISTS spend_checks ON spend(next)',
    'CREATE TABLE IF NOT EXISTS billing(job TEXT PRIMARY KEY,resource TEXT,segments INTEGER,revision INTEGER DEFAULT 1,reported INTEGER DEFAULT 0)',
    'CREATE TABLE IF NOT EXISTS safe(k INTEGER PRIMARY KEY,reason TEXT)',
    'CREATE TABLE IF NOT EXISTS suppressed(ph TEXT PRIMARY KEY,at INTEGER)'
  ].join(';'))
  const smsEnabled=carrier.smsEnabled===true,usSms=smsEnabled&&carrier.usSms===true
  function valid(ref){check(validRef(ref),'Invalid phone profile.')}
  function log(ref,ph,event){
    run('INSERT INTO consent(ph,ref,at,event,policy,expires) VALUES(?,?,?,?,?,?)',ph,ref,clock(),event,CONSENT,clock()+180*DAY)
  }
  function consent(ref,info){
    valid(ref);const current=one('SELECT * FROM people WHERE ref=? AND until>?',ref,clock())
    check(current,'Verify your number first.',409)
    if(info.sms)check(smsEnabled&&canText(v.open('contact/'+ref,current.num),usSms),usNotice,409)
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
    const code=one('SELECT expires,requested FROM codes WHERE ref=? AND expires>?',ref,clock())
    const since=clock()-DAY
    const recent=all("SELECT s.kind,s.at,s.state,d.channel,d.status,d.sample FROM spend s JOIN delivery_details d ON s.job=d.job WHERE s.ref=? AND s.at>? ORDER BY s.at DESC LIMIT 6",ref,since).map(o=>({...o,sample:!!o.sample}))
    const base={smsEnabled,usSms,pending:code?.expires||null,retryMs:code?Math.max(0,code.requested+VERIFY_RETRY_MS-clock()):0,recent}
    if(!r)return {...base,verified:false}
    const num=v.open('contact/'+ref,r.num),last=num.slice(-4),smsAvailable=smsEnabled&&canText(num,usSms)
    return {...base,verified:true,last,smsAvailable,sms:smsAvailable&&!!r.sms,calls:!!r.calls,urgent:!!r.urgent,zone:r.zone,until:r.until,pending:code?.expires||null}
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
  function reserve({job,kind,ref,ph,ip,limits,num,channel,test=false}){
    validateLimits(limits);valid(ref);check(validId(job)&&Object.hasOwn(RESERVED,kind))
    check(channel==='voice'||channel==='sms')
    if(channel==='sms')check(smsEnabled&&canText(num,usSms),usNotice,409)
    const now=clock(),held=reservation(kind,num,channel),money=totals()
    check(!money.stopped&&limits.phone===1,'Phone delivery is paused.',503)
    check(money.committed+held<=Math.min(MAX,limits.capCents*10000)&&money.day+held<=limits.dayCents*10000,
      'The shared phone budget is fully reserved. Discord reminders still work.',429)
    const ceiling={verify:limits.allVerify,sms:limits.allSms,call:limits.allCall}[kind]
    const usage=one('SELECT count(*) n,coalesce(sum(ref=? OR ph=?),0) AS personal,coalesce(sum(ip=?),0) AS network,max(CASE WHEN ref=? OR ph=? THEN at END) AS last FROM spend WHERE kind=? AND at>?',ref,ph,ip,ref,ph,kind,now-DAY)
    check(usage.n<ceiling&&usage.personal<limits[kind]&&(kind!=='verify'||usage.network<4),'Daily phone limit reached. You can still use Discord.',429)
    if(usage.last!=null){
      const interval=kind==='call'?HOUR:kind==='verify'?VERIFY_RETRY_MS:2*MIN
      const remaining=interval-(now-usage.last)
      if(remaining>0)throw new Problem(kind==='verify'?'Try another verification call in '+Math.ceil(remaining/1000)+' seconds.':'Please wait before using phone delivery again.',429)
    }
    check(!one('SELECT 1 FROM spend WHERE job=?',job),'Already reserved.',409)
    check(!one('SELECT 1 FROM suppressed WHERE ph=?',ph),'This number is opted out.',409)
    run("INSERT INTO spend(job,kind,ref,ph,ip,at,held,state,checks) VALUES (?,?,?,?,?,?,?,'reserved',0)",job,kind,ref,ph,ip,now,held)
    run('INSERT INTO delivery_details(job,channel,sample) VALUES (?,?,?)',job,channel,+test)
  }
  function record(job,result){
    return tx(()=>{
      const r=one('SELECT * FROM spend WHERE job=?',job)
      if(!r)return 'off'
      const price=Number.isSafeInteger(result.price)&&result.price>=0?result.price:r.price??null
      let held=r.held
      if(result.invalidPrice||price!==null&&price>held){
        run("INSERT OR REPLACE INTO safe VALUES(1,'price review')")
        held=Math.max(held,price||0)
      }
      // Provider prices can exclude carrier charges, taxes and opt-out traffic.
      // Keep the original conservative reservation for the lifetime cap.
      const sid=result.sid?v.seal('provider/'+job,result.sid):r.sid
      const safeStatuses=['queued','accepted','scheduled','ringing','in-progress','completed','busy','canceled','no-answer','sending','sent','delivered','undelivered','failed']
      if(safeStatuses.includes(result.providerStatus))run('UPDATE delivery_details SET status=? WHERE job=?',result.providerStatus,job)
      // A carrier can initially say "sent" and later return an undelivered receipt.
      const needsReceipt=price===null||result.providerStatus==='sent'&&r.checks<4
      const next=needsReceipt&&sid&&r.checks<9?clock()+[10000,25000,MIN,3*MIN,8*MIN,30*MIN,2*HOUR,8*HOUR,DAY][r.checks]:null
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
  async function dispatch(job,kind,num,code,channel,test=false){
    let result
    try{result=await carrier.submit(kind,num,code,channel,test)}catch{result={state:'uncertain'}}
    return record(job,result)
  }
  async function request({ref,number,ip,confirm,limits,channel='voice'}){
    valid(ref);check(validRef(ip)&&confirm===true,'Confirm that you own this number and want a single verification code.')
    check(['sms','voice'].includes(channel),'Choose a verification method.')
    const num=destination(number),ph=v.tag('phone',num)
    const requested=clock(),job=id(),code=String(randomInt(0,1000000)).padStart(6,'0')
    const mac=v.tag('code',ref+':'+job+':'+code)
    tx(()=>{
      check(!one('SELECT 1 FROM people WHERE ph=? AND ref<>? AND until>?',ph,ref,clock()),'Unable to verify this number. Try another number you own.',409)
      reserve({job,kind:'verify',ph,ref,ip,limits,num,channel})
      log(ref,ph,'requested-'+channel)
      run('DELETE FROM codes WHERE ph=? OR ref=?',ph,ref)
      run('INSERT INTO codes VALUES (?,?,?,?,?,0,?,?)',ref,ph,v.seal('pending/'+ref,num),mac,requested+5*MIN,requested,job)
    })
    const state=await dispatch(job,'verify',num,code,channel)
    if(!['sent','accepted','uncertain'].includes(state)){
      run('DELETE FROM codes WHERE challenge=?',job)
      throw new Problem(state==='blocked'?'This number is opted out. Manage consent with your carrier.':'The provider could not send the code. Please use Discord for now.',503)
    }
    return {pending:requested+5*MIN,retryMs:Math.max(0,requested+VERIFY_RETRY_MS-clock()),channel,uncertain:state==='uncertain'}
  }
  function verify({ref,code,zone:z}){
    valid(ref);check(typeof code==='string'&&/^\d{6}$/.test(code),'Enter the six-digit code.')
    z=zone(z)
    const c=one('SELECT * FROM codes WHERE ref=? AND expires>? AND tries<5',ref,clock())
    const correct=c&&same(c.mac,v.tag('code',ref+':'+c.challenge+':'+code))
    if(!correct){
      run('UPDATE codes SET tries=tries+1 WHERE ref=?',ref)
      run('DELETE FROM codes WHERE ref=? AND tries>=5',ref)
      throw new Problem('The code is incorrect or expired. Check the digits you heard or request another call.')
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
  function send(data){return deliver(data,false)}
  function sample({ref,kind,limits,confirm}){
    check(confirm===true&&kind==='call','Confirm this single test call.')
    return deliver({ref,kind,job:id(),at:clock(),limits},true)
  }
  async function deliver({kind,ref,job,at,limits},test){
    valid(ref);check(validId(job)&&['sms','call'].includes(kind)&&Number.isSafeInteger(at))
    const now=clock()
    if(at>now+3000||at<now-2*MIN)return {state:'missed'}
    let phone
    try{
      phone=tx(()=>{
        const user=one('SELECT * FROM people WHERE ref=? AND until>?',ref,now)
        if(!user)return {state:'unverified'}
        if(user.updated>at)return {state:'off'}
        if(!test){
          if(!(kind==='call'?user.calls:user.sms))return {state:'off'}
          const t=DT(now,user.zone)
          if(kind==='call'&&!user.urgent&&(t.weekday>5?(t.hour<10||t.hour>=18):(t.hour<9||t.hour>=21)))return {state:'quiet'}
          if(kind==='sms'&&(t.hour<8||t.hour>=21))return {state:'quiet'}
        }
        const num=v.open('contact/'+ref,user.num)
        const channel=kind==='call'?'voice':'sms'
        reserve({kind,ref,job,ph:user.ph,ip:null,limits,num,channel,test})
        if(test)log(ref,user.ph,'single-'+kind)
        return {num,channel}
      })
    }catch(e){
      if(!test&&e instanceof Problem)return {state:e.status===429?'limit':'off'}
      throw e
    }
    if(phone.state)return phone
    return {state:await dispatch(job,kind,phone.num,null,phone.channel,test)}
  }
  async function reconcile(){
    const now=clock()
    run('DELETE FROM codes WHERE expires<=?',now);run('DELETE FROM people WHERE until<=?',now)
    run('DELETE FROM consent WHERE expires<=?',now)
    run("UPDATE spend SET state='uncertain' WHERE state='reserved' AND at<?",now-2*MIN)
    run('UPDATE spend SET ip=NULL,ref=NULL,ph=NULL WHERE at<? AND (ref IS NOT NULL OR ph IS NOT NULL OR ip IS NOT NULL) AND next IS NULL',now-2*DAY)
    for(const row of all('SELECT * FROM spend WHERE next<=? AND sid IS NOT NULL ORDER BY next LIMIT 10',now)){
      try{
        const channel=one('SELECT channel FROM delivery_details WHERE job=?',row.job)?.channel||(row.kind==='call'?'voice':'sms')
        const sid=v.open('provider/'+row.job,row.sid)
        const result=await carrier.query(row.kind,sid,channel)
        if(result.sid!==sid||!isSid(row.kind,result.sid,channel))throw Error('No receipt')
        record(row.job,result)
      }catch{
        run('UPDATE spend SET checks=checks+1,next=?,sid=CASE WHEN checks>=8 THEN NULL ELSE sid END WHERE job=?',row.checks>=8?null:now+(row.checks<3?MIN:30*MIN),row.job)
      }
    }
  }
  function summary(){
    return {...totals(),usSms,smsEnabled,pendingExport:one('SELECT count(*) n FROM billing WHERE reported<revision').n,asOf:clock(),max:MAX,reservations:RESERVED,
      byKind:all('SELECT kind,count(*) n,sum(held) AS held,coalesce(sum(price),0) AS billed,count(price) AS priced,sum(CASE WHEN state IN (\'blocked\',\'failed\') THEN 1 ELSE 0 END) AS failed,sum(CASE WHEN state IN (\'reserved\',\'uncertain\') THEN 1 ELSE 0 END) AS unknown FROM spend GROUP BY kind'),
      byDay:all('SELECT CAST(at/86400000 AS INTEGER) day,coalesce(sum(price),0) billed,sum(held) held,count(*) n FROM spend WHERE at>? GROUP BY day ORDER BY day DESC',clock()-31*DAY),
      verified:one('SELECT count(*) n FROM people WHERE until>?',clock()).n}
  }
  return {db,all,one,clock,profile,request,verify,consent,remove,send,sample,summary,reconcile,flush}
}
module.exports={provider,phoneStore,destination,bodyFor,RESERVED,MAX,CONSENT}
