"""Read only Zap's own registration and current DNS session's synthetic reply."""
import os, pathlib, plistlib, re, socket, subprocess, sys
def run(*args, data=None):
    return subprocess.run(args,input=data,capture_output=True).stdout
app=pathlib.Path.home()/'Applications/Zap.app'
with open('/Library/LaunchDaemons/personal.zap.routing.plist','rb') as f:
    settings=plistlib.load(f)
info=subprocess.run(['/usr/bin/codesign','-dv','--verbose=4',str(app)],capture_output=True).stderr
cdhash=re.search(rb'\nCDHash=([a-f0-9]{40})\n',info)[1].decode()
assert settings['ProgramArguments']==['/Library/PrivilegedHelperTools/personal.zap.routing',str(os.getuid()),cdhash]
assert (app/'Contents/MacOS/ZapRoute').read_bytes()==pathlib.Path(settings['ProgramArguments'][0]).read_bytes()
print('Verified enrolled app, account and installed helper')
print('Automatic preference:',run('/usr/bin/defaults','read','personal.zap.desktop','AutoLiveDNS').strip())
reg=run('/usr/sbin/scutil',data=b'list State:/Network/Service/ZapLive-.*/DNS\nquit\n')
live=re.findall(rb'ZapLive-([A-Fa-f0-9-]{36})/DNS',reg)
print('Active temporary Zap resolvers',len(live))
if len(live)!=1: sys.exit(2)
addr={a[4][0] for a in socket.getaddrinfo('zap-'+live[0].decode().lower()+'.example.org.',0,socket.AF_INET,socket.SOCK_STREAM)}
print('System session health passed',addr=={'127.0.0.42'})
assert addr=={'127.0.0.42'}
