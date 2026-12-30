'use strict'
const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto')
const {id,MIN,HOUR,DAY}=require('../util')
const {defaults}=require('../planner')
const {destination,provider,phoneStore,RESERVED,bodyFor}=require('../phone')
const num='+14165550127',num2='+16045550138',z='America/Toronto'
function rig(t,carrier){
  const a=id(32),b=id(32),ip=id(32),out=[]
  let now=Date.parse('2026-12-30T16:00Z'),cnt=0
  const mock={async submit(kind,to,code){out.push({kind,to,code});return {state:'accepted',sid:(kind==='call'?'CA':'SM')+String(++cnt).padStart(32,'0')}},async query(kind,sid){return {sid,state:'sent',price:kind==='call'?14000:8300}}}
  const p=phoneStore(':memory:',crypto.randomBytes(32),carrier||mock,()=>now)
  t.after(()=>p.db.close())
  const ask=(ref=a,number=num,limits=defaults)=>p.request({ref,ip,number,limits,confirm:true})
  const verify=async()=>{await ask();return p.verify({ref:a,code:out.at(-1).code,zone:z})}
  const enable=async()=>{await verify();return p.consent(a,{sms:true,calls:true,zone:z,confirm:true})}
  const send=(kind='sms',ref=a,limits=defaults,job=id())=>p.send({kind,ref,at:now,limits,job})
  return {p,ask,verify,enable,send,out,a,b,ip,hop:ms=>now+=ms}
}
test('only standard CA destinations permitted, no short codes, premium, US, Canada North or foreign',()=>{
  assert.equal(destination('416-555-0127'),num)
  assert.equal(destination('(604) 555-0138'),num2)
  for(const s of ['911','+19005550127','+18005550111','+14169760122','+14155550111','+18675550120','+442079460000','+14165550127,11','+14165550127ext22'])assert.throws(()=>destination(s),undefined,s)
  for(const k of ['sms','verify'])assert.ok(bodyFor(k,'123456').length<=150)
})
test('verification, separate consents and revocation are enforced before delivery',async t=>{
  const {p,a,b,out,send,verify,hop}=rig(t)
  assert.deepEqual(await send('call'),{state:'unverified'})
  const contact=await verify();assert.equal(contact.verified,true);assert.ok(!contact.sms&&!contact.calls)
  assert.equal((await send('sms')).state,'off')
  assert.throws(()=>p.verify({ref:a,zone:z,code:out[0].code}));assert.throws(()=>p.consent(a,{calls:true,zone:z}))
  p.consent(a,{sms:true,confirm:true,zone:z})
  assert.equal((await send('call')).state,'off');assert.equal((await send('sms')).state,'accepted')
  assert.equal((await send('sms',b)).state,'unverified')
  assert.equal((await send('sms')).state,'limit')
  hop(3*MIN)
  p.consent(a,{sms:false,calls:true,zone:z,confirm:true})
  assert.equal((await send('sms')).state,'off');assert.equal((await send('call')).state,'accepted')
  assert.equal((await send('call')).state,'limit')
  assert.equal(out.length,3);assert.equal(p.summary().billed,0);assert.equal(p.summary().committed,170000)
  hop(2*MIN);await p.reconcile();assert.equal(p.summary().billed,30600);assert.equal(p.summary().committed,170000)
  assert.ok(!JSON.stringify(p.summary()).includes(num));assert.ok(!JSON.stringify(p.summary()).includes(a))
  assert.ok(!JSON.stringify(p.all('select * from people')).includes(num))
  p.remove(a);assert.equal((await send()).state,'unverified')
  hop(3*DAY);await p.reconcile();assert.equal(p.one('select count(*) n from spend where ph is not null').n,0)
})
test('OTP cannot be replayed, shared or guessed indefinitely',async t=>{
  const {p,ask,a,b,out,hop}=rig(t)
  await ask()
  const code=out[0].code
  assert.throws(()=>p.verify({ref:b,code,zone:z}))
  for(let i=0;i<5;i++)assert.throws(()=>p.verify({ref:a,code:code==='111111'?'222222':'111111',zone:z}))
  assert.throws(()=>p.verify({ref:a,code,zone:z}))
  await assert.rejects(ask(b,num));await assert.rejects(ask(a,num2))
  hop(3*MIN);await ask();hop(6*MIN)
  assert.throws(()=>p.verify({ref:a,code:out[1].code,zone:z}))
  await assert.rejects(ask(a));await assert.rejects(ask(b,num));assert.equal(out.length,2)
})
test('unconfirmed requests stay reserved and can never be billed twice for the same job',async t=>{
  const {p,a,hop,ask}=rig(t,{async submit(){throw Error('network')}})
  await ask();assert.equal(p.summary().committed,60000);assert.equal(p.summary().byKind[0].unknown,1)
  hop(DAY*2);await assert.rejects(ask(a,num,{...defaults,capCents:10}))
  await assert.rejects(ask(a,num,{...defaults,capCents:1001}))
  await assert.rejects(ask(a,num,{...defaults,dayCents:5}))
  assert.equal(p.summary().n,1)
})
test('simultaneous verification requests cannot exceed the lifetime or rolling budget',async t=>{
  const {p,ask,a,b,out}=rig(t)
  const l={...defaults,capCents:6}
  const results=await Promise.allSettled([ask(a,num,l),ask(b,num2,l)])
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);assert.equal(out.length,1);assert.equal(p.summary().committed,60000)
})
test('night calls are opt-in only, settings expire, repeated jobs are suppressed',async t=>{
  const {p,a,enable,out,send,hop}=rig(t);await enable()
  hop(12*HOUR)
  assert.equal((await send('call')).state,'quiet');assert.equal((await send('sms')).state,'quiet')
  p.consent(a,{sms:true,calls:true,urgent:true,zone:z,confirm:true})
  const job=id()
  assert.equal((await send('call',a,defaults,job)).state,'accepted')
  hop(25*HOUR);assert.equal((await send('call',a,defaults,job)).state,'off')
  hop(91*DAY);assert.equal((await send()).state,'unverified');assert.equal(out.length,2)
})
test('opt-outs suppress future attempts and price anomalies stop new spending',async t=>{
  let code
  const {p,a,verify,ask,b}=rig(t,{async submit(k,num,c){code=c;return {state:'blocked'}}})
  await assert.rejects(ask());assert.equal(p.profile(a).verified,false)
  assert.throws(()=>p.verify({ref:a,code,zone:z}));await assert.rejects(ask(b,num))
  const r=rig(t,{async submit(){return {state:'sent',price:999999}}})
  await r.ask();assert.equal(r.p.summary().stopped,true);await assert.rejects(r.ask(r.b,num2))
})
test('provider request body is fixed, no Discord identifiers, no recording, bounded duration, no redirects',async t=>{
  const base={from:'+12125550101',account:'AC'+'a'.repeat(32),smsKey:'SK'+'b'.repeat(32),smsSecret:'mock-secret-123456',voiceKey:'SK'+'c'.repeat(32),voiceSecret:'mock-secret-123457',service:'MG'+'d'.repeat(32)}
  const posts=[]
  const client=provider(base,async(url,options)=>{
    const p=Object.fromEntries(options.body)
    posts.push(p)
    assert.equal(options.redirect,'error');assert.ok(url.startsWith('https://api.twilio.com/2010-04-01/Accounts/'))
    return {ok:true,json:async()=>({sid:(p.Twiml?'CA':'SM')+'e'.repeat(32),account_sid:base.account,from:base.from,to:num,direction:'outbound-api',status:'queued'})}
  })
  for(const kind of ['verify','sms','call'])assert.equal((await client.submit(kind,num,'123456')).state,'accepted')
  assert.equal(posts[1].From,posts[2].From)
  assert.equal(posts[2].TimeLimit,'30');assert.equal(posts[2].Record,'false');assert.ok(!posts[2].Twiml.includes('123456'));assert.ok(posts[2].Twiml.includes('<Hangup/>'))
  assert.ok(!posts[1].Body.includes('123456'))
  await assert.rejects(client.submit('call','+14155550133'));assert.equal(posts.length,3)
})

test('remote accounting facts contain no phone, code, account reference or reminder. Updates preserve the original identity',async t=>{
  const {p,a,ask,out,hop}=rig(t)
  await ask()
  const events=[],capture={emit:async item=>events.push(item)}
  assert.equal(p.summary().pendingExport,1)
  await assert.rejects(p.flush({emit:async()=>{throw Error('unavailable')}}))
  assert.equal(p.summary().pendingExport,1)
  await p.flush(capture);await p.flush(capture)
  assert.equal(events.length,1);assert.equal(events[0].price,null)
  for(const s of [a,num])assert.ok(!JSON.stringify(events[0]).includes(s))
  assert.ok(!Object.hasOwn(events[0],'code'));assert.equal(p.summary().pendingExport,0)
  hop(2*MIN);await p.reconcile();await p.flush(capture)
  assert.equal(events.length,2);assert.equal(events[0].sid,events[1].sid);assert.equal(events[1].price,8300)
})
