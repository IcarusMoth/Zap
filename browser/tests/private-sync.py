"""Exercise the installed bridge shape with a local, fake GitHub CLI and two homes."""
import json
import os
import pathlib
import shutil
import stat
import subprocess
import sys
import tempfile

Path = pathlib.Path
if sys.platform != 'darwin':
    raise SystemExit("Run this bridge integration test on macOS")
worker = Path(sys.argv[1] if len(sys.argv)>1 else ".build/combined/Zap.app/Contents/MacOS/ZapDNS").resolve()
fake = r'''#!/usr/bin/python3
import base64,hashlib,json,os,sys
from pathlib import Path
repo='fixture/Zap-Sync'
path=sys.argv[4]
root=Path(os.environ['GH_CONFIG_DIR'])
remote=root/'remote'
user={'login':'fixture','id':11}
if path=='user': result=user
elif path=='repos/'+repo:
 result={'size':int(remote.exists()),'private':not(root/'public').exists(),'fork':False,'archived':False,
         'visibility':'private','full_name':repo,'owner':user}
elif path=='repos/'+repo+'/contents/vault.zap':
 if 'PUT' in sys.argv:
  request=json.load(sys.stdin)
  assert set(request)<={'message','author','committer','content','sha'}
  if remote.exists(): assert request['sha']==hashlib.sha256(remote.read_bytes()).hexdigest()
  remote.write_bytes(base64.b64decode(request['content'],validate=True))
  result={'content':{'sha':hashlib.sha256(remote.read_bytes()).hexdigest()}}
 else:
  result={'content':base64.b64encode(remote.read_bytes()).decode(),'encoding':'base64','sha':hashlib.sha256(remote.read_bytes()).hexdigest()}
else: raise ValueError(path)
print(json.dumps(result))
'''
with tempfile.TemporaryDirectory() as test:
    root=Path(test)
    cli=root/'gh'
    cli.write_text(fake)
    cli.chmod(0o700)
    first,second=[root/name for name in ('first','second')]
    def folder(home):
        path=home/'Library/Application Support/Zap'
        path.mkdir(parents=True,exist_ok=True)
        return path
    def run(home,cmd,ok=True):
        args=[str(worker),cmd]
        if cmd=='--sync-init':
            args.extend(['fixture/Zap-Sync',test])
        result=subprocess.run(args,env={'PATH':test+':/usr/bin:/bin','HOME':str(home)},capture_output=True,timeout=25)
        assert (result.returncode==0)==ok,cmd
    a,b=folder(first),folder(second)
    options='browser-preferences.json'
    rules='browser-rules.json'
    saved=['hide\tsite.example.org\tdiv.banner']
    (a/options).write_text('{"cookies":true}')
    (a/rules).write_text(json.dumps(saved))
    (root/'public').touch()
    run(first,'--sync-init',False)
    assert not (root/'remote').exists()
    (root/'public').unlink()
    run(first,'--sync-init')
    key=a/'sync-key.bin'
    assert stat.S_IMODE(key.stat().st_mode)==0o600
    assert len(key.read_bytes())==32
    data=(root/'remote').read_bytes()
    assert all(x not in data for x in [key.read_bytes(),b'cookies',b'site.example',b'banner'])
    run(second,'--sync-init',False)
    shutil.copy2(key,b/key.name)
    run(second,'--sync-init')
    assert json.loads((b/rules).read_bytes())==saved
    assert (root/'remote').read_bytes()==data
    (b/options).write_text('{"cookies":false}')
    (a/rules).write_text('[]')
    run(first,'--sync-now')
    run(second,'--sync-now')
    run(first,'--sync-now')
    assert json.loads((b/rules).read_bytes())==[]
    assert json.loads((a/options).read_bytes())=={'cookies':False}
    (root/'remote').write_bytes(b'invalid')
    run(second,'--sync-now',False)
    assert json.loads((b/options).read_bytes())=={'cookies':False}
    run(first,'--sync-off')
    run(first,'--sync-now',False)
    print("PASS private ownership gate, 0600 key, encrypted transfer, second device, no-op, merge, deletion, tamper and disconnect")
