'use strict'
;(()=>{
  const $=id=>document.getElementById(id),repo='https://github.com/Kav-K/Bellmark',api='https://api.github.com/repos/Kav-K/Bellmark/'
  const info=async url=>{
    const response=await fetch(url,{cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',signal:AbortSignal.timeout(11000)})
    if(!response.ok)throw Error()
    return response.json()
  }
  const valid=d=>/^[a-f0-9]{64}$/.test(d)
  const time=ms=>new Date(ms).toLocaleString()
  async function live(){
    const nonce=crypto.randomUUID().replaceAll('-','')
    const d=await info('/build.json?challenge='+nonce)
    if(!d.checked||!d.gateway||d.challenge!==nonce||d.commit!==d.phoneCommit||!valid(d.manifestSHA256)||!valid(d.bundleSHA256)||!/^[a-f0-9]{40}$/.test(d.commit))throw Error()
    for(const a of document.querySelectorAll('[data-code]'))a.href=repo+'/blob/'+d.commit+'/'+a.dataset.code
    $('health').textContent='The web app, bot and phone worker report the same release. Each process checked '+d.files.toLocaleString()+' files.'
    $('commit').textContent=d.commit;$('commit').href=repo+'/commit/'+d.commit
    $('assets').href=repo+'/releases/tag/build-'+d.commit
    $('archive').textContent=d.bundleSHA256;$('manifest').textContent=d.manifestSHA256
    $('time').textContent='Web and bot · '+time(d.webAndBotCheckedAt)+' / Phone · '+time(d.phoneCheckedAt)
    $('verified').hidden=false
    return d
  }
  $('compare').onclick=async()=>{
    $('compare').disabled=true
    const out=$('result')
    out.textContent='Comparing the live revision and both file hashes…'
    try{
      const d=await live()
      const [head,rel]=await Promise.all([info(api+'commits/main'),info(api+'releases/tags/build-'+d.commit)])
      const sha=(name,value)=>rel.assets?.some(a=>a.name===name&&a.digest==='sha256:'+value)
      const signed=rel.assets?.some(a=>a.name==='bellmark.sigstore.json')
      if(!sha('bellmark.tar',d.bundleSHA256)||!sha('release.json',d.manifestSHA256)||!signed)
        out.textContent='The published hashes or attestation file could not be matched. Check the release before proceeding.'
      else if(head.sha!==d.commit)
        out.textContent='Both release hashes match. The main branch currently points to a different commit.'
      else out.textContent='Match. This commit is the tip of main and both hashes match GitHub’s release. Use the independent verification steps below to check the signature.'
    }catch{out.textContent='Unable to compare right now. You can still inspect the raw record and GitHub release.'}
    finally{$('compare').disabled=false}
  }
  live().catch(()=>{$('health').textContent='Unable to confirm all running components. Try again shortly or review the raw record.'})
})()
