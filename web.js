'use strict'
const http=require('node:http'),fs=require('node:fs'),path=require('node:path')
const {isIP}=require('node:net')
const {APP,ORIGIN,MIN,HOUR,DAY,Problem,check,dict,id,hash,same,vault,validId,validSnow,sourceUrl,notice}=require('./util')
const {SMS_ENABLED}=require('./planner')
const {revocation}=require('./events')
const {proof}=require('./runtime')
const {previewTime,snoozeTime}=require('./time')
const {rpc,read,json}=require('./rpc')
const COOKIE='__Host-bellmark',FLOW='__Host-bellmark_flow',CALLBACK=ORIGIN+'/discord/callback'
const tokenish=s=>typeof s==='string'&&/^[\w-]{43}$/.test(s)
function cookie(req,name){
  const pairs=(req.headers.cookie||'').split(';').map(x=>x.trim()).filter(s=>s.startsWith(name+'='))
  const value=pairs[0]?.slice(name.length+1)
  return pairs.length===1&&tokenish(value)?value:''
}
const setCookie=(name,value,lax=false,seconds=12*3600)=>name+'='+value+'; Path=/; HttpOnly; Secure; SameSite='+(lax?'Lax':'Strict')+'; Max-Age='+seconds
function redirect(res,url){res.statusCode=303;res.setHeader('Location',url);res.end()}
function headers(res){
  const values={
    'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY',
    'Permissions-Policy':'camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()',
    'Cross-Origin-Resource-Policy':'same-origin','Cross-Origin-Opener-Policy':'same-origin',
    'Content-Security-Policy':"default-src 'none'; style-src 'self'; font-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    'Cache-Control':'private, no-store','CDN-Cache-Control':'no-store','Cloudflare-CDN-Cache-Control':'no-store','X-Robots-Tag':'noindex, nofollow'
  }
  for(const [key,value]of Object.entries(values))res.setHeader(key,value)
}
function authenticator({planner:p,fetchImpl=fetch,clock=p.clock}){
  const sessions=new Map(),flows=new Map()
  function expire(){
    let now=clock()
    for(const [key,s]of sessions)if(s.expire<=now||s.last<now-2*HOUR)sessions.delete(key)
    for(const [key,s]of flows)if(s.expire<=now)flows.delete(key)
  }
  function session(req){
    const raw=cookie(req,COOKIE);if(!raw)return null
    const key=hash(raw),s=sessions.get(key)
    if(!s)return null
    if(s.expire<=clock()||s.last<clock()-2*HOUR){sessions.delete(key);return null}
    s.last=clock();return s
  }
  function revoke(uid){
    for(const [key,s]of sessions)if(s.uid===uid)sessions.delete(key)
  }
  function logout(req,res){sessions.delete(hash(cookie(req,COOKIE)));res.setHeader('Set-Cookie',setCookie(COOKIE,'',false,0))}
  function start(req,res,install){
    expire();check(flows.size<1500,'Too many sign-ins. Please wait.',429)
    const binding=cookie(req,FLOW)||id(32),state=id(32),verifier=id(32)
    flows.set(hash(state),{binding:hash(binding),verifier,expire:clock()+10*MIN,install})
    const params=new URLSearchParams({client_id:APP,redirect_uri:CALLBACK,response_type:'code',scope:install?'identify applications.commands':'identify',state,code_challenge_method:'S256',code_challenge:hash(verifier)})
    if(install)params.set('integration_type','1')
    res.setHeader('Set-Cookie',setCookie(FLOW,binding,true,600))
    redirect(res,'https://discord.com/oauth2/authorize?'+params)
  }
  async function finish(req,res,url){
    const params=url.searchParams
    const state=params.get('state'),binding=cookie(req,FLOW)
    const flow=tokenish(state)&&flows.get(hash(state))
    if(!flow||params.getAll('state').length!==1||!binding||!same(flow.binding,hash(binding))||flow.expire<=clock())return redirect(res,'/app?signin=expired')
    flows.delete(hash(state))
    if(params.get('error'))return redirect(res,'/app?signin=cancelled')
    const code=params.get('code')
    if(params.getAll('code').length!==1||!/^[A-Za-z0-9._~-]{10,512}$/.test(code||''))return redirect(res,'/app?signin=invalid')
    try{
      const opts=()=>({cache:'no-store',redirect:'error',signal:AbortSignal.timeout(8000)})
      const grant=await fetchImpl('https://discord.com/api/v10/oauth2/token',{...opts(),method:'POST',
        body:new URLSearchParams({client_id:APP,grant_type:'authorization_code',code,redirect_uri:CALLBACK,code_verifier:flow.verifier})})
      if(!grant.ok){p.inc('signin_grant_failed');return redirect(res,'/app?signin=invalid')}
      const creds=await grant.json(),scopes=String(creds.scope||'').split(' ')
      check(creds.token_type?.toLowerCase()==='bearer'&&creds.access_token&&scopes.includes('identify'),'Discord identity was not approved.')
      const out=await fetchImpl('https://discord.com/api/v10/users/@me',{...opts(),headers:{Authorization:'Bearer '+creds.access_token}})
      check(out.ok,'Discord account unavailable.')
      const u=await out.json();check(validSnow(u.id)&&!u.bot,'Personal accounts only.')
      const uid=p.enter(u.id,flow.install&&scopes.includes('applications.commands'),true)
      expire()
      if(sessions.size>=5000)sessions.delete(sessions.keys().next().value)
      const token=id(32)
      sessions.set(hash(token),{uid,name:(u.global_name||u.username||'Your account').slice(0,50),csrf:id(32),last:clock(),expire:clock()+12*HOUR})
      res.setHeader('Set-Cookie',[setCookie(COOKIE,token),setCookie(FLOW,'',true,0)])
      p.inc('signin')
      // Load on our origin before using a Strict session in a cross-site redirect chain.
      redirect(res,'/app')
    }catch{p.inc('signin_failed');redirect(res,'/app?signin=invalid')}
  }
  return {start,finish,session,logout,expire,revoke}
}
function admin(p,gw,tel){
  const readState=async()=>{
    const phone=await tel.summary().catch(()=>null)
    return {...p.summary(),gateway:gw.status(),phone}
  }
  async function edit(body,via){p.setLimits(body,via);return readState()}
  return {readState,edit,monitor:rpc({read:readState,save:body=>edit(body,'monitor')})}
}
const publicAssets={
  '/verify':'verify.html','/verify.js':'verify.js',
  '/':'index.html','/app':'calendar.html','/privacy':'privacy.html','/terms':'terms.html',
  '/site.css':'site.css','/calendar.js':'calendar.js','/site.js':'site.js','/bell.svg':'bell.svg',
  '/admin':'owner.html','/admin/limits.js':'limits.js','/admin/limits.css':'limits.css',
  '/DM-Sans-OFL.txt':'DM-Sans-OFL.txt','/Fraunces-OFL.txt':'Fraunces-OFL.txt','/font.woff2':'font.woff2','/display.woff2':'display.woff2','/robots.txt':'robots.txt','/favicon.ico':'bell.svg'
}
const mime={html:'text/html; charset=utf-8',css:'text/css; charset=utf-8',js:'text/javascript; charset=utf-8',svg:'image/svg+xml',woff2:'font/woff2',txt:'text/plain; charset=utf-8'}
function site({p,gw,tel,owner,config=admin(p,gw,tel),key,fetchImpl=fetch,sendTest}){
  const auth=authenticator({planner:p,fetchImpl}),v=vault(key),ips=new Map()
  const files=new Map()
  for(const file of new Set(Object.values(publicAssets))){
    const fp=path.join(__dirname,'static',file)
    if(fs.existsSync(fp))files.set(file,fs.readFileSync(fp))
  }
  function file(req,res,r){
    const name=Object.hasOwn(publicAssets,r)?publicAssets[r]:null
    check(name&&files.has(name),'Page not found.',404)
    if(r.startsWith('/admin'))check(req.ownerAccess?.authenticated===true,'Sign in with the content editor.',401)
    if(r==='/verify')res.setHeader('Content-Security-Policy',res.getHeader('Content-Security-Policy').replace("connect-src 'self'","connect-src 'self' https://api.github.com"))
    const type=path.extname(name).slice(1)
    if(['/', '/verify', '/terms','/privacy','/robots.txt'].includes(r))res.removeHeader('X-Robots-Tag')
    if(type==='html'&&!r.startsWith('/admin'))res.setHeader('Cache-Control','private, no-store, no-transform')
    if(['woff2','svg'].includes(type))res.setHeader('Cache-Control','public, max-age=21600')
    res.setHeader('Content-Type',mime[type]);res.end(req.method==='HEAD'?undefined:files.get(name))
  }
  function network(req){
    const supplied=req.headers['x-remind-ip']
    let ip=typeof supplied==='string'&&isIP(supplied)?supplied:req.socket.remoteAddress
    if(isIP(ip)===6)ip=ip.split(':').slice(0,4).join(':')
    return v.tag('network',ip)
  }
  function rate(req,group,max){
    const k=network(req)+':'+group,now=p.clock()
    if(ips.size>5000){for(const [i,r]of ips)if(r.start<=now-MIN)ips.delete(i)}
    if(!ips.has(k)||ips.get(k).start<=now-MIN){check(ips.size<8000,'Please try again shortly.',429);ips.set(k,{start:now,n:0})}
    check(++ips.get(k).n<=max,'Please wait a minute before trying again.',429)
  }
  function state(s){
    return {authenticated:true,name:s.name,csrf:s.csrf,preferences:p.member(s.uid),items:p.list(s.uid),limits:publicPolicy(),live:gw.status().connected}
  }
  function publicPolicy(){
    const {active,create,dm,repeats,phone,verify,sms,call}=p.policy().limits
    return {active,create,dm,repeats,phone,verify,sms,call}
  }
  async function phoneProfile(s){
    return tel.profile(p.phoneRef(s.uid)).catch(()=>({unavailable:true}))
  }
  async function action(req,res,url){
    const r=url.pathname,method=req.method
    if(r==='/discord/events'){
      rate(req,'discord-events',100)
      return revocation(req,res,p,auth,gw.eventKey?.())
    }
    if(r==='/build.json'){
      check(method==='GET'||method==='HEAD','Use GET.',405)
      const challenge=url.searchParams.get('challenge')
      check(!url.search||([...url.searchParams.keys()].join()==='challenge'&&/^[0-9a-f]{32}$/.test(challenge)),'Invalid challenge.')
      rate(req,'release',40)
      const current=p.measure?.(),peer=await tel.measurement?.().catch(()=>null)
      const result=proof(current,peer,gw.status().connected,challenge)
      return json(res,result.checked?200:503,result)
    }
    if(r==='/connect'||r==='/signin'){
      check(method==='GET'&&!url.search);rate(req,'auth',15)
      return auth.start(req,res,r==='/connect')
    }
    if(r==='/discord/callback'){
      check(method==='GET');rate(req,'return',25)
      return auth.finish(req,res,url)
    }
    if(!r.startsWith('/api/')){
      if(['GET','HEAD'].includes(method))return file(req,res,r)
      throw new Problem('Not found.',404)
    }
    check(!url.search,'Unexpected request.',400)
    if(r==='/api/admin'){
      check(req.ownerAccess?.authenticated===true,'Sign in with the content editor.',401)
      if(method==='GET')return json(res,200,await config.readState())
      check(method==='POST','Method not supported.',405)
      return json(res,200,await config.edit(await read(req),'remind'))
    }
    const s=auth.session(req)
    // Do not return private data from an in-flight request after a different
    // session (or Discord itself) has revoked access while awaiting I/O.
    function privateResult(value){
      check(s&&auth.session(req)===s,'Sign in again.',401)
      return json(res,200,value)
    }
    if(r==='/api/me'&&method==='GET'){
      if(!s)return json(res,200,{authenticated:false})
      const phone=await phoneProfile(s)
      check(auth.session(req)===s,'Sign in again.',401)
      return json(res,200,{...state(s),phone})
    }
    check(s,'Sign in with Discord.',401)
    check(method==='POST','Method not supported.',405)
    check(req.headers.origin===ORIGIN&&(!req.headers['sec-fetch-site']||req.headers['sec-fetch-site']==='same-origin')&&same(s.csrf,req.headers['x-bellmark-csrf']),'Refresh the page and try again.',403)
    rate(req,'write',100)
    const body=await read(req),uid=s.uid
    check(auth.session(req)===s,'Sign in again.',401)
    if(r==='/api/logout'){auth.logout(req,res);return json(res,200,{authenticated:false})}
    if(r==='/api/delete'){
      check(body.confirm===true)
      p.purge(uid);auth.revoke(uid);auth.logout(req,res)
      try{await tel.remove(p.phoneRef(uid));p.run('DELETE FROM erase_phone WHERE uid=?',uid)}catch{p.inc('phone_purge_error')}
      return json(res,200,{authenticated:false})
    }
    if(r==='/api/preferences')return json(res,200,p.preferences(uid,body))
    if(r==='/api/preview'){
      rate(req,'preview',40)
      dict(body,['when','rule','snooze'])
      if(body.snooze){
        const row=p.read(uid,body.snooze.id,body.snooze.version)
        return json(res,200,snoozeTime(body.when,p.member(uid).zone||row.zone,row.due,p.clock()))
      }
      return json(res,200,previewTime(body.when,p.member(uid).zone,body.rule,p.clock()))
    }
    if(r==='/api/draft'){
      const d=p.readDraft(uid,body.token)
      return json(res,200,{input:d.input,jump:sourceUrl(d.src),edit:d.edit,nap:d.nap})
    }
    if(r==='/api/create'){
      dict(body,['draft','input','once'])
      check(validId(body.once),'Refresh before saving.')
      const d=body.draft?p.readDraft(uid,body.draft):null
      check(p.claim('web/'+uid+'/'+body.once),'Already submitted. Refresh your list.',409)
      let item
      if(d?.edit)item=p.change(uid,{...body.input,...d.edit,action:'edit'})
      else if(d?.nap)item=p.change(uid,{...d.nap,action:'snooze',when:body.input?.when})
      else item=p.create(uid,body.input,d?.src)
      if(d)p.run('DELETE FROM drafts WHERE uid=? AND id=?',uid,body.draft)
      return json(res,200,{item})
    }
    if(r==='/api/change')return json(res,200,{item:p.change(uid,body)})
    if(r==='/api/test'){
      check(p.member(uid).installed,'Add Bellmark to your account and use /setup first.',409)
      check(p.hit(uid,'testdm',2,HOUR)&&p.hit(uid,'testday',4),'You’ve already tested DMs recently.',429)
      const sent=await sendTest(uid)
      return privateResult(typeof sent==='string'?{result:sent}:sent)
    }
    if(r.startsWith('/api/phone/')){
      rate(req,'phone',15)
      const ref=p.phoneRef(uid),u=p.member(uid),limits=p.policy().limits
      if(r==='/api/phone/remove')return privateResult(await tel.remove(ref))
      if(r==='/api/phone/choices'){
        dict(body,['sms','calls','urgent','confirm'])
        check(SMS_ENABLED||!body.sms,'Text messages are paused.',409)
        return privateResult(await tel.consent({...body,zone:u.zone,ref}))
      }
      check(u.installed&&u.zone,'Install Bellmark and save your time zone before phone setup.')
      check(limits.phone,'Phone delivery is currently paused.',503)
      if(r==='/api/phone/sample'){
        dict(body,['confirm'])
        check(body.confirm===true,'Confirm one test call.')
        check(u.enabled&&limits.call,'Calling is paused. Check the delivery settings.',409)
        check(p.hit(uid,'phone_test',4,HOUR),'Please wait before testing again.',429)
        return privateResult(await tel.sample({kind:'call',ref,limits,confirm:true}))
      }
      check(limits.verify,'Phone setup is currently paused.',503)
      const created=Number(BigInt(p.who(uid))>>22n)+1420070400000
      check(p.clock()-created>7*DAY,'To protect phone delivery, use a Discord account at least seven days old.',403)
      if(r==='/api/phone/code'){
        dict(body,['number','confirm','channel'])
        check(body.channel==='voice'||SMS_ENABLED&&body.channel==='sms','Choose the verification call.',409)
        rate(req,'phone-code',4)
        check(p.hit(uid,'request_phone',5,HOUR),'Please wait before requesting another code.',429)
        const result=await tel.request({ref,channel:body.channel,number:body.number,ip:network(req),confirm:body.confirm,limits})
        return privateResult(result)
      }
      if(r==='/api/phone/verify'){
        dict(body,['code'])
        check(p.hit(uid,'check_phone',12,HOUR),'Please try again later.',429)
        return privateResult(await tel.verify({ref,code:body.code,zone:u.zone}))
      }
    }
    throw new Problem('Unknown action.',404)
  }
  const server=http.createServer({headersTimeout:10000,requestTimeout:16000,maxHeaderSize:16384},(req,res)=>{
    headers(res)
    function fail(e){
      if(res.headersSent||res.destroyed)return
      if(!(e instanceof Problem))p.inc('web_error')
      json(res,e instanceof Problem?e.status:503,{error:e instanceof Problem?e.message:'Temporarily unavailable. Please try again.'})
    }
    try{
      check(req.headers.host==='remind.kaveenk.com','Use the correct hostname.',403)
      check(req.url?.startsWith('/')&&!req.url.startsWith('//')&&req.url.length<4096,'Invalid path.')
      const url=new URL(req.url,ORIGIN)
      check(url.origin===ORIGIN&&url.pathname===req.url.split('?')[0]&&!/%|\\/i.test(url.pathname),'Invalid path.')
      const own=url.pathname.startsWith('/owner/')||url.pathname.startsWith('/api/owner/')||url.pathname==='/api/admin'||url.pathname==='/admin'||url.pathname.startsWith('/admin/')
      if(own)owner.middleware(req,res,()=>action(req,res,url).catch(fail))
      else void action(req,res,url).catch(fail)
    }catch(e){fail(e)}
  })
  server.maxConnections=128
  return {server,auth}
}
module.exports={site,authenticator,admin,headers}
