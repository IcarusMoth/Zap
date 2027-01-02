"""Run the exact Android XPI in a disposable desktop Gecko profile, with local HTTP only."""
import http.server
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
import time
import zipfile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'browser/tests'))
from firefox import Handler, BROWSER, check_article, check_late_article, check_reader, check_player

# Mount the real toolbar inside the disposable test add-on on a single fixture.
OPEN_POPUP = b"""
browser.tabs.onUpdated.addListener((id,change,tab)=>{
  if (change.status!=='complete' || !tab.url || new URL(tab.url).pathname!=='/picker') return;
  const popup=document.createElement('iframe');
  popup.src=browser.runtime.getURL('sponsor.html');
  document.body.append(popup);
});
"""
PROBE = b"""
(async()=>{
  for (let i=0;i<80 && document.querySelectorAll('#controls details').length<6;i++)
    await new Promise(resolve=>setTimeout(resolve,50));
  if (document.querySelectorAll('#controls details').length<6 ||
      document.querySelector('#community').getAttribute('aria-checked')!=='false') return;
  const [tab]=await browser.tabs.query({active:true,currentWindow:true});
  const pref=await browser.runtime.sendMessage({kind:'preference',key:'gpc',value:false});
  if (!pref?.ok) return;
  await browser.storage.local.set({mobileSkips:{paid:true,creator:true,community:false}});
  const s=await browser.runtime.sendMessage({kind:'sponsorStatus'});
  if (s.desktop==='both' && s.mode==='off')
    await browser.tabs.sendMessage(tab.id,{kind:'armPicker',site:'publisher.test',mode:'temporary'});
})();
"""

class Mobile(Handler):
    def do_GET(self):
        if self.path == '/ad.js':
            self.server.ad_requests += 1
            data = b'window.adLoaded=true'
            mime = 'application/javascript'
        elif self.path == '/picker':
            mime = 'text/html'
            data = b"""<!doctype html><style>#pick{display:block;width:140px;height:110px}</style>
<a id="pick" href="#wrong">This link should stay inactive</a>"""
        elif self.path == '/page':
            self.server.gpc = self.headers.get('Sec-GPC')
            data = b"""<!doctype html><meta name="viewport" content="width=device-width">
<style>article{height:300vh}.modal{position:fixed;inset:0;background:black}</style>
<main><article>This editorial example discusses ad blockers.</article></main>
<div class="ad-slot" id="placement">Test ad</div><div id="normal">Weather</div>
<div class="leaderboard"><iframe title="Advertisement"></iframe><img alt="Fallback" width=300 height=60></div>
<iframe title="Weather map"></iframe>
<div role="dialog" class="modal"><h2>Please disable your ad blocker</h2><button>Allow ads</button></div>
<script>setTimeout(()=>{
  document.body.style.overflow='hidden';
  const portal=document.createElement('div');
  portal.style.cssText='position:fixed;inset:0;background:black';
  portal.innerHTML='<h2>Please turn off your <span>ad</span> bl&#8203;ocker</h2><button>Continue</button>';
  document.body.append(portal);
},300)</script>
<script src="http://blocked.zap.invalid:%d/ad.js"></script>""" % self.server.server_port
            mime = 'text/html'
        else:
            return super().do_GET()
        self.send_response(200)
        self.send_header('Content-Type', mime)
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(data)


def run(work, server, xpi):
    with socket.socket() as free:
        free.bind(('127.0.0.1', 0))
        port = free.getsockname()[1]
    profile = work / 'profile'
    profile.mkdir()
    addon = 'web-android@zap.mobile'
    prefs = {
        'marionette.port': port, 'browser.startup.page': 0, 'browser.shell.checkDefaultBrowser': False,
        'browser.startup.homepage': 'about:blank', 'datareporting.policy.dataSubmissionEnabled': False,
        'browser.newtabpage.enabled': False, 'app.update.auto': False, 'extensions.update.enabled': False,
        'network.trr.mode': 5, 'network.proxy.type': 1, 'network.proxy.http': '127.0.0.1',
        'network.proxy.http_port': 1, 'network.proxy.ssl': '127.0.0.1', 'network.proxy.ssl_port': 1,
        'network.proxy.no_proxies_on': '127.0.0.1,publisher.test,blocked.zap.invalid,m.youtube.test',
        'network.dns.localDomains': 'publisher.test,blocked.zap.invalid,m.youtube.test', 'network.dns.disablePrefetch': True,
        'network.captive-portal-service.enabled': False, 'network.connectivity-service.enabled': False,
    }
    (profile / 'user.js').write_text(''.join(
        'user_pref(' + json.dumps(k) + ', ' + json.dumps(v) + ');\n' for k, v in prefs.items()))
    proc = subprocess.Popen([BROWSER, '--headless', '--no-remote', '--profile', str(profile),
                             '--marionette', 'about:blank'], env={**os.environ, 'MOZ_NO_REMOTE':'1', 'HOME':str(work)},
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(180):
            if proc.poll() is not None:
                raise RuntimeError('Headless Firefox exited')
            try:
                sock = socket.create_connection(('127.0.0.1', port), timeout=0.3)
                break
            except OSError:
                time.sleep(0.1)
        else:
            raise RuntimeError('Could not connect to temporary Firefox profile')
        with sock, sock.makefile('rb') as stream:
            sock.settimeout(30)

            def recv():
                digits = b''
                while True:
                    c = stream.read(1)
                    if c == b':':
                        return json.loads(stream.read(int(digits)))
                    if not c.isdigit():
                        raise ValueError('Malformed Marionette response')
                    digits += c

            assert recv()['marionetteProtocol'] == 3
            index = 0

            def command(name, **params):
                nonlocal index
                index += 1
                payload = json.dumps([0, index, name, params]).encode()
                sock.sendall(str(len(payload)).encode()+b':'+payload)
                reply = recv()
                assert reply[0:2] == [1, index] and not reply[2], str(reply[2])[:500]
                return reply[3]

            def script(js):
                return command('WebDriver:ExecuteScript', script=js, args=[], newSandbox=True)['value']

            def wait(js, expected):
                for _ in range(80):
                    result = script(js)
                    if result == expected:
                        return
                    time.sleep(0.05)
                raise AssertionError((result, expected))

            session = command('WebDriver:NewSession', capabilities={'alwaysMatch':{}})
            assert Path(session['capabilities']['moz:profile']).resolve() == profile.resolve()
            print('Gecko desktop', session['capabilities']['browserVersion'], flush=True)
            origin = 'http://publisher.test:' + str(server.server_port)
            visible = """return ['#placement','.modal','#normal','article'].map(
              s=>!!document.querySelector(s).getClientRects().length);"""
            extras = """const portal=document.querySelector('body > div:last-child');
              if (!portal) return null;
              return [!!portal.getClientRects().length,
                !!document.querySelector('.leaderboard img').getClientRects().length,
                !!document.querySelector('iframe[title=Advertisement]').getClientRects().length,
                !!document.querySelector('iframe[title="Weather map"]').getClientRects().length,
                getComputedStyle(document.body).overflowY==='hidden'];"""
            server.ad_requests = 0
            command('WebDriver:Navigate', url=origin+'/page')
            assert server.ad_requests == 1 and script(visible) == [True]*4
            wait(extras,[True]*5)
            assert command('Addon:Install', path=str(xpi), temporary=True)['value'] == addon
            time.sleep(2)
            command('WebDriver:Navigate', url=origin+'/page')
            wait(visible, [False, False, True, True])
            wait(extras,[False,False,False,True,False])
            print('PASS delayed portal, page scroll, inline ad frame and fallback, weather map preserved')
            assert server.gpc == '1' and server.ad_requests == 1, (server.gpc, server.ad_requests)
            assert script("return navigator.globalPrivacyControl===true;")
            print('PASS ad request denied, cosmetic slots, blocker dialog, editorial content, GPC page and HTTP')
            check_article(command, origin+'/article', True)
            check_late_article(command, origin+'/article-late', True)
            check_reader(command, origin+'/article-reader', True)
            print('PASS automatic reader, delayed overlay, preserved scrolling, complete body and Escape', flush=True)
            # A second copy mounts the popup and maps only the mobile player
            # to a synthetic HTTP endpoint on this same loopback server.
            command('Addon:Uninstall', id=addon)
            control = work / 'controls.xpi'
            with zipfile.ZipFile(xpi) as src, zipfile.ZipFile(control,'w') as out:
                for name in src.namelist():
                    data = src.read(name)
                    if name == 'android.js':
                        data += OPEN_POPUP
                    if name == 'mobile.js':
                        data += PROBE
                    if name == 'manifest.json':
                        data = data.replace(b'https://m.youtube.com/', b'http://m.youtube.test/')
                    if name in ('youtube-response.js','youtube-player.js'):
                        data = data.replace(b'https:',b'http:').replace(
                            b'youtube.com',b'youtube.test').replace(rb'youtube\.com',rb'youtube\.test')
                    out.writestr(name, data)
            command('WebDriver:Navigate', url='about:blank')
            command('Addon:Install', path=str(control), temporary=True)
            time.sleep(1)
            command('WebDriver:Navigate', url=origin+'/picker')
            wait("return getComputedStyle(document.elementFromPoint(60,60)).cursor;", 'crosshair')
            command("WebDriver:PerformActions", actions=[{"type":"pointer","id":"finger",
                    "parameters":{"pointerType":"touch"},"actions":[
                        {"type":"pointerMove","duration":0,"x":60,"y":60},
                        {"type":"pointerDown","button":0},{"type":"pointerUp","button":0}]}])
            wait("return !document.querySelector('#pick').getClientRects().length && !location.hash;", True)
            command('WebDriver:Navigate', url=origin+'/page')
            wait(visible, [False, False, True, True])
            assert not server.gpc and server.ad_requests == 1
            print('PASS popup, touch picker, both chapter settings, community opt-out, GPC off, DNR active')
            watch = origin.replace('publisher.test','m.youtube.test')+'/watch?v=zap-test-00'
            check_player(command, watch, True)
            check_player(command, origin+'/watch?v=zap-test-00', False)
            print('PASS mobile player scripts, chapters, player restoration and unrelated-site isolation')
            command('Addon:Uninstall', id=addon)
            command('WebDriver:Navigate', url=origin+'/page')
            assert server.ad_requests == 2 and script(visible) == [True]*4
            command('Marionette:Quit', flags=['eForceQuit'])
            print('PASS extension removal restores baseline')
    finally:
        try:
            proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            proc.terminate()
            proc.wait(timeout=8)


if __name__ == '__main__':
    path = Path(sys.argv[1]).resolve() if len(sys.argv)>1 else ROOT / 'dist/Mobile/Zap-Firefox-Android.xpi'
    with tempfile.TemporaryDirectory(prefix='zap-android-web-') as directory, \
            http.server.ThreadingHTTPServer(('127.0.0.1', 0), Mobile) as local:
        threading.Thread(target=local.serve_forever, daemon=True).start()
        try:
            run(Path(directory), local, path)
        finally:
            local.shutdown()
