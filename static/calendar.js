'use strict'
const $=id=>document.getElementById(id)
const on=(id,callback)=>$(id).addEventListener('click',callback)
const visible=(id,yes)=>$(id).hidden=!yes
const txt=(id,s)=>$(id).textContent=s
const node=(tag,cls,content)=>{
  const el=document.createElement(tag);if(cls)el.className=cls
  if(content!=null)el.textContent=content
  return el
}
function button(label,fn,cls='border-button'){
  const b=node('button',cls,label);b.type='button';b.addEventListener('click',fn);return b
}
const local=Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC'
const choices=[...new Set([local,'UTC','America/Toronto','America/Vancouver','America/New_York','Asia/Kolkata',...(Intl.supportedValuesOf?.('timeZone')||[])])]
for(const z of choices)for(const field of ['tz','welcome-zone'])$(field).add(new Option(z.replaceAll('_',' ')+(z===local?' · This device':''),z))
let data=null,currentMonth,chosen='',working=null,noticeTimer,previewTimer,previewID=0,loadID=0,view='list'
const tz=()=>data?.preferences?.zone||local
const pad=n=>String(n).padStart(2,'0')
function format(ms,opts,t=tz()){return new Intl.DateTimeFormat('en-US',{timeZone:t,...opts}).format(new Date(ms))}
function parts(ms){
 const d=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:tz(),year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(ms)).map(x=>[x.type,x.value]))
 return {day:d.year+'-'+d.month+'-'+d.day,time:d.hour+':'+d.minute}
}
function dateTitle(day){return format(day+'T12:00:00Z',{weekday:'short',month:'long',day:'numeric',year:'numeric'},'UTC')}
function flash(message,bad=false){
  clearTimeout(noticeTimer);txt('toast',message);$('toast').classList.toggle('bad',bad);visible('toast',true)
  noticeTimer=setTimeout(()=>visible('toast',false),bad?8500:4600)
}
async function api(route,body){
  const res=await fetch('/api/'+route,{method:body===undefined?'GET':'POST',cache:'no-store',credentials:'same-origin',headers:body===undefined?{}:{'Content-Type':'application/json','X-Bellmark-CSRF':data?.csrf||''},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(18000)})
  const doc=await res.json().catch(()=>null)
  if(res.status===401){for(const d of document.querySelectorAll('dialog[open]'))d.close();login('Sign in again to reopen your reminders.')}
  if(!res.ok||!doc)throw Error(doc?.error||'Couldn’t reach Bellmark. Try again in a moment.')
  return doc
}
async function run(el,fn){
  if(el?.disabled)return
  if(el)el.disabled=true
  try{await fn()}catch(e){
    const msg=['AbortError','TimeoutError','TypeError'].includes(e.name)?'Connection interrupted. Refresh to check whether the action completed.':e.message
    if($('compose').open){visible('form-error',true);txt('form-error',msg)}else flash(msg,true)
  }finally{if(el)el.disabled=false}
}
function submit(id,fn){$(id).onsubmit=e=>{e.preventDefault();run(e.submitter||$(id).querySelector('button'),fn)}}
function notice(title,detail,action,fn){
  txt('confirm-title',title);txt('confirm-detail',detail);txt('confirm',action)
  $('confirm').onclick=()=>{$('confirmation').close();run(null,fn)}
  $('confirmation').showModal()
}
for(const b of document.querySelectorAll('[data-close]'))b.onclick=()=>b.closest('dialog').close()
function login(message){
  loadID++;currentMonth=undefined;chosen=''
  for(const d of document.querySelectorAll('dialog[open]'))d.close()
  for(const k of ['note','search','phrase','date','time'])$(k).value=''
  for(const el of document.querySelectorAll('#settings input'))if(!['checkbox','radio'].includes(el.type))el.value=''
  for(const k of ['list','days','identity','phone-info','phone-receipt','test-result','confirm-detail'])$(k).replaceChildren()
  for(const k of ['source','open-test'])$(k).removeAttribute('href')
  visible('open-test',false);visible('toast',false)
  if(message)txt('login-message',message)
  data=null
  for(const id of ['loading','dashboard','signout'])visible(id,false)
  visible('login',true)
}
function navigate(mode,push=true){
  view=mode
  const settings=mode==='settings'
  visible('main-grid',!settings);visible('settings',settings)
  visible('onboard',!settings&&!data.preferences.zone);visible('prefs-btn',!settings)
  if(push)history.replaceState(null,'','/app'+(settings?'#settings':''))
  if(settings)drawPrefs()
}
on('prefs-btn',()=>navigate('settings'));on('back',()=>navigate('list'));on('time-zone-link',()=>navigate('settings'))
on('signout',e=>run(e.currentTarget,async()=>{await api('logout',{});location.replace('/')}))
on('erase',()=>notice('Delete your account?','All your reminders and phone preferences will be removed. This also signs you out everywhere.','Delete my account',async()=>{await api('delete',{confirm:true});location.replace('/app?signin=deleted')}))
async function refresh(full=false){
  const which=++loadID,result=await api('me')
  if(which!==loadID)return
  if(!result.authenticated){login();return}
  const oldzone=data?.preferences?.zone
  data=result
  visible('loading',false);visible('login',false);visible('signout',true);visible('dashboard',true)
  if(!currentMonth||oldzone!==tz()){currentMonth=parts(Date.now()).day.slice(0,7);if(oldzone)chosen=''}
  txt('identity',data.name);txt('time-zone-link',tz().replaceAll('_',' ')+'  ↗')
  txt('capacity',data.items.length+' of '+data.limits.active+' active · up to '+data.limits.create+' new per day')
  $('new').disabled=!data.preferences.installed
  const warnings=[]
  if(!data.preferences.installed)warnings.push('Add Bellmark to your Discord account, then use /setup.')
  if(!data.preferences.enabled)warnings.push('Delivery is paused. You can resume it in Settings.')
  if(!data.live)warnings.push('Discord is reconnecting. Your reminders are safely queued.')
  if(data.preferences.dmState==='blocked')warnings.push('Discord blocked your last DM. Check your privacy settings and try a test DM in Settings.')
  txt('connection',warnings.join(' '));visible('connection',warnings.length>0)
  if(!data.preferences.installed){const a=node('a','textlink','Add to Discord ↗');a.href='/connect';$('connection').append(' ',a)}
  if(full)drawPrefs()
  visible('onboard',view==='list'&&!data.preferences.zone)
  draw()
}
$('search').oninput=()=>draw()
$('show').onchange=()=>draw()
function resetFinder(){$('search').value='';$('show').value='all'}
function draw(){
  const q=$('search').value.trim().toLocaleLowerCase(),which=$('show').value
  visible('finder',!!data.items.length)
  const matches=data.items.filter(r=>(!q||r.note.toLocaleLowerCase().includes(q))&&(which==='all'||(which==='important'&&r.important)||(which==='repeat'&&r.rule!=='once')||(which==='link'&&!!r.jump)||(which==='due'&&r.due<=Date.now())))
  const [y,m]=currentMonth.split('-').map(Number)
  const start=new Date(Date.UTC(y,m-1,1)),n=new Date(Date.UTC(y,m,0)).getUTCDate()
  const now=parts(Date.now()).day
  const counts={}
  matches.forEach(r=>{const d=parts(r.due).day;counts[d]=(counts[d]||0)+1})
  txt('month',format(start,{month:'long',year:'numeric'},'UTC'))
  const days=$('days');days.replaceChildren()
  for(let i=0;i<(start.getUTCDay()+6)%7;i++)days.append(node('span'))
  for(let day=1;day<=n;day++){
    const stamp=currentMonth+'-'+pad(day),c=counts[stamp]||0
    const b=button(day,()=>{chosen=chosen===stamp?'':stamp;draw();$('d'+stamp)?.focus({preventScroll:true})},'day')
    b.id='d'+stamp
    b.setAttribute('aria-label',dateTitle(stamp)+' · '+c+' reminder'+(c===1?'':'s'));b.setAttribute('aria-pressed',String(chosen===stamp))
    if(c)b.classList.add('has-event');if(stamp===now)b.setAttribute('aria-current','date')
    days.append(b)
  }
  txt('agenda-title',chosen?dateTitle(chosen):'All reminders')
  const list=$('list');list.replaceChildren()
  const items=matches.filter(r=>!chosen||parts(r.due).day===chosen)
  if(!items.length){
    const div=node('div','empty')
    if(data.items.length&&(which!=='all'||q)){
      div.append(node('h3','','No matching reminders.'),button('Clear filters',()=>{resetFinder();chosen='';draw()}));list.append(div);return
    }
    div.append(node('h3','',chosen?'Nothing scheduled for this day.':'Your list is clear.'))
    div.append(node('p','',chosen?'Choose another day or create a reminder for this date.':'Choose Apps → Bellmark → Remind me on a Discord message, or add your first reminder here.'))
    if(data.preferences.installed)div.append(button('New reminder',()=>openForm(),'primary'))
    list.append(div);return
  }
  for(const m of items){
    const el=node('article','item'+(m.important?' important':''))
    const tag=node('div','item-time'),due=m.due<Date.now()
    const tm=node('time','',format(m.due,{hour:'numeric',minute:'2-digit'}))
    tm.dateTime=new Date(m.due).toISOString()
    tag.append(tm,node('span','',format(m.due,{weekday:'short',month:'short',day:'numeric',...(new Date(m.due).getFullYear()!==new Date().getFullYear()&&{year:'numeric'})})))
    if(due)tag.append(node('b','due','Due'))
    const body=node('div','item-body'),labels=[]
    if(m.important)labels.push('Important')
    if(m.rule!=='once')labels.push(Array.from($('repeat').options).find(o=>o.value===m.rule)?.text||m.rule)
    if(m.escalate&&data.preferences.follow&&data.limits.repeats)labels.push('Follow-ups')
    if(m.zone!==tz()&&m.rule!=='once')labels.push(m.zone)
    if(m.state.dm==='sent')labels.push('DM sent')
    if(labels.length)body.append(node('div','line-tags',labels.join(' · ')))
    body.append(node('h3','',m.note))
    if(m.jump){const a=node('a','jump','Jump to message ↗');a.href=m.jump;a.target='_blank';a.rel='noreferrer';body.append(a)}
    const states={blocked:'blocked',limit:'limit reached',quiet:'quiet hours',failed:'failed',missed:'missed',uncertain:'delivery unknown',paused:'paused',off:'off',accepted:'submitted'}
    const notices=[]
    for(const [field,name]of [['dm','DM'],['sms','Text'],['call','Call']]){
      const state=m.state[field]
      if(field!=='dm'&&!data.phone?.[field==='sms'?'sms':'calls'])continue
      if(states[state])notices.push(name+' '+states[state])
    }
    if(notices.length)body.append(node('p','fine',notices.join(' · ')))
    if(m.next)body.append(node('p','fine','Next occurrence '+format(m.next,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})))
    const actions=node('div','item-actions')
    actions.append(button('✓ Done',e=>change(m,'done',e.currentTarget),'small positive'),button('Snooze',()=>openForm({item:m,nap:true}),'small'),button('Reschedule',()=>openForm({item:m}),'small'),
      button(m.rule==='once'?'Cancel':'Cancel series',()=>notice(m.rule==='once'?'Cancel this reminder?':'Cancel all future occurrences?',m.note,'Confirm cancellation',()=>change(m,'cancel')),'small danger'))
    body.append(actions);el.append(tag,body);list.append(el)
  }
}
function moveMonth(n){
 const [y,m]=currentMonth.split('-').map(Number)
 currentMonth=new Date(Date.UTC(y,m-1+n,1)).toISOString().slice(0,7);chosen='';draw()
}
on('prev',()=>moveMonth(-1));on('next',()=>moveMonth(1))
on('now',()=>{chosen=parts(Date.now()).day;currentMonth=chosen.slice(0,7);draw()})
on('all',()=>{chosen='';draw()})
on('refresh',e=>run(e.currentTarget,()=>refresh()))
function change(m,action,el){
  return run(el,async()=>{
    const r=await api('change',{id:m.id,version:m.version,action})
    await refresh()
    flash(action==='cancel'?'Reminder cancelled.':r.item?'Done. The next occurrence is scheduled.':'Done. Reminder removed.')
  })
}
function drawPrefs(){
  const m=data.preferences,p=data.phone||{},l=data.limits
  for(const key of ['welcome-zone','tz']){
    if(!choices.includes(tz())&&!Array.from($(key).options).some(o=>o.value===tz()))$(key).add(new Option(tz(),tz()))
    $(key).value=tz()
  }
  $('follow').value=String(m.follow);$('call-at').value=String(m.callDelay);$('delivery').checked=m.enabled
  txt('dm-info',m.dmState==='sent'?'Discord accepted your last DM. Send another test to check your notifications.':'Check that your privacy settings let Bellmark send you reminders.')
  $('test-dm').disabled=!m.installed
  const can=m.installed&&m.zone&&l.phone&&l.verify&&!p.unavailable
  txt('phone-info',p.unavailable?'Phone setup is temporarily unavailable.':p.verified?'Verified number ending in '+p.last+' · renew by '+format(p.until,{year:'numeric',month:'short',day:'numeric'}):!m.installed?'Add Bellmark to your Discord account first.':!m.zone?'Save a time zone first.':!can?'New phone alerts are paused.':'Verify your US or Canadian phone with a voice code. Only important reminders can call you. SMS is off.')
  txt('phone-limits',l.phone?'Up to '+l.call+' important or test call'+(l.call===1?'':'s')+' and '+l.verify+' verification call'+(l.verify===1?'':'s')+' per 24 hours. Shared budget applies.':'Phone alerts are paused by the owner.')
  $('test-call').disabled=!(m.enabled&&l.phone&&l.call&&p.verified)
  showReceipt(p.recent?.[0])
  visible('choices',p.verified&&!p.unavailable)
  visible('code-form',can&&!p.verified&&!p.pending)
  visible('check-form',can&&!p.verified&&!!p.pending)
  showRetryDelay(p.retryMs)
  for(const k of ['sms','calls','urgent'])$(k).checked=!!p[k]
  visible('urgent-row',!!p.calls)
  txt('phone-zone','Phone hours use '+(p.zone||tz())+'.'+(p.zone&&p.zone!==tz()?' Save phone choices to use '+tz()+'.':''))
}
submit('preferences',async()=>{
  await api('preferences',{zone:$('tz').value,follow:+$('follow').value,callDelay:+$('call-at').value,enabled:$('delivery').checked})
  await refresh(true);flash('Your settings were saved.')
})
submit('onboard-form',async()=>{
  await api('preferences',{zone:$('welcome-zone').value})
  await refresh(true)
  if(queuedDraft){const payload=queuedDraft;queuedDraft=null;openForm(payload)}
  else if(setupNext){setupNext=false;navigate('settings');flash('Time zone saved. Phone alerts are optional.')}
  else{navigate('list');flash('Your time zone was saved.')}
})
on('test-dm',e=>run(e.currentTarget,async()=>{
  const r=await api('test',{})
  if(r.jump&&/^https:\/\/discord\.com\/channels\/@me\/\d{15,20}\/\d{15,20}$/.test(r.jump)){
    $('open-test').href=r.jump;visible('open-test',true)
  }else visible('open-test',false)
  txt('test-result',r.result==='sent'?'Test sent. Check your DMs and message requests.':'Discord did not accept the DM. Check your privacy settings and open the Bellmark app conversation first.')
  await refresh(true)
}))
let retryTimer
function showRetryDelay(ms=0){
  clearTimeout(retryTimer)
  const end=Date.now()+ms
  const update=()=>{
    const seconds=Math.max(0,Math.ceil((end-Date.now())/1000))
    $('retry-code').disabled=seconds>0
    txt('retry-code',seconds?'Try again in '+seconds+'s':'Try again or change number')
    if(seconds)retryTimer=setTimeout(update,Math.min(1000,Math.max(1,end-Date.now())))
  }
  update()
}
submit('code-form',async()=>{
 const result=await api('phone/code',{channel:'voice',number:$('number').value,confirm:$('code-agree').checked})
 $('code-form').reset();$('check-form').reset();visible('code-form',false);visible('check-form',true);$('code').focus()
 showRetryDelay(result.retryMs)
 showReceipt({kind:'verify',at:Date.now(),state:result.uncertain?'uncertain':'accepted'})
 flash(result.uncertain?'The carrier hasn’t confirmed the call. Wait before trying again.':'Your verification call is on its way.')
})
function showReceipt(a){
  visible('delivery-note',!!a)
  if(!a){txt('phone-receipt','');return}
  const kind=a.kind==='verify'?'Verification call':a.sample?'Test call':'Important call'
  const status={accepted:'requested',queued:'queued',ringing:'ringing','in-progress':'connected',completed:'completed',sent:'processed',failed:'failed','no-answer':'no answer',busy:'busy',canceled:'cancelled',blocked:'blocked',uncertain:'unconfirmed'}
  txt('phone-receipt',kind+' · '+(status[a.status]||status[a.state]||'pending')+' · '+format(a.at,{hour:'numeric',minute:'2-digit'}))
}
on('refresh-receipt',e=>run(e.currentTarget,async()=>{
  const fresh=await api('me')
  if(!fresh.authenticated)return login()
  showReceipt(fresh.phone?.recent?.[0])
}))
on('test-call',()=>notice('Call now?','Bellmark will call your verified number ending in '+data.phone.last+' once, even during quiet hours. This uses one important call from today’s limit and leaves your subscription unchanged.','Call now',async()=>{
  const result=await api('phone/sample',{confirm:true})
  showReceipt({sample:true,state:result.state,at:Date.now()})
  const accepted=['sent','accepted'].includes(result.state)
  flash(accepted?'Test call requested. Check your phone.':result.state==='uncertain'?'The carrier did not confirm. Check status before retrying.':'Call unavailable. Check your number and call settings.',!accepted)
}))
on('retry-code',()=>{$('check-form').reset();visible('code-form',true);visible('check-form',false);$('number').focus()})
submit('check-form',async()=>{
 await api('phone/verify',{code:$('code').value});$('check-form').reset()
 await refresh(true);flash('Number verified. Choose the alerts you want, then save.')
})
$('calls').onchange=()=>{visible('urgent-row',$('calls').checked);if(!$('calls').checked)$('urgent').checked=false}
submit('choices',async()=>{
 await api('phone/choices',{sms:false,calls:$('calls').checked,urgent:$('urgent').checked,confirm:true})
 await refresh(true);flash('Phone preferences saved.')
})
on('remove-phone',()=>notice('Remove this phone?','This turns off phone alerts. To add a number later, verify it again.','Remove phone',async()=>{
 await api('phone/remove',{});await refresh(true);flash('Number and phone alerts removed.')
}))
function showPhoneOption(){
  visible('per-phone',!!(!working?.nap&&$('important').checked&&data?.phone?.calls&&data?.phone?.verified&&data?.limits?.phone))
}
let queuedDraft=null,setupNext=false
function typedTime(){return $('date-wrap').hidden?$('phrase').value.trim():$('date').value&&$('time').value?$('date').value+'T'+$('time').value:''}
function pickInstant(due){
  const date=parts(due)
  $('date').value=date.day
  const seconds=new Date(due).getUTCSeconds()
  $('time').step=seconds?'1':'60'
  $('time').value=date.time+(seconds?':'+pad(seconds):'')
}
function preview(){
  const n=++previewID,form=working,when=typedTime(),rule=form.rule
  clearTimeout(previewTimer);visible('form-error',false)
  $('repeat').value=rule
  txt('preview',when?'Checking time…':'Enter a date or choose a shortcut.')
  let pending
  async function resolve(){
    if(!when)return null
    try{
      const m=form.nap&&form.original
      const t=await api('preview',{when,rule,...m&&{snooze:{id:m.id,version:m.version}}})
      if(n!==previewID||form!==working)return null
      $('repeat').value=t.rule
      const repeat=Array.from($('repeat').options).find(o=>o.value===t.rule)?.text
      txt('preview',t.label+(t.rule==='once'?'':' · '+repeat)+(t.ambiguous?' · First occurrence before the clocks change':''))
      return t
    }catch(e){if(previewID===n)txt('preview',e.message);return null}
  }
  // Flush the debounce on a fast click or submit. A slow response must not
  // update another phrase or a new dialog. Reuse the same request throughout.
  form.read=()=>{
    if(n!==previewID||form!==working)return null
    clearTimeout(previewTimer)
    return pending??=resolve()
  }
  if(when)previewTimer=setTimeout(form.read,350)
}
function mode(date){
  visible('phrase-wrap',!date);visible('date-wrap',date)
  $('phrase').required=!date;$('date').required=$('time').required=date
  const buttons=Array.from($('presets').querySelectorAll('button'))
  const phrase=$('phrase').value.trim()
  const preset=date?'date':buttons.some(b=>b.dataset.time===phrase)?phrase:'type'
  for(const b of buttons)b.setAttribute('aria-pressed',String(b.dataset.time===preset))
  preview()
}
for(const b of $('presets').querySelectorAll('button'))b.onclick=async()=>{
  const choice=b.dataset.time
  if(choice==='type'){
    if(!$('date-wrap').hidden)$('phrase').value=typedTime().replace('T',' ')
    mode(false);$('phrase').focus();$('phrase').select();return
  }
  if(choice==='date'){
    if(!$('date-wrap').hidden)return
    const read=working.read,t=await read()
    if(read!==working?.read)return
    if(t){pickInstant(t.due);working.rule=t.rule}
    mode(true);return
  }
  $('phrase').value=choice
  mode(false)
}
$('phrase').oninput=()=>mode(false)
for(const n of ['date','time'])$(n).oninput=preview
$('repeat').onchange=async()=>{
  const form=working,read=form.read,choice=$('repeat').value,change=++form.change
  const t=await read()
  if(read!==working?.read||change!==form.change)return
  // When the text itself repeats, anchor a manual override to that first
  // date. Otherwise even an explicit "Once" would silently repeat.
  form.rule=choice
  if(t?.fromPhrase&&t.rule!==choice){pickInstant(t.due);mode(true)}
  else preview()
}
$('important').onchange=()=>{$('escalate').checked=$('important').checked;showPhoneOption()}
function openForm(payload={}){
  if(!data.preferences.zone){
    queuedDraft=payload;navigate('list');$('welcome-zone').focus();flash('Save your time zone to continue.');return
  }
  const {item,draft,nap=false,token}=payload
  const info=draft?.input||item||{}
  const jump=draft?.jump||item?.jump
  const editing=!!(item||draft?.edit)
  const original=item||data.items.find(x=>x.id===draft?.nap?.id)
  working={token,item,nap,original,rule:nap?'once':info.rule||'once',change:0}
  txt('compose-title',nap?'Snooze reminder':editing?'Reschedule':'New reminder')
  txt('save',nap?'Snooze':editing?'Save changes':'Set reminder')
  visible('source',!!jump);$('source').href=jump||'/app'
  visible('note-wrap',!nap);visible('alert-options',!nap);visible('repeat-wrap',!nap)
  $('note').required=!nap&&!jump;$('note').value=info.note||''
  const date=parts(item?.due>Date.now()+MIN_MS?item.due:Date.now()+3600000)
  $('date').value=(!item&&!draft&&chosen)||date.day;$('time').value=!item&&chosen&&chosen!==parts(Date.now()).day?'09:00':date.time
  $('phrase').value=nap?'10m':(info.when&&info.when!=='picker'?info.when:'1h')
  $('time').step='60'
  if(item?.due>Date.now()+MIN_MS&&!nap)pickInstant(item.due)
  $('important').checked=!!info.important
  $('escalate').checked=info.escalate??!!info.important
  const n=Math.min(data.preferences.follow,data.limits.repeats)
  txt('escalate-copy',n?'Follow up by DM after '+(n===1?'5 minutes':'5 and 15 minutes')+' if unacknowledged':'Follow-ups are off in Settings')
  $('escalate').disabled=!n
  showPhoneOption()
  $('use-phone').checked=info.phone!==false
  visible('form-error',false)
  mode(!!(item&&!nap||chosen&&!nap||draft&&(!info.when||info.when==='picker')))
  $('compose').showModal();$('compose').scrollTop=0
  if(!nap&&!editing)$('note').focus({preventScroll:true})
}
const MIN_MS=60000
on('new',()=>openForm())
$('compose').onclose=()=>{
  working=null;previewID++;clearTimeout(previewTimer)
  if(location.hash.startsWith('#draft')||location.hash.startsWith('#item'))history.replaceState(null,'','/app')
}
const once=()=>btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','')
submit('form',async()=>{
  const {item,nap,token,read,change}=working
  const resolved=await read()
  if(read!==working?.read||change!==working.change)return
  if(!resolved){preview();throw Error('Confirm a valid time before saving.')}
  const input=nap?{when:typedTime()}:{when:typedTime(),rule:resolved.rule,note:$('note').value.trim(),important:$('important').checked,escalate:$('escalate').checked,phone:$('use-phone').checked}
  if(!input.when)throw Error('Choose a time.')
  const result=item?await api('change',{id:item.id,version:item.version,action:nap?'snooze':'edit',...input}):
    await api('create',{draft:token,input,once:once()})
  $('compose').close();resetFinder();chosen='';currentMonth=parts(result.item.due).day.slice(0,7)
  navigate('list');await refresh()
  flash((nap?'Snoozed until ':item?'Moved to ':'Scheduled for ')+format(result.item.due,{dateStyle:'medium',timeStyle:'short'}))
})
async function start(){
  const result=new URL(location.href).searchParams.get('signin')
  const problem={expired:'Your sign-in expired. Start again below.',cancelled:'Sign-in cancelled. You can start again.',deleted:'Your schedule and account were removed.',invalid:'Discord could not complete sign-in. Please retry.'}[result]
  const valid=/^#(?:settings|(?:draft|item)=[A-Za-z0-9_-]{22})$/
  let dest=location.hash
  if(valid.test(dest))try{sessionStorage.setItem('bellmark-return',JSON.stringify({dest,until:Date.now()+20*MIN_MS}))}catch{}
  if(problem)history.replaceState(null,'','/app')
  await refresh(true)
  if(!data)return login(problem)
  try{
    const d=JSON.parse(sessionStorage.getItem('bellmark-return'))
    if(!dest&&d?.until>Date.now()&&valid.test(d.dest))dest=d.dest
    sessionStorage.removeItem('bellmark-return')
  }catch{}
  setupNext=!data.preferences.zone
  if(dest==='#settings')return navigate('settings')
  navigate('list',false)
  if(dest.startsWith('#draft=')){
    const token=dest.slice(7),draft=await api('draft',{token})
    const item=draft.nap?data.items.find(i=>i.id===draft.nap.id):null
    if(draft.nap&&(!item||item.version!==draft.nap.version))throw Error('This reminder has already changed.')
    openForm({token,draft,nap:!!draft.nap})
  }else if(dest.startsWith('#item=')){
    const item=data.items.find(i=>i.id===dest.slice(6))
    if(item)openForm({item})
  }
}
start().catch(e=>{if(!data)login('Unable to open your session. Please sign in again.');flash(e.message,true)})
function updateIfIdle(){
 if(data&&!document.hidden&&view==='list'&&!document.querySelector('dialog[open]'))refresh().catch(()=>{})
}
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()})
document.addEventListener('visibilitychange',updateIfIdle)
setInterval(updateIfIdle,45000)
