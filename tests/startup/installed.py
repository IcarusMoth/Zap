"""Read only Zap's own registration and current DNS session's synthetic reply."""
import os, pathlib, plistlib, re, socket, subprocess, sys
def run(*args, data=None):
    return subprocess.run(args,input=data,capture_output=True).stdout
app=pathlib.Path.home()/'Applications/Zap.app'
with open('/Library/LaunchDaemons/personal.zap.routing.plist','rb') as f:
    settings=plistlib.load(f)
info=subprocess.run(['/usr/bin/codesign','-dv','--verbose=4',str(app)],capture_output=True).stderr
cdhash=re.search(rb'\nCDHash=([a-f0-9]{40})\n',info)[1].decode()
tool='/Library/PrivilegedHelperTools/personal.zap.routing'
pin=re.search(r'static let releaseSigner = "([a-f0-9]{40})"',(pathlib.Path(__file__).resolve().parents[2]/'mac/RouteProtocol.swift').read_text())[1]
if settings['ProgramArguments'][2]=='cert-v1-'+pin:
    for file,identity in ((app,'personal.zap.desktop'),(tool,'personal.zap.routing')):
        subprocess.run(['/usr/bin/codesign','--verify','--strict','--all-architectures','--deep',
                        f'-R=identifier "{identity}" and certificate leaf = H"{pin}"',file],check=True)
    client='cert-v1-'+pin
else:
    client=cdhash
    assert (app/'Contents/MacOS/ZapRoute').read_bytes()==pathlib.Path(tool).read_bytes()
assert settings['ProgramArguments']==[tool,str(os.getuid()),client]
for path in [tool,'/Library/LaunchDaemons/personal.zap.routing.plist']:
    item=pathlib.Path(path)
    assert not item.is_symlink() and item.stat().st_uid==0 and not item.stat().st_mode&0o022
print('Verified enrolled app, account and installed helper')
print('Automatic preference:',run('/usr/bin/defaults','read','personal.zap.desktop','AutoLiveDNS').strip())
reg=run('/usr/sbin/scutil',data=b'list State:/Network/Service/ZapLive-.*/DNS\nquit\n')
live=re.findall(rb'ZapLive-([A-Fa-f0-9-]{36})/DNS',reg)
print('Active temporary Zap resolvers',len(live))
if len(live)!=1: sys.exit(2)
addr={a[4][0] for a in socket.getaddrinfo('zap-'+live[0].decode().lower()+'.example.org.',0,socket.AF_INET,socket.SOCK_STREAM)}
print('System session health passed',addr=={'127.0.0.42'})
assert addr=={'127.0.0.42'}
