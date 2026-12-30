'use strict'
const {MIN,DAY,ORIGIN,APP,INSTALL,Problem,check,text,sourceUrl,validSnow,notice}=require('./util')
const {options,parseWhen,zones,zone}=require('./time')
const chrono=require('chrono-node')
const every=Object.entries(options).map(([value,name])=>({value,name}))
const boolOpt=(name,description)=>({type:5,name,description})
const opt=(name,description,extra={})=>({type:3,name,description,...extra})
const timing=opt('when','Try in 25 minutes, next Friday at 4pm, or every Monday at 9am',{autocomplete:true,max_length:100})
const zoneOption=opt('timezone','Your city or time zone, such as America/Toronto',{autocomplete:true,max_length:65})
const commands=[
  {type:3,name:'Remind me'},
  {type:1,name:'remind',description:'Send me a private reminder DM at a time I choose',options:[
    opt('thing','What should I remind you about? You can include the time at the end.',{required:true,min_length:1,max_length:240}),timing,
    opt('repeat','Repeat at the same local time',{choices:every}),
    boolOpt('important','Flag as important with optional phone call and follow-up DMs'),
    boolOpt('escalate','Follow up if still unacknowledged. Defaults to on for important reminders.'),
    boolOpt('phone','Include verified phone alerts for this reminder if enabled in setup'),zoneOption]},
  {type:1,name:'reminders',description:'Privately see, snooze, complete, move or cancel my reminders'},
  {type:1,name:'setup',description:'Set my time zone, check DM delivery and optionally verify a phone',options:[zoneOption,
    {type:4,name:'followups',description:'Follow-up DMs for important reminders',choices:[{name:'None',value:0},{name:'After 5 minutes',value:1},{name:'After 5 and 15 minutes',value:2}]}]},
  {type:1,name:'version',description:'Check Bellmark’s live revision, public source and privacy boundaries'},
  {type:1,name:'timezone',description:'Set the local time zone for new reminders',options:[{...zoneOption,required:true}]}
].map(c=>({...c,integration_types:[1],contexts:[0,1,2]}))

const row=(...components)=>({type:1,components:components.filter(Boolean)})
const btn=(label,custom_id,style=2)=>({type:2,label,style,custom_id})
const link=(label,url)=>({type:2,label,style:5,url})
const jump=m=>m.jump&&link('Jump to message',m.jump)
const label=(label,component,description)=>({type:18,label,component,...description&&{description}})
const field=(custom_id,placeholder,max_length=100,required=false,value='')=>({type:4,style:1,custom_id,placeholder,required,max_length,...value&&{value}})
const select=(custom_id,choices,pick)=>({type:3,custom_id,options:choices.map(([value,label])=>({label,value,default:value===pick})),min_values:1,max_values:1,required:true})
const marker=m=>m.id+':'+m.version
const when=ms=>'<t:'+Math.floor(ms/1000)+':F>'
const rel=ms=>'<t:'+Math.floor(ms/1000)+':R>'
const plain=t=>t.replace(/([\\*~|_>\x60#\[\]<])/g,'\\$1').replace(/@/g,'@\u200b')
const clip=(t,n)=>t.length>n?t.slice(0,n-1)+'…':t
const title=m=>(m.important?'🔔  ':'')+plain(m.note)
const flag=m=>m.rule==='once'?'':(' · '+options[m.rule])
const line=m=>title(m)+'\n'+when(m.due)+flag(m)
const secure={parse:[],replied_user:false}
const response=(content,components=[])=>({type:4,data:{content,components,flags:64,allowed_mentions:secure}})
const modal=(title,custom_id,components)=>({type:9,data:{title,custom_id,components}})
const picker=()=>['picker','Choose a date on the calendar']
const durations=[['10m','In 10 minutes'],['30m','In 30 minutes'],['1h','In 1 hour'],['3h','In 3 hours'],['tomorrow at 9am','Tomorrow at 9 AM'],['in 1 week','In 1 week'],picker()]
const custom=(v={})=>label('Or type a time',field('when','next Friday at 4pm',100,false,v.when||''),'A typed time overrides the choice above.')
const repeatPicker=v=>label('Repeat',select('repeat',Object.entries(options),v.rule||'once'))
const setupButton=()=>link('Time zone & phone',ORIGIN+'/app#settings')
const manageButton=()=>btn('My reminders','list:0')
const testButton=()=>btn('Send a test DM','test',1)
const appLink=(path,label='Open calendar')=>link(label,ORIGIN+'/app'+(path||''))
const menuButton=m=>btn('Manage','item:'+marker(m))
function scheduleModal(token,initial={},edit=false){
  return modal(edit?'Reschedule reminder':'Remind me','form:'+token,[
    label('When?',select('choice',durations,'1h')),custom(initial),
    label(edit?'Reminder':'A note for yourself',field('note','What to come back to',240,!!edit&&!initial.jump,initial.note||'')),
    repeatPicker(initial),
    label('Important',{type:23,custom_id:'important',default:!!initial.important},'Use your important notification settings, including calls if enabled.')
  ])
}
function values(components){
  const out=Object.create(null)
  for(const entry of components||[]){
    const c=entry.component||entry.components?.[0]||entry
    if(c.custom_id)out[c.custom_id]=c.values?.[0]??c.value
  }
  return out
}
function actions(m,manager=false){
  const mark=marker(m)
  const a=[row(btn('Done','done:'+mark,3),btn('Snooze','snooze:'+mark,1),btn('Reschedule','move:'+mark),jump(m))]
  if(manager)a.push(row(btn(m.rule==='once'?'Cancel reminder':'Cancel series','confirm:'+mark,4),manageButton(),appLink('#item='+m.id,'Edit on the web')))
  return a
}
function delivery(m,kind){
  const header=kind==='again1'?'Still on your list · 5 min':kind==='again2'?'Last follow-up · 15 min':m.important?'Important reminder':'Reminder'
  const extra=m.rule==='once'?'':'\nDone marks this occurrence complete. Next '+when(m.next)+'.'
  return {embeds:[{title:header,description:plain(m.note),color:m.important?0xd95d29:0x20705b,fields:[{name:'Scheduled for',value:when(m.due)+flag(m)+extra}]}],components:actions(m),allowed_mentions:secure}
}
function confirm(p,uid,m,message='Scheduled'){
  const u=p.member(uid),r=p.policy().limits
  const n=m.escalate?Math.min(r.repeats,u.follow):0
  const lines=['**'+message+'** · '+rel(m.due),line(m)]
  if(n)lines.push('If unacknowledged, I’ll DM again after '+(n===1?'5 minutes.':'5 and 15 minutes.'))
  if(m.phone&&r.phone)lines.push('Phone alerts only if you’ve opted in.'+(m.important?' Calls require separate consent.':''))
  if(!u.enabled)lines.push('**Delivery paused.** Resume it in /setup.')
  if(!u.zone)lines.push('Set your time zone in /setup for calendar reminders.')
  if(u.dmState==='blocked')lines.push('**Discord blocked your last DM.** Check your app and privacy settings, then use /setup to test.')
  return response(lines.join('\n'),[row(menuButton(m),btn('Reschedule','move:'+marker(m)),jump(m),setupButton())])
}
function privateList(p,uid,page=0){
  const items=p.list(uid),maxPage=Math.max(Math.ceil(items.length/4)-1,0)
  page=Math.max(0,Math.min(maxPage,Number(page)||0))|0
  if(!items.length)return response('**Your list is clear.**\nUse /remind, or choose **Apps → Bellmark → Remind me** on a message.',[row(btn('New reminder','new',1),setupButton(),appLink())])
  const slice=items.slice(4*page,4*page+4)
  const content=['**My reminders** · '+items.length+(maxPage?' · Page '+(page+1)+' of '+(maxPage+1):'')+(p.member(uid).enabled?'':' · Delivery paused')]
  const list=[]
  for(const [i,m] of slice.entries()){
    let extra=''
    if(['failed','missed','paused','limit','blocked'].includes(m.state.dm))extra=' · DM '+m.state.dm
    content.push((i+1)+'. '+clip(title(m),155)+'\n'+when(m.due)+flag(m)+extra)
    list.push({label:(i+1)+'. '+clip(m.note,86),value:marker(m),description:options[m.rule]+' · '+m.zone})
  }
  return response(content.join('\n\n'),[
    row({type:3,custom_id:'choose',placeholder:'Choose a reminder to manage',options:list}),
    row(page>0&&btn('Previous','list:'+(page-1)),page<maxPage&&btn('Next','list:'+(page+1)),btn('New','new',1),appLink(),btn('Settings','setup'))])
}
function setup(p,uid){
  const u=p.member(uid)
  return response('**Your Bellmark settings**\n'+
    (u.zone?'New reminders use **'+u.zone+'**.':'Set a time zone with /timezone or use your browser’s local time below.')+
    '\n'+['No repeat DMs.','One follow-up DM after 5 minutes.','Follow-up DMs after 5 and 15 minutes.'][Math.min(u.follow,p.policy().limits.repeats)]+
    '\nSend a test DM to confirm delivery. Texts and calls require a verified number and separate opt-in on the website.'+
    (u.enabled?'':'\n**All delivery is paused.**'),
    [row(setupButton(),testButton(),btn(u.enabled?'Pause all':'Resume all',u.enabled?'pause':'resume')),row(manageButton(),appLink(),link('Privacy',ORIGIN+'/privacy'))])
}
function draftResponse(p,uid,d,reason){
  const token=p.draft(uid,d)
  return response(reason+' Your draft stays private for 20 minutes.',[row(appLink('#draft='+token,'Pick date & time'),btn('Try another time','retry:'+token))])
}
function parseOneLine(note){
  // Preserve the entire repeat instruction even if chrono recognizes only
  // the clock at the end. A failed parse becomes an editable private draft.
  const tailRule=note.match(/^(.+?)\s+((?:every\s+(?:other\s+)?(?:two\s+weeks|day|weekday|weekend|week|month|year|hour|monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?|weekly|daily|monthly|hourly|weekdays|weekends|biweekly|yearly)\b.*)$/i)
  if(tailRule)return {note:tailRule[1].replace(/[,;:]+$/,'').trim(),when:tailRule[2]}
  const short=note.match(/^(.+?)\s+((?:in\s+)?(?:\d+(?:\.\d+)?\s*[dhwms]\s*){1,3})$/i)
  if(short)return {note:short[1].replace(/[,;:]+$/,'').trim(),when:short[2]}
  const matches=chrono.parse(note)
  if(!matches.length)return {note}
  const c=matches.at(-1)
  if(c.index<1||c.index+c.text.length<note.length-1||c.end)return {note}
  const before=note.slice(0,c.index).trim()
  const repeat=before.match(/\bevery(?: other)?$/i)
  const tail=repeat?repeat[0]+' '+c.text:c.text
  return {note:before.slice(0,repeat?repeat.index:undefined).replace(/(?:\s+(?:on|at|by|in))?[ ,:;-]*$/i,'').trim(),when:tail}
}
function autoComplete(p,uid,opts,key){
  const raw=String(opts[key]||'').trim().toLowerCase()
  if(key==='timezone'){
    const term=raw.replaceAll(' ','_')
    const choices=zones.filter(z=>z.toLowerCase().includes(term)).slice(0,25).map(z=>({name:z.replaceAll('_',' '),value:z}))
    return {type:8,data:{choices}}
  }
  const saved=p.one('SELECT zone FROM members WHERE uid=?',uid)?.zone
  let z=saved
  if(opts.timezone)try{z=zone(opts.timezone)}catch{}
  const choices=[]
  if(raw)try{
    const t=parseWhen(raw,z,opts.repeat||'once',p.clock())
    choices.push({name:clip(t.label+(t.rule==='once'?'':' · '+options[t.rule]),99),value:opts.when})
  }catch{}
  for(const ex of ['in 10 minutes','in 30 minutes','in 1 hour','tomorrow at 9am','next Friday at 4pm','every weekday at 9am','every Monday at 9am']){
    if(!z&&!ex.startsWith('in '))continue
    if((!raw||ex.toLowerCase().includes(raw))&&!choices.some(c=>c.value===ex))choices.push({name:ex,value:ex})
  }
  return {type:8,data:{choices}}
}
function interact(p,i){
  let uid
  try{
    check(i.application_id===APP&&[2,3,4,5].includes(i.type),'Unexpected interaction.')
    const actor=i.member?.user||i.user
    check(validSnow(actor?.id)&&!actor.bot,'Use a personal Discord account.')
    const owner=i.authorizing_integration_owners?.['1']
    // An ordinary bot DM button can omit the installation owner. Resolve the
    // actor independently and scope every lookup, action and draft to that actor.
    const botDm=!i.guild_id&&i.context===1&&[3,5].includes(i.type)
    check(owner===actor.id||(!owner&&botDm),'Add Bellmark to your own account first at '+ORIGIN+'.')
    check(validSnow(i.id),'Invalid interaction.')
    if(!p.claim(i.id))return null
    uid=p.uidFor(actor.id)
    const d=i.data||{},opts=Object.fromEntries((d.options||[]).map(x=>[x.name,x.value]))
    if(i.type===4){if(!p.hit(uid,'complete',50,MIN))return {type:8,data:{choices:[]}}
      return autoComplete(p,uid,opts,d.options?.find(x=>x.focused)?.name)}
    check(p.hit(uid,'action',35,MIN),'Wait a moment before trying another action.',429)
    if(i.type===2&&d.name==='version'){
      const build=p.measure?.()
      return response('**Bellmark · public source**\n'+(build?.checked?'Running revision '+build.commit+'\nArchive SHA-256 '+build.bundleSHA256:'The running revision could not be verified.')+
        '\nI don’t scan your chats. I keep a link to a message you select, not its contents, attachments or author. Your own note is saved for delivery.',
        [row(link('Verify this build',ORIGIN+'/verify'),link('Source','https://github.com/Kav-K/Bellmark'),link('Privacy',ORIGIN+'/privacy'))])
    }
    uid=p.enter(actor.id,owner===actor.id)
    function save(draft){
      let {src,input,edit}=draft
      if(input.when==='picker')return draftResponse(p,uid,draft,'Choose the exact date and time on the calendar.')
      try{
        if(edit)return confirm(p,uid,p.change(uid,{...input,...edit,action:'edit'}),'Rescheduled')
        return confirm(p,uid,p.create(uid,input,src))
      }catch(e){if(!(e instanceof Problem)||e.status!==400)throw e
        return draftResponse(p,uid,draft,e.message)}
    }
    if(i.type===2){
      if(d.name==='Remind me'&&d.type===3){
        const src={channel:i.channel_id,guild:i.guild_id||'@me',message:d.target_id}
        sourceUrl(src)
        // Discard the resolved source message, author and attachments entirely.
        return scheduleModal(p.draft(uid,{src,input:{}}))
      }
      if(d.name==='setup'||d.name==='timezone'){
        let patch={}
        if(opts.timezone)patch.zone=opts.timezone
        if(opts.followups!==undefined)patch.follow=opts.followups
        p.preferences(uid,patch);return setup(p,uid)
      }
      if(d.name==='reminders')return privateList(p,uid)
      if(d.name==='remind'){
        if(opts.timezone)p.preferences(uid,{zone:opts.timezone})
        const parsed=opts.when?{note:opts.thing,when:opts.when}:parseOneLine(text(opts.thing))
        const input={...parsed,rule:opts.repeat||'once',important:opts.important||false,phone:opts.phone!==false}
        if(opts.escalate!==undefined)input.escalate=opts.escalate
        if(!input.when||!input.note)return scheduleModal(p.draft(uid,{input}),input)
        return save({input})
      }
      throw new Problem('Choose /remind, /reminders or /setup.')
    }
    let [act,key,rev]=String(d.custom_id||'').split(':')
    if(i.type===5){
      const f=values(d.components)
      if(act==='nap'){
        const t=f.when?.trim()||f.choice
        if(t==='picker')return draftResponse(p,uid,{nap:{id:key,version:+rev},input:{}},'Choose your snooze time.')
        return confirm(p,uid,p.change(uid,{id:key,action:'snooze',version:+rev,when:t}),'Snoozed')
      }
      check(act==='form','Reopen the reminder.')
      const draft=p.readDraft(uid,key,true)
      const important=f.important===true||f.important==='true'
      if(!!draft.input.important!==important)delete draft.input.escalate
      Object.assign(draft.input,{note:f.note?.trim()||'',when:f.when?.trim()||f.choice||'1h',rule:f.repeat||'once',important})
      if(draft.edit&&draft.input.escalate===undefined)draft.input.escalate=important
      return save(draft)
    }
    if(act==='list')return privateList(p,uid,key)
    if(act==='setup')return setup(p,uid)
    if(act==='pause'||act==='resume'){p.preferences(uid,{enabled:act==='resume'});return setup(p,uid)}
    if(act==='test'){
      check(p.hit(uid,'testdm',2,HOUR_MS)&&p.hit(uid,'testday',4),'You’ve already tested your DMs recently. Try again later.',429)
      return {type:5,data:{flags:64},testFor:uid}
    }
    if(act==='new')return scheduleModal(p.draft(uid,{input:{}}))
    if(act==='retry'){
      const draft=p.readDraft(uid,key)
      if(draft.nap){key=draft.nap.id;rev=draft.nap.version;act='snooze'}
      else return scheduleModal(key,{...draft.input,when:draft.input.when==='picker'?'':draft.input.when,jump:!!draft.src},!!draft.edit)
    }
    if(act==='choose'){[key,rev]=String(d.values?.[0]).split(':');act='item'}
    const r=p.read(uid,key,+rev),m=p.project(r)
    if(act==='item')return response('**Reminder**\n'+line(m)+'\n'+(m.rule==='once'?'':'Done advances one occurrence. ')+(m.phone?'Uses your verified notification settings.':'Discord only.'),actions(m,true))
    if(act==='confirm')return response(m.rule==='once'?'Cancel this reminder?':'Cancel this reminder and all future occurrences?',[row(btn('Yes, cancel','cancel:'+marker(m),4),btn('Keep it','item:'+marker(m)))])
    if(act==='done'||act==='cancel'){
      const next=p.change(uid,{id:key,version:+rev,action:act})
      if(next)return confirm(p,uid,next,'Done · next occurrence')
      return response(act==='done'?'**Done.** This reminder has been removed.':'Reminder cancelled.',[row(manageButton())])
    }
    if(act==='snooze')return modal('Snooze this reminder','nap:'+marker(m),[
      label('For how long?',select('choice',durations,'10m'),'A delay starts from the due time, or from now if overdue.'),custom()])
    if(act==='move'){
      const draft={src:p.details(r).src,input:{note:m.note,rule:m.rule,important:m.important,phone:m.phone,escalate:m.escalate},edit:{id:key,version:+rev}}
      return scheduleModal(p.draft(uid,draft),m,true)
    }
    throw new Problem('Open /reminders to get a fresh control.')
  }catch(e){
    if(i.type===4)return {type:8,data:{choices:[]}}
    if(!(e instanceof Problem))p.inc('interaction_error')
    return response(notice(e),[row(manageButton(),setupButton())])
  }
}
const HOUR_MS=60*MIN
module.exports={commands,interact,delivery,secure,values,parseOneLine,actions,autoComplete}
