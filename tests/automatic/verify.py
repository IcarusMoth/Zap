"""Verify only active Zap-owned entries. No per-app queries or HTTP requests."""
from pathlib import Path
import hashlib, socket, sys
root = Path(__file__).resolve().parents[2]
data = Path('/private/etc/hosts').read_bytes()
start, end = b'# Zap automatic v1 ', b'# End Zap automatic v1\n'
if start not in data:
    print('Automatic protection is off')
    sys.exit(1)
if data.count(start)!=1 or data.count(end)!=1:
    sys.exit('Ambiguous or incomplete Zap section')
checksum,_,tail = data.partition(start)[2].partition(b'\n')
body = tail.partition(end)[0]
if hashlib.sha256(body).hexdigest().encode() != checksum:
    sys.exit('Changed Zap section')
rows = body.splitlines()
names = [row[8:].decode('ascii') for row in rows[::2]]
if not names or len(names)*2!=len(rows) or names!=sorted(set(names)):
    sys.exit('Unexpected host count/order')
for pos,name in enumerate(names):
    if rows[2*pos:2*pos+2] != [b'0.0.0.0 '+name.encode(),b':: '+name.encode()]:
        sys.exit('Non-Zap mapping')
print(len(names),'unique automatic IPv4 and IPv6 pairs')
for pack in ('automatic', 'expanded', 'maximum', 'detected'):
    source = root/'shared'/(pack+'.txt')
    if not source.exists(): continue
    proposed = {h for h in source.read_text().splitlines() if h and not h.startswith('#')}
    print(pack, len(proposed.intersection(names)), 'of', len(proposed))
known=['overwolf-d.openx.net','ads.pubmatic.com','s.nitropay.com','securepubads.g.doubleclick.net',
       'pagead2.googlesyndication.com','ib.adnxs.com','fastlane.rubiconproject.com','ads.rubiconproject.com',
       'imasdk.googleapis.com','video-ads.rubiconproject.com','web-banner.ads.aps.amazon-adsystem.com',
       'web-video.ads.aps.amazon-adsystem.com','rtbvast-use1.smartadserver.com','ox-rtb-us-west1.openx.net']
good=failed=0
for host in known:
    if host not in names:continue
    try:
        answers={r[4][0] for r in socket.getaddrinfo(host,443,0,socket.SOCK_STREAM)}
    except OSError:answers=set()
    if answers and answers.issubset({'0.0.0.0','::'}): good+=1
    else: failed+=1;print('Check system resolution for',host)
print(good,'of',good+failed,'active ad-server samples resolved only to blocked addresses')
sys.exit(1 if failed else 0)
