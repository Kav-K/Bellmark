#!/usr/bin/env python3
"""Produce a deterministic archive with no host configuration or secrets."""
import base64
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess
import tarfile

ROOT = Path(__file__).resolve().parent.parent
SOURCES = """
LICENSE billing.js brand.png discord.js events.js gateway.js intake.js owner.js package.json
package-lock.json phone.js phone-service.js planner.js publish.js rpc.js runtime.js
server.js time.js util.js web.js
""".split()
ASSETS = """
DM-Sans-OFL.txt Fraunces-OFL.txt bell.svg calendar.html calendar.js display.woff2
font.woff2 index.html limits.css limits.js owner.html privacy.html robots.txt
site.css site.js terms.html verify.html verify.js
""".split()
REPO = "Kav-K/Bellmark"

def check(ok,reason):
    if not ok:
        raise ValueError(reason)

def sha(raw):
    return hashlib.sha256(raw).hexdigest()

def output(meta):
    return (json.dumps(meta,sort_keys=True,ensure_ascii=True,separators=(',',':'))+'\n').encode()

def embed_previews(root, html):
    """Serve the three public examples on the consent page without third-party requests."""
    for step in ('verify', 'before', 'after'):
        source = root / 'docs' / 'sms' / (step + '.jpg')
        check(source.is_file() and not source.is_symlink(), 'Missing sample screenshot')
        image = source.read_bytes()
        check(image.startswith(b'\xff\xd8') and image.endswith(b'\xff\xd9') and len(image) < 100_000,
              'Expected a small JPEG sample')
        placeholder = ('../docs/sms/' + source.name).encode()
        check(html.count(placeholder) == 1, 'Check screenshot reference')
        html = html.replace(placeholder, b'data:image/jpeg;base64,' + base64.b64encode(image))
    return html

def sources(root):
    paths = SOURCES + ['static/'+p for p in ASSETS]
    packages = json.loads((root/'package-lock.json').read_bytes())['packages']
    for key, info in packages.items():
        if not key:
            continue
        check(key.startswith('node_modules/') and info['resolved'].startswith('https://registry.npmjs.org/')
              and info['integrity'].startswith('sha512-'), 'Require integrity-pinned npm dependencies')
        check((root/key/'package.json').is_file(),'Missing runtime dependency')
    for p in (root/'node_modules').rglob('*'):
        check(not p.is_symlink(),'No links allowed in release')
        n=p.relative_to(root).as_posix()
        if p.is_file() and n!='node_modules/.package-lock.json':
            check(any(n.startswith(k+'/') for k in packages if k),'Unknown dependency')
            paths.append(n)
    for name in sorted(paths):
        f=root/name
        check(f.is_file() and not f.is_symlink(), 'Missing input '+name)
        raw = f.read_bytes()
        if name == 'static/terms.html':
            raw = embed_previews(root, raw)
        yield name, raw

def build(root,commit,out):
    check(re.fullmatch('[0-9a-f]{40}',commit),'Expected a full Git revision')
    manifest={'repository':REPO,'schema':1,'commit':commit,'files':{}}
    out.mkdir(exist_ok=True,parents=True)
    name=out/'bellmark.tar'
    with tarfile.open(name,'w',format=tarfile.USTAR_FORMAT) as archive:
        def add(n,raw):
            info=tarfile.TarInfo(n)
            info.mode=0o444
            info.mtime=0
            info.size=len(raw)
            archive.addfile(info, io.BytesIO(raw))
        for rel,b in sources(root):
            manifest['files'][rel]=sha(b)
            add(rel,b)
        raw=output(manifest)
        add('release.json',raw)
        (out/'release.json').write_bytes(raw)
    checksum=sha(name.read_bytes())
    (out/'SHA256SUMS').write_text(checksum+'  bellmark.tar\n'+sha(raw)+'  release.json\n')
    print(commit,checksum,len(manifest['files']),'files')

if __name__=='__main__':
    revision=subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip()
    build(ROOT,revision,ROOT/'dist')
