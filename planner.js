'use strict'
const {DatabaseSync}=require('node:sqlite')
const {MIN,HOUR,DAY,Problem,check,text,bool,dict,id,vault,sourceUrl,validSnow,validId}=require('./util')
const {zone,parseWhen,options,nextAfter,snoozeTime}=require('./time')
// The public build cannot be switched into SMS mode by a request or
// dashboard edit. Activation requires an approved campaign and a new release.
const SMS_ENABLED=false
const LIMITS={
  active:[50,1,250,'Active reminders per person'],
  create:[30,1,100,'New reminders per person / day'],
  change:[80,2,250,'Edits and snoozes per person / day'],
  dm:[60,1,200,'Reminder DMs per person / day'],
  dmburst:[8,1,20,'Reminder DMs per person / 10 min'],
  repeats:[2,0,2,'Follow-up DMs per reminder'],
  phone:[1,0,1,'Phone delivery'],
  verify:[2,0,3,'Verification calls per person or number / day'],
  sms:SMS_ENABLED?[3,0,10,'Reminder texts per person or number / day']:[0,0,0,'SMS paused · per person'],
  call:[1,0,3,'Important and test calls per person or number / day'],
  allVerify:[8,0,30,'Verification calls across the app / day'],
  allSms:SMS_ENABLED?[25,0,80,'Reminder texts across the app / day']:[0,0,0,'SMS paused · all users'],
  allCall:[6,0,25,'Important and test calls across the app / day'],
  dayCents:[150,0,1000,'Phone budget / rolling day (US cents)'],
  capCents:[1000,0,1000,'Total phone budget (US cents)']
}
const defaults=Object.fromEntries(Object.entries(LIMITS).map(([k,v])=>[k,v[0]]))
function validateLimits(limits){
  dict(limits,Object.keys(LIMITS))
  for(const [k,[,lo,hi,label]]of Object.entries(LIMITS)){
    const v=limits[k];check(Number.isSafeInteger(v)&&v>=lo&&v<=hi,label+' must be between '+lo+' and '+hi+'.')
  }
  return limits
}
function database(file){
  const db=new DatabaseSync(file,{allowExtension:false})
  db.exec('PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON; PRAGMA busy_timeout=3000; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA journal_mode=WAL;')
  function one(q,...p){return db.prepare(q).get(...p)}
  function all(q,...p){return db.prepare(q).all(...p)}
  function run(q,...p){return db.prepare(q).run(...p)}
  function tx(fn){db.exec('BEGIN IMMEDIATE')
    try{const result=fn();if(result?.then)throw Error('Async transaction');db.exec('COMMIT');return result}
    catch(e){db.exec('ROLLBACK');throw e}
  }
  return {db,one,all,run,tx}
}
function planner(file,key,clock=Date.now) {
  const {db,one,all,run,tx}=database(file),v=vault(key)
  db.exec([
   'CREATE TABLE IF NOT EXISTS members(uid TEXT PRIMARY KEY,identity TEXT NOT NULL,zone TEXT,installed INTEGER DEFAULT 0,enabled INTEGER DEFAULT 1,follow INTEGER DEFAULT 2,callDelay INTEGER DEFAULT 5,created INTEGER,seen INTEGER,dmState TEXT DEFAULT "unknown")'.replace('"unknown"',"'unknown'"),
   'CREATE TABLE IF NOT EXISTS reminders(id TEXT PRIMARY KEY,uid TEXT NOT NULL REFERENCES members ON DELETE CASCADE,body TEXT NOT NULL,version INTEGER NOT NULL,created INTEGER NOT NULL,due INTEGER NOT NULL,anchor INTEGER NOT NULL,zone TEXT NOT NULL,rule TEXT NOT NULL,next INTEGER,important INTEGER NOT NULL,escalate INTEGER NOT NULL,phone INTEGER NOT NULL,erase INTEGER NOT NULL)',
   'CREATE INDEX IF NOT EXISTS by_user ON reminders(uid,due)',
   'CREATE INDEX IF NOT EXISTS by_next ON reminders(next)',
   'CREATE INDEX IF NOT EXISTS by_erase ON reminders(erase)',
   'CREATE TABLE IF NOT EXISTS queue(job TEXT PRIMARY KEY,rid TEXT NOT NULL REFERENCES reminders ON DELETE CASCADE,version INTEGER NOT NULL,kind TEXT NOT NULL,at INTEGER NOT NULL,ready INTEGER NOT NULL,tries INTEGER DEFAULT 0,state TEXT NOT NULL,lease INTEGER,UNIQUE(rid,version,kind))',
   'CREATE INDEX IF NOT EXISTS due_queue ON queue(state,ready)',
   'CREATE TABLE IF NOT EXISTS drafts(id TEXT PRIMARY KEY,uid TEXT REFERENCES members ON DELETE CASCADE,body TEXT NOT NULL,expires INTEGER NOT NULL)',
   'CREATE INDEX IF NOT EXISTS drafts_user ON drafts(uid,expires)',
   'CREATE TABLE IF NOT EXISTS hits(uid TEXT NOT NULL,kind TEXT NOT NULL,at INTEGER NOT NULL)',
   'CREATE INDEX IF NOT EXISTS quotas ON hits(uid,kind,at)',
   'CREATE TABLE IF NOT EXISTS counts(day INTEGER,name TEXT,n INTEGER,PRIMARY KEY(day,name))',
   'CREATE TABLE IF NOT EXISTS handled(tag TEXT PRIMARY KEY,expire INTEGER NOT NULL)',
   'CREATE TABLE IF NOT EXISTS erase_phone(uid TEXT PRIMARY KEY,requested INTEGER)',
   'CREATE TABLE IF NOT EXISTS grants(uid TEXT PRIMARY KEY REFERENCES members(uid) ON DELETE CASCADE,at INTEGER NOT NULL)',
   'CREATE TABLE IF NOT EXISTS policy(k INTEGER PRIMARY KEY,rev INTEGER,config TEXT,changed INTEGER,via TEXT)',
   'CREATE TABLE IF NOT EXISTS revisions(rev INTEGER PRIMARY KEY,via TEXT,at INTEGER,touched TEXT)'
  ].join(';'))
  run('INSERT OR IGNORE INTO policy VALUES (1,1,?,?,?)',JSON.stringify(defaults),clock(),'initial')
  const uidFor=discordId=>{check(validSnow(discordId),'Discord account required.',401);return v.tag('member',discordId)}
  const phoneRef=uid=>v.tag('phone',uid)
  const get=uid=>one('SELECT * FROM members WHERE uid=?',uid)
  function enter(discordId,installed=false,granted=false){
    const uid=uidFor(discordId),now=clock()
    check(!one('SELECT 1 FROM erase_phone WHERE uid=?',uid),'Removal is in progress. Try again shortly.',409)
    const old=get(uid)
    if(!old)run('INSERT INTO members(uid,identity,installed,created,seen) VALUES(?,?,?,?,?)',uid,v.seal('identity/'+uid,discordId),+installed,now,now)
    else if(installed&&!old.installed||now-old.seen>HOUR)run('UPDATE members SET seen=?,installed=max(?,installed) WHERE uid=?',now,+installed,uid)
    if(granted)run('INSERT INTO grants VALUES(?,?) ON CONFLICT(uid) DO UPDATE SET at=excluded.at',uid,now)
    return uid
  }
  function who(uid){
    const r=get(uid);check(r,'Sign in again.',401);return v.open('identity/'+uid,r.identity)
  }
  function member(uid){
    const r=get(uid);check(r,'Sign in again.',401)
    return {zone:r.zone,follow:r.follow,callDelay:r.callDelay,enabled:!!r.enabled,installed:!!r.installed,dmState:r.dmState}
  }
  function preferences(uid,input){
    dict(input,['zone','follow','callDelay','enabled'])
    const row=member(uid)
    const z=input.zone!==undefined?zone(input.zone):row.zone
    const follow=input.follow??row.follow,delay=input.callDelay??row.callDelay
    check([0,1,2].includes(follow)&&[0,5,15].includes(delay),'Choose a valid follow-up option.')
    const enabled=bool(input.enabled,row.enabled)
    run('UPDATE members SET zone=?,follow=?,callDelay=?,enabled=?,seen=? WHERE uid=?',z,follow,delay,+enabled,clock(),uid)
    if(!enabled)run("UPDATE queue SET state='paused' WHERE state='waiting' AND at<=? AND rid IN(SELECT id FROM reminders WHERE uid=?)",clock(),uid)
    return member(uid)
  }
  function policy(){
    const {config,...row}=one('SELECT rev,config,via,changed FROM policy WHERE k=1')
    return {...row,limits:validateLimits({...defaults,...JSON.parse(config),...!SMS_ENABLED&&{sms:0,allSms:0}})}
  }
  function setLimits(data,via){
    dict(data,['rev','limits']);validateLimits(data.limits);check(['monitor','remind'].includes(via))
    return tx(()=>{
      const p=policy();check(data.rev===p.rev,'Limits changed in another tab. Reload before saving.',409)
      const keys=Object.keys(LIMITS).filter(k=>p.limits[k]!==data.limits[k])
      if(keys.length){
        const now=clock()
        run('UPDATE policy SET rev=rev+1,config=?,via=?,changed=? WHERE k=1',JSON.stringify(data.limits),via,now)
        run('INSERT INTO revisions VALUES(?,?,?,?)',p.rev+1,via,now,JSON.stringify(keys))
      }
      return policy()
    })
  }
  function inc(name,n=1){run('INSERT INTO counts VALUES(?,?,?) ON CONFLICT(day,name) DO UPDATE SET n=n+excluded.n',Math.floor(clock()/DAY),name,n)}
  function claim(tag){
    return !!run('INSERT OR IGNORE INTO handled VALUES(?,?)',v.tag('interaction',tag),clock()+30*MIN).changes
  }
  function hit(uid,kind,limit,period=DAY,add=true){
    const used=one('SELECT count(*) AS n FROM hits WHERE uid=? AND kind=? AND at>?',uid,kind,clock()-period).n
    if(used>=limit)return false
    if(add)run('INSERT INTO hits VALUES(?,?,?)',uid,kind,clock())
    return true
  }
  function draft(uid,info,ttl=20*MIN){
    const token=id();check(get(uid),'Sign in again.',401)
    run('DELETE FROM drafts WHERE id IN (SELECT id FROM drafts WHERE uid=? ORDER BY expires DESC LIMIT -1 OFFSET 11)',uid)
    run('INSERT INTO drafts VALUES (?,?,?,?)',token,uid,v.seal('draft/'+uid+'/'+token,info),clock()+ttl)
    return token
  }
  function readDraft(uid,token,remove=false){
    const r=validId(token)&&one('SELECT * FROM drafts WHERE id=? AND uid=? AND expires>?',token,uid,clock())
    check(r,'That form expired. Reopen the message or use /reminders.',404)
    const data=v.open('draft/'+uid+'/'+token,r.body)
    if(remove)run('DELETE FROM drafts WHERE id=?',token)
    return data
  }
  function read(uid,rid,version){
    const r=validId(rid)&&one('SELECT * FROM reminders WHERE id=? AND uid=?',rid,uid)
    check(r,'That reminder has already been removed.',404)
    check(version===undefined||r.version===version,'This reminder has changed. Open /reminders for its latest time.',409)
    return r
  }
  function details(r){return v.open('reminder/'+r.uid+'/'+r.id,r.body)}
  function project(r){
    const {note,src}=details(r)
    const statuses=all('SELECT kind,state FROM queue WHERE rid=? AND version=?',r.id,r.version)
    const state=Object.fromEntries(statuses.map(s=>[s.kind,s.state]))
    return {id:r.id,version:r.version,note,jump:sourceUrl(src),due:r.due,next:r.next,zone:r.zone,rule:r.rule,important:!!r.important,escalate:!!r.escalate,phone:!!r.phone,state,erase:r.erase}
  }
  function list(uid){
    return all('SELECT * FROM reminders WHERE uid=? AND erase>? ORDER BY due,id',uid,clock()).map(project)
  }
  function write(r,created=false){
    // Competing actions use an occurrence version. Old buttons never consume the next occurrence.
    const next=nextAfter(r,r.due),erase=r.rule==='once'?r.due+7*DAY:r.due+3660*DAY
    if(created)run('INSERT INTO reminders VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',r.id,r.uid,r.body,r.version,r.created,r.due,r.anchor,r.zone,r.rule,next,+r.important,+r.escalate,+r.phone,erase)
    else{
      run('DELETE FROM queue WHERE rid=?',r.id)
      run('UPDATE reminders SET version=?,due=?,anchor=?,zone=?,rule=?,next=?,important=?,escalate=?,phone=?,body=?,erase=? WHERE id=? AND uid=?',
        r.version,r.due,r.anchor,r.zone,r.rule,next,+r.important,+r.escalate,+r.phone,r.body,erase,r.id,r.uid)
    }
    const put=(kind,delay)=>{const at=r.due+delay*MIN
      run("INSERT INTO queue(job,rid,version,kind,at,ready,state) VALUES (?,?,?,?,?,?,'waiting')",id(),r.id,r.version,kind,at,at)
    }
    put('dm',0)
    if(r.escalate){put('again1',5);put('again2',15)}
    if(r.phone){if(SMS_ENABLED)put('sms',0);if(r.important)put('call',member(r.uid).callDelay)}
    return project(read(r.uid,r.id))
  }
  function create(uid,input,src=null){
    dict(input,['note','when','rule','important','escalate','phone'])
    const p=member(uid);check(p.installed,'Use /setup in Discord to connect your personal installation first.',409)
    const now=clock(),key=id(),time=parseWhen(input.when,p.zone,input.rule,now)
    const jump=sourceUrl(src),note=text(input.note??'',240,!!jump)||'Return to this message'
    const important=bool(input.important),escalate=bool(input.escalate,important)
    const body=v.seal('reminder/'+uid+'/'+key,{note,src})
    return tx(()=>{
      const limits=policy().limits
      check(one('SELECT count(*) n FROM reminders WHERE uid=?',uid).n<limits.active,'You’ve reached your active reminder limit. Remove a reminder first.',429)
      check(hit(uid,'create',limits.create),'You’ve reached your rolling 24-hour reminder limit.',429)
      const item=write({uid,id:key,created:now,version:1,body,...time,important,escalate,phone:bool(input.phone,true)},true)
      inc('created');return item
    })
  }
  function change(uid,input){
    dict(input,['id','version','action','note','when','rule','important','escalate','phone'])
    const {action,id:key,version}=input
    check(['done','cancel','snooze','reschedule','edit'].includes(action)&&Number.isInteger(version),'Choose an action on the latest reminder.')
    return tx(()=>{
      const r=read(uid,key,version),now=clock()
      inc(action)
      // A stale edit form must not keep a second copy of a completed note.
      for(const d of all('SELECT id,body FROM drafts WHERE uid=?',uid)){
        const form=v.open('draft/'+uid+'/'+d.id,d.body)
        if(form.edit?.id===key||form.nap?.id===key)run('DELETE FROM drafts WHERE uid=? AND id=?',uid,d.id)
      }
      if(action==='cancel'||action==='done'&&r.rule==='once'){
        run('DELETE FROM reminders WHERE id=?',key)
        run('DELETE FROM drafts WHERE uid=? AND expires<=?',uid,now)
        return null
      }
      if(action==='done')r.due=nextAfter(r,Math.max(r.due,now))
      else{
        check(hit(uid,'change',policy().limits.change),'Too many changes in 24 hours. You can still complete or cancel reminders.',429)
        const edit=action==='edit'
        if(action==='snooze'){
          r.due=snoozeTime(input.when,member(uid).zone||r.zone,r.due,now).due
        }else{
          if(input.when!==undefined&&input.when!==''){
            const t=parseWhen(input.when,member(uid).zone||r.zone,input.rule??r.rule,now)
            Object.assign(r,t)
          }else{
            check(edit,'Choose a new date or delay.')
            if(input.rule!==undefined&&input.rule!==r.rule){
              check(Object.hasOwn(options,input.rule),'Invalid repeat option.')
              r.rule=input.rule;r.anchor=r.due
            }
          }
          if(edit){
            const d=details(r)
            if(input.note!==undefined){d.note=text(input.note,240,!!d.src)||'Return to this message';r.body=v.seal('reminder/'+uid+'/'+key,d)}
            r.important=+bool(input.important,!!r.important)
            r.escalate=+bool(input.escalate,!!r.escalate)
            r.phone=+bool(input.phone,!!r.phone)
            check(r.due>now,'Set a future time when editing a due reminder.')
          }
        }
      }
      r.version++;return write(r)
    })
  }
  function advance(){
    const now=clock()
    for(const start of all('SELECT * FROM reminders WHERE next<=? ORDER BY next LIMIT 150',now)){
      const r={...start}
      let due=r.next
      if(nextAfter(r,due)<=now){
        // Collapse missed repeats to one current occurrence after a long outage.
        let lo=due,hi=now
        while(hi-lo>1){let mid=Math.floor((lo+hi)/2);if(nextAfter(r,mid)<=now)lo=mid;else hi=mid}
        due=nextAfter(r,lo)
      }
      r.due=due;r.version++
      tx(()=>{write(r);inc('advanced')})
    }
  }
  function erase(uid){
    run('INSERT OR REPLACE INTO erase_phone VALUES(?,?)',uid,clock())
    run('DELETE FROM members WHERE uid=?',uid)
    inc('deletedAccounts')
  }
  function purge(uid){return tx(()=>erase(uid))}
  function revokeGrant(uid,at){
    return tx(()=>{
      if(!claim('revoked/'+uid+'/'+at))return false
      const m=get(uid)
      if(!m||at<(one('SELECT at FROM grants WHERE uid=?',uid)?.at??m.created))return false
      erase(uid)
      inc('discord_revoked')
      return true
    })
  }
  function clear(){
    const now=clock()
    tx(()=>{
      run('DELETE FROM handled WHERE expire<=?',now)
      run('DELETE FROM drafts WHERE expires<=?',now)
      run('DELETE FROM reminders WHERE erase<=?',now)
      run('DELETE FROM hits WHERE at<=?',now-DAY)
      run('DELETE FROM counts WHERE day<?',Math.floor(now/DAY)-90)
      for(const {uid}of all('SELECT uid FROM members WHERE seen<? AND NOT EXISTS(SELECT 1 FROM reminders WHERE uid=members.uid) LIMIT 100',now-180*DAY)){
        run('INSERT OR IGNORE INTO erase_phone VALUES(?,?)',uid,now)
        run('DELETE FROM members WHERE uid=?',uid)
      }
    })
  }
  const cutoff=(q,kind)=>kind==='dm'?DAY:kind.startsWith('again')?4*MIN:2*MIN
  function claimJob(allowed=true){
    const now=clock()
    return tx(()=>{
      run("UPDATE queue SET state=CASE WHEN kind IN ('call','sms') THEN 'uncertain' ELSE 'waiting' END WHERE state='working' AND lease<?",now)
      for(const q of all("SELECT q.*,r.uid,r.next FROM queue q JOIN reminders r ON r.id=q.rid AND r.version=q.version WHERE q.state='waiting' AND q.ready<=? AND (r.next IS NULL OR r.next>?) AND (? OR q.kind IN ('sms','call')) ORDER BY q.ready,(q.kind='dm') DESC LIMIT 40",now,now,+allowed)){
        const limits=policy().limits,m=member(q.uid)
        function skip(reason){run('UPDATE queue SET state=? WHERE job=?',reason,q.job);inc(q.kind+'_'+reason)}
        if(!m.enabled){skip('paused');continue}
        if(now-q.at>cutoff(q,q.kind)){skip('missed');continue}
        if(q.kind.startsWith('again')&&Math.min(m.follow,limits.repeats)<Number(q.kind.at(-1))){skip('off');continue}
        const phone=['call','sms'].includes(q.kind)
        if(phone&&!limits.phone||q.kind==='sms'&&!SMS_ENABLED){skip('off');continue}
        if(!phone&&q.tries===0){
          if(!hit(q.uid,'dm',limits.dm,DAY,false)||!hit(q.uid,'dm',limits.dmburst,10*MIN,false)){skip('limit');continue}
          hit(q.uid,'dm',limits.dm)
        }
        run("UPDATE queue SET state='working',tries=tries+1,lease=? WHERE job=?",now+60*1000,q.job)
        return {...q,phone,tries:q.tries+1}
      }
      return null
    })
  }
  function current(q){
    if(!one("SELECT 1 FROM queue WHERE job=? AND state='working' AND tries=?",q.job,q.tries))return null
    const m=member(q.uid),l=policy().limits
    if(!m.enabled||q.phone&&!l.phone||q.kind.startsWith('again')&&Math.min(m.follow,l.repeats)<Number(q.kind.at(-1)))return null
    const r=read(q.uid,q.rid,q.version)
    if(r.next&&r.next<=clock())return null
    return project(r)
  }
  function finish(q,state){
    if(!one("SELECT 1 FROM queue WHERE job=? AND tries=? AND state='working'",q.job,q.tries))return
    const now=clock()
    if(!q.phone&&state==='retry'&&q.tries<4&&now<q.at+cutoff(q,q.kind)){
      run("UPDATE queue SET state='waiting',ready=? WHERE job=?",now+[0,4000,15000,45000][q.tries],q.job);return
    }
    if(state==='retry')state='failed'
    check(['sent','accepted','failed','uncertain','blocked','off','limit','quiet','unverified','paused','missed','expired'].includes(state))
    run('UPDATE queue SET state=? WHERE job=?',state,q.job)
    if(!q.phone&&['sent','blocked'].includes(state)){
      run('UPDATE members SET dmState=? WHERE uid=?',state,q.uid)
      if(state==='blocked')run("UPDATE queue SET state='blocked' WHERE rid=? AND kind IN ('again1','again2') AND state='waiting'",q.rid)
    }
    inc(q.kind+'_'+state)
  }
  function summary(){
    const now=clock(),since=Math.floor(now/DAY)-6
    const metrics=Object.fromEntries(all('SELECT name,sum(n) n FROM counts WHERE day>=? GROUP BY name',since).map(x=>[x.name,x.n]))
    return {...policy(),spec:LIMITS,metrics,
      people:one('SELECT count(*) n FROM members WHERE installed=1').n,
      active:one('SELECT count(*) n FROM reminders').n,
      overdue:one("SELECT count(*) n FROM queue WHERE state='waiting' AND ready<?",now-MIN).n,
      history:all('SELECT rev,via,at,touched FROM revisions ORDER BY rev DESC LIMIT 5').map(r=>({...r,touched:JSON.parse(r.touched)}))}
  }
  return {db,one,all,run,tx,clock,uidFor,phoneRef,enter,who,member,preferences,policy,setLimits,claim,hit,inc,draft,readDraft,read,details,project,list,create,change,advance,purge,revokeGrant,clear,claimJob,current,finish,summary}
}
module.exports={database,planner,SMS_ENABLED,LIMITS,defaults,validateLimits}
