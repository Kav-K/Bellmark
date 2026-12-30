#!/usr/bin/env python3
"""Compare signed release contents to the public origin and the main branch."""
import argparse
import json
from pathlib import Path
import secrets
import subprocess
import urllib.request
from verify import REPO,read_payload,verify_signature,require,digest

ORIGIN='https://remind.kaveenk.com'
PAGES={'/':'index.html','/app':'calendar.html','/privacy':'privacy.html','/terms':'terms.html','/verify':'verify.html'}
FILES=('site.css','bell.svg','site.js','verify.js','calendar.js','font.woff2','display.woff2','robots.txt','DM-Sans-OFL.txt','Fraunces-OFL.txt')
PAGES.update({'/'+n:n for n in FILES})
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args):
        return None
def get(route):
    req=urllib.request.Request(ORIGIN+route,headers={'Accept-Encoding':'identity','User-Agent':'Bellmark-Release-Check/1.0','Cache-Control':'no-cache'})
    with urllib.request.build_opener(NoRedirect()).open(req,timeout=16) as r:
        require(r.status==200 and not r.headers.get('cf-mitigated'),'Not an application response')
        require(not r.headers.get('Set-Cookie','').startswith('__Host-'),'Unexpected session')
        response=r.read(2**20)
        require(len(response)<2**20,'Unexpected response size')
        return response

def main():
    p=argparse.ArgumentParser()
    p.add_argument('commit')
    p.add_argument('--folder',type=Path,default=Path('dist'))
    p.add_argument('--cli',default='gh')
    args=p.parse_args()
    verify_signature(args.folder,args.commit,args.cli)
    files,receipt=read_payload(args.folder,args.commit)
    upstream='https://github.com/'+REPO+'.git'
    def head():
        current=subprocess.check_output(['git','ls-remote','--exit-code',upstream,'refs/heads/main'],text=True,timeout=25)
        require(current.split()[0]==args.commit,'The branch moved or this is an older source revision')
    def measure():
        nonce=secrets.token_hex(16)
        result=json.loads(get('/build.json?challenge='+nonce))
        require(result['challenge']==nonce and result['repository']==REPO and result['checked'] is True
                and result['gateway'] is True and result['phoneCommit']==args.commit,'No fresh measurement')
        require(all(result[k]==v for k,v in receipt.items()),'Live release and attested archive differ')
        require(result['files']==len(files)-1,'File count mismatch')
        return result
    head()
    measure()
    seen={}
    for route,name in PAGES.items():
        live=get(route)
        require(live==files['static/'+name],'Live byte mismatch for '+route)
        seen[route]=digest(live)
        print('Match',route,seen[route])
    observation=measure()
    head()
    report={'origin':ORIGIN,'expected':receipt,'measurement':observation,'publicBytes':seen}
    (args.folder/'live-report.json').write_text(json.dumps(report,sort_keys=True,indent=2)+'\n')
    print('PASS: GitHub main, signed archive, running services report, and',len(seen),'public files agree.')
    print('The process measurements are service reports. This is not hardware-backed remote attestation.')
if __name__=='__main__':
    main()
