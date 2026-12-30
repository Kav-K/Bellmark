'use strict'
const {randomBytes,createCipheriv,createDecipheriv,createHmac,createHash,timingSafeEqual}=require('node:crypto')
const ORIGIN='https://remind.kaveenk.com', APP='1587735276099338384', INSTALL='https://discord.com/oauth2/authorize?client_id='+APP
const MIN=60000, HOUR=60*MIN, DAY=HOUR*24
class Problem extends Error{constructor(message,status=400){super(message);this.status=status}}
function check(ok,msg='Please check your entry.',status=400){if(!ok)throw new Problem(msg,status)}
function text(s,max=240,optional=false){
  check(typeof s==='string'&&s.length<=max&&!/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(s),'Use plain text of up to '+max+' characters.')
  s=s.trim().replace(/\s+/g,' ');check(optional||s,'Please enter a reminder.');return s
}
function dict(obj,keys){
  check(obj&&typeof obj==='object'&&Object.getPrototypeOf(obj)===Object.prototype&&Object.keys(obj).every(k=>keys.includes(k)),'Invalid fields.')
  return obj
}
function bool(flag,def=false){check(flag===undefined||typeof flag==='boolean','Choose on or off.');return flag??def}
const id=(n=16)=>randomBytes(n).toString('base64url')
const hash=value=>createHash('sha256').update(value).digest('base64url')
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b))
const validSnow=s=>typeof s==='string'&&/^[1-9]\d{14,19}$/.test(s)
const validId=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{22}$/.test(s)
function vault(key){
  if(!Buffer.isBuffer(key)||key.length!==32)throw new Error('Storage unavailable')
  const derive=part=>createHmac('sha256',key).update('bellmark/v1/'+part).digest()
  const mac=derive('index'),cipher=derive('content')
  return {
    tag:(kind,value)=>createHmac('sha256',mac).update(kind+'\0'+value).digest('base64url'),
    seal(aad,plain){
      const iv=randomBytes(12), enc=createCipheriv('aes-256-gcm',cipher,iv)
      enc.setAAD(Buffer.from('b1/'+aad));const c=Buffer.concat([enc.update(JSON.stringify(plain),'utf8'),enc.final()])
      return Buffer.concat([iv,enc.getAuthTag(),c]).toString('base64url')
    },
    open(aad,wrapped){
      const b=Buffer.from(wrapped,'base64url'),dec=createDecipheriv('aes-256-gcm',cipher,b.subarray(0,12))
      dec.setAAD(Buffer.from('b1/'+aad));dec.setAuthTag(b.subarray(12,28))
      return JSON.parse(Buffer.concat([dec.update(b.subarray(28)),dec.final()]).toString('utf8'))
    }
  }
}
function sourceUrl(src){
  if(src==null)return null
  check(validSnow(src.channel)&&validSnow(src.message)&&(src.guild==='@me'||validSnow(src.guild)),'This message cannot be linked.')
  return 'https://discord.com/channels/'+src.guild+'/'+src.channel+'/'+src.message
}
function notice(e){return e instanceof Problem?e.message:'Something interrupted that action. Check /reminders before trying again.'}
module.exports={ORIGIN,APP,INSTALL,MIN,HOUR,DAY,Problem,check,text,dict,bool,id,hash,same,validSnow,validId,vault,sourceUrl,notice}
