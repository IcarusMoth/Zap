"""Optional headless Firefox integration test with a temporary profile and local fixtures."""
import http.server
import contextlib
import uuid
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import threading
import time
import zipfile

ROOT = Path(__file__).resolve().parents[1]
BROWSER = os.environ.get("FIREFOX", "/Applications/Firefox.app/Contents/MacOS/firefox")
hits = []
stream_hits = []
stream_path = "/ondemand/dash/content/42/vid/show/streams/fixture/manifest.mpd"
tracker_path = "/ondemand/dash/content/42/vid/show/streams/fixture/tracking"
PLAIN_READER_CASES = ("manual", "paywall", "shortened", "trimmed", "restored", "replaced")

# Headless Firefox has no clickable toolbar. Run the actual popup document
# inside the disposable XPI, preserving its origin, tab query and messaging.
READER_TOOLBAR = b"""
browser.tabs.onUpdated.addListener((id, change, tab) => {
  if (change.status !== 'complete' || !tab.url) return;
  const target = new URL(tab.url);
  if (target.hostname !== 'publisher.test' || target.pathname !== '/article-manual') return;
  setTimeout(() => {
    const popup = document.createElement('iframe');
    popup.src = browser.runtime.getURL('popup.html');
    document.body.append(popup);
    let attempts = 0;
    const timer = setInterval(() => {
      const button = popup.contentDocument?.getElementById('openReader');
      if (button && !button.disabled && !button.closest('[hidden]')) {
        clearInterval(timer);
        button.click();
      } else if (++attempts === 60) clearInterval(timer);
    }, 50);
  }, 500);
});
"""

# The page itself snapshots the very first assignment. Reading it from
# WebDriver after navigation could mask a late hook or an isolated-world hook.
PLAYER = b"""<!doctype html><script>
var ytInitialPlayerResponse = {
  adPlacements:[{}], adSlots:[{}], playerAds:[{}],
  videoDetails:{videoId:'test'}, playabilityStatus:{status:'OK'}
};
function summary(obj) {
  return [obj.videoDetails.videoId, obj.playabilityStatus.status,
          ...['adPlacements','adSlots','playerAds'].map(k => k in obj)].join('/');
}
const observed = document.documentElement.dataset;
observed.initial = summary(ytInitialPlayerResponse);
fetch('/youtubei/v1/player').then(r => r.json()).then(p => observed.fetch = summary(p));
const xhr = new XMLHttpRequest();
xhr.open('GET','/youtubei/v1/player');
xhr.responseType = 'json';
xhr.onload = () => observed.xhr = summary(xhr.response);
xhr.send();
fetch('/ordinary').then(r => r.json()).then(p => observed.other = summary(p));
</script>
<div id="movie_player" class="html5-video-player">
  <video class="html5-main-video" style="opacity:0.8"></video>
  <button class="ytp-skip-ad-button">Skip ad</button>
</div>
<script>
const chapters=[[0,'Intro'],[4,'Sponsor'],[9,'Main content']].map(([start,title])=>({
  chapterRenderer:{timeRangeStartMillis:start*1000,title:{simpleText:title}}}));
window.ytInitialData={currentVideoEndpoint:{watchEndpoint:{videoId:'zap-test-00'}},playerOverlays:
  {playerOverlayRenderer:{playerBar:{multiMarkersPlayerBarRenderer:{markersMap:[{key:'DESCRIPTION_CHAPTERS',value:{chapters}}]}}}}};
const player = document.getElementById('movie_player');
player.querySelector('video').playbackRate = 1.25;
observed.clicks = 0;
player.querySelector('button').addEventListener('click', () => {
  observed.clicks++;
  player.classList.remove('ad-showing');
});
</script>"""


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        if self.path == "/":
            payload = b"""<!doctype html><title>Zap fixture</title>
<div class="ad-slot" id="slot">Test ad</div><div id="normal">Test content</div>
<script src="/normal.js"></script><script src="/ad.js"></script>
<script src="http://localhost:""" + str(self.server.server_port).encode("ascii") + b"""/partner.js"></script>"""
            mime = "text/html"
        elif self.path == "/learn":
            payload = b"""<!doctype html><title>Learning</title>
<div id="slot" data-ad-slot="fixture"><script src="http://ads.learn.test:""" + \
                str(self.server.server_port).encode("ascii") + b"""/new.js"></script></div>
<div id="normal"><script src="/normal.js"></script></div>"""
            mime = "text/html"
        elif self.path == "/article":
            payload = b"""<!doctype html><title>Route review</title>
<style>html,body{overflow:hidden} article{max-width:600px;margin:auto;font:18px/1.6 sans-serif}
.paywall-overlay{position:fixed;inset:0;display:grid;place-items:center;background:#0009}
section{background:white;padding:48px}</style>
<article><h1>Tram project enters final review</h1>""" + (
                b"<p>The line will connect the local station to the riverside path. "
                b"Residents can comment on the proposed station locations at next week's meeting.</p>" * 20
            ) + b"""<aside id="inline">Subscribe for unlimited access</aside></article>
<div id="overlay" class="paywall-overlay"><section class="subscription-modal" role="dialog" aria-modal="true">
<h2>Subscribe to continue reading</h2><button>Subscribe now</button>
<button aria-label="Close" onclick="this.closest('#overlay').remove();
document.documentElement.style.overflow=document.body.style.overflow='auto'">Close</button>
</section></div>"""
            mime = "text/html"
        elif self.path == "/article-late":
            payload = b"""<!doctype html><title>Local route proposal</title>
<style>
body{margin:0} #shell{position:fixed;top:0;left:0;width:100%;height:100vh;overflow:hidden}
main{height:100vh;overflow:visible}
article{max-width:600px;margin:auto;font:18px/1.6 sans-serif}
#portal{height:0}
.modal-backdrop{position:fixed;inset:0;background:#0009}
#gateway-content{position:fixed;left:0;right:0;bottom:0;height:300px;background:white;
  transform:translateY(100%);opacity:0;animation:drawer 180ms 560ms forwards}
@keyframes drawer{to{transform:translateY(0);opacity:1}}
</style>
<div id="shell"><main><article><h1>Route proposal</h1></article></main></div>
<div id="portal"><div class="modal-backdrop"></div>
<section id="gateway-content" role="dialog">
<label><input type="radio" name="plan" checked>Monthly</label>
<label><input type="radio" name="plan">Annual</label>
<h2>Keep reading</h2><button>Subscribe</button></section></div>
<script>
window.addEventListener('load', () => setTimeout(() => {
  const paragraph = '<p>The new route connects both transit stations to the library. ' +
    'The transit committee will review new station locations at the meeting on Tuesday.</p>';
  document.querySelector('article').insertAdjacentHTML('beforeend', paragraph.repeat(32));
}, 300));
</script>"""
            mime = "text/html"
        elif self.path in ("/article-" + case for case in PLAIN_READER_CASES):
            paragraphs = "".join(
                f"<p>Station {i} serves the waterfront loop. A new tram shelter will protect riders "
                "waiting for the late service. The council scheduled a public review of station "
                "access and pedestrian crossings at the town hall next Thursday.</p>" for i in range(1, 19)
            ).encode()
            payload = (b"<!doctype html><title>Waterfront transit</title>"
                       b"<style>article{max-width:600px;margin:auto;font:18px/1.6 sans-serif}</style>"
                       b"<main><article><h1>Waterfront transit</h1>" + paragraphs + b"</article></main>")
            mime = "text/html"
        elif self.path == "/article-reader":
            paragraphs = "".join(
                f"<p>At stop {index}, the committee reviewed plans for a wider platform and a new ramp. "
                "The proposal would connect the local bus route to the train station without moving "
                "the nearby cycle lane. Riders asked the transit agency to post a timetable at both "
                "entrances before the next meeting.</p>" for index in range(1, 84)
            ).encode()
            payload = b"""<!doctype html><title>Local route review</title>
<style>
body{margin:0} article{max-width:580px;margin:auto;font:18px/1.6 sans-serif}
.locked{position:fixed;inset:0;overflow:hidden}
#gateway-content{position:relative;top:50vh;height:50vh;background:white}
dialog,dialog>div{color:white!important;background:white!important;-webkit-text-fill-color:white!important;scroll-behavior:smooth!important}
</style>
<div id="shell"><main><article><h1>Route review</h1>
<div itemprop="articleBody">""" + paragraphs + b"""</div></article></main></div>
<script>
window.addEventListener('load', () => setTimeout(() => {
  const body = document.querySelector('[itemprop=articleBody]');
  body.replaceChildren(...Array.from(body.children).slice(0,10).map(p => p.cloneNode(true)));
  document.querySelector('main').inert = true;
  document.getElementById('shell').className = 'locked';
  document.body.insertAdjacentHTML('beforeend', `
    <section role="dialog" id="gateway-content">
    <h2>Choose a plan</h2><p>A subscription lets you continue reading this article.</p>
    <label><input type="radio" name="plan" checked>Monthly, $4 per month</label>
    <label><input type="radio" name="plan">Annual, $40 per year</label>
    <button>Choose plan</button>
    <p>See <a href="/terms">billing terms</a> and <a href="/settings">preferences</a>.</p>
    </section>`);
}, 800));
</script>"""
            mime = "text/html"
        elif self.path.split("?")[0] == "/watch":
            payload, mime = PLAYER, "text/html"
        elif self.path == "/stream":
            payload = f"""<!doctype html><script>
const observed = document.documentElement.dataset;
window.hasAdBlocker = true;
observed.flag = String(window.hasAdBlocker);
window.hasAdBlocker = 'player state';
observed.nonBoolean = window.hasAdBlocker;
function probe(path, field) {{
  fetch('http://pubads.g.doubleclick.test:' + location.port + path)
    .then(r => r.text()).then(value => observed[field] = value, () => observed[field] = 'blocked');
}}
probe('{stream_path}', 'stream');
probe('{tracker_path}', 'tracker');
</script>""".encode()
            mime = "text/html"
        elif self.path in (stream_path, tracker_path):
            stream_hits.append(self.path)
            payload, mime = b"received", "text/plain"
        elif self.path in ("/youtubei/v1/player", "/ordinary"):
            payload = json.dumps({"adPlacements":[{}],"adSlots":[{}],"playerAds":[{}],
                                  "videoDetails":{"videoId":"test"},"playabilityStatus":{"status":"OK"}}).encode()
            mime = "application/json"
        elif self.path in ("/normal.js", "/ad.js", "/partner.js", "/new.js"):
            hits.append(self.path)
            payload, mime = b"void 0", "text/javascript"
        else:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", mime)
        if self.path in (stream_path, tracker_path):
            self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


def check_player(command, url, active):
    def run(script):
        return command("WebDriver:ExecuteScript", script=script, args=[], newSandbox=True)["value"]

    def wait_for(script, expected):
        for _ in range(60):
            actual = run(script)
            if actual == expected:
                return
            time.sleep(0.05)
        raise AssertionError((url, expected, actual))

    command("WebDriver:Navigate", url=url)
    raw = "test/OK/true/true/true"
    expected = "test/OK/false/false/false" if active else raw
    wait_for("""const d = document.documentElement.dataset;
                return [d.initial,d.fetch,d.xhr,d.other];""", [expected,expected,expected,raw])
    state = """const video = document.querySelector('video');
               return [video.muted, getComputedStyle(video).opacity, video.playbackRate,
                       video.currentTime, document.documentElement.dataset.clicks];"""
    normal = [False, "0.8", 1.25, 0, "0"]
    assert run(state) == normal
    run("""document.querySelector('button').disabled = true;
           document.getElementById('movie_player').classList.add('ad-showing');""")
    wait_for(state, [True, "0", 1.25, 0, "0"] if active else normal)
    run("document.querySelector('button').disabled = false;")
    if active:
        wait_for(state, [False, "0.8", 1.25, 0, "1"])
        run("""document.addEventListener('zap-chapter-list', e=>{
                   const list=JSON.parse(e.detail);
                   if(list.id==='zap-test-00')document.documentElement.dataset.marker=list.chapters[1].join('/');
               },{once:true});
               document.dispatchEvent(new CustomEvent('zap-read-chapters',{detail:'zap-test-00'}));""")
        wait_for("return document.documentElement.dataset.marker;", "4/Sponsor")
    else:
        time.sleep(0.3)
        assert run(state) == normal


def check_article(command, url, installed):
    command("WebDriver:Navigate", url=url)
    if installed:
        dismiss_auto_reader(command, url, 20)
    expected = [installed, installed, 20, True]
    for _ in range(60):
        state = command("WebDriver:ExecuteScript", script="""
            return [!!document.elementFromPoint(innerWidth/2, innerHeight/2)?.closest('article'),
                    [document.documentElement,document.body].every(el =>
                        !['hidden','clip'].includes(getComputedStyle(el).overflowY)),
                    document.querySelectorAll('article p').length,
                    !!document.getElementById('inline')?.getClientRects().length];
        """, args=[], newSandbox=True)["value"]
        if state == expected:
            return
        time.sleep(0.05)
    raise AssertionError((url, state, expected))


def wheel(command):
    x, y = command("WebDriver:ExecuteScript", args=[], newSandbox=True,
                   script="return [Math.floor(innerWidth/2),Math.floor(innerHeight/2)];")["value"]
    command("WebDriver:PerformActions", actions=[{"type":"wheel", "id":"reader", "actions":[
        {"type":"scroll", "x":x, "y":y, "deltaX":0, "deltaY":500, "duration":100, "origin":"viewport"}
    ]}])


def check_late_article(command, url, installed):
    def run(script):
        return command("WebDriver:ExecuteScript", script=script, args=[], newSandbox=True)["value"]

    command("WebDriver:Navigate", url=url)
    if installed:
        dismiss_auto_reader(command, url, 32)
    expected = [32, installed, installed, installed, not installed]
    for _ in range(60):
        state = run("""
            if (performance.now() < 900) return null;
            const hidden = sel => !document.querySelector(sel)?.getClientRects().length;
            const drawer = document.getElementById('gateway-content');
            return [document.querySelectorAll('article p').length,
                    hidden('#gateway-content'), hidden('.modal-backdrop'),
                    !!document.elementFromPoint(innerWidth/2,innerHeight/2)?.closest('article'),
                    !!drawer && drawer.getBoundingClientRect().height === 300 &&
                       drawer.getBoundingClientRect().top < innerHeight && getComputedStyle(drawer).opacity === '1'];
        """)
        if state == expected:
            break
        time.sleep(0.05)
    assert state == expected, (url, state, expected)

    # A scripted scrollTop assignment succeeds even on overflow:hidden. Exercise
    # the browser's actual wheel handling and measure movement of the article.
    top = "return document.querySelector('article').getBoundingClientRect().top;"
    before = run(top)
    wheel(command)
    for _ in range(40 if installed else 6):
        time.sleep(0.05)
        moved = before - run(top)
        if moved > 100:
            break
    assert moved > 100 if installed else moved == 0, (url, installed, moved)


def reader_element(command, selector):
    host = command("WebDriver:FindElement", using="css selector", value="dialog[open][data-zap-reader] > div")["value"]
    shadow = command("WebDriver:GetShadowRoot", id=next(iter(host.values())))["value"]
    return command("WebDriver:FindElementFromShadowRoot", shadowRoot=next(iter(shadow.values())),
                   using="css selector", value=selector)["value"]


def dismiss_auto_reader(command, url, count):
    # A wall can be present at navigation or before the first paragraphs arrive.
    # Check the top layer first, then exercise the original page after returning.
    def run(script, *args):
        return command("WebDriver:ExecuteScript", script=script, args=list(args), newSandbox=True)["value"]

    for _ in range(100):
        if run("return !!document.querySelector('dialog[data-zap-reader]:modal');"):
            break
        time.sleep(0.05)
    else:
        raise AssertionError((url, "Reader did not open automatically"))
    body = reader_element(command, "article")
    assert run("""const original = document.querySelectorAll('article p');
        const lines = arguments[0].querySelectorAll('p');
        return original.length === arguments[1] && lines.length === original.length &&
            Array.from(lines).every((p,i) => p.innerText === original[i].innerText);""", body, count), url
    run("arguments[0].click();", reader_element(command, "button"))


def check_plain_reader(command, article):
    def run(script, *args):
        return command("WebDriver:ExecuteScript", script=script, args=list(args), newSandbox=True)["value"]

    def wait_for(script):
        for _ in range(100):
            if run(script):
                return
            time.sleep(0.05)
        raise AssertionError((case, script))

    opened = "return !!document.querySelector('dialog[data-zap-reader]:modal');"
    for case in PLAIN_READER_CASES:
        command("WebDriver:Navigate", url=article + "-" + case)
        assert run("""window.originalLines = Array.from(document.querySelectorAll('article p'), p=>p.innerText);
            return window.originalLines.length===18 && !document.querySelector('dialog,[role=dialog]');""")
        if case != "manual":
            # Only /article-manual can receive a toolbar click from READER_TOOLBAR.
            time.sleep(0.55)
            assert not run(opened)
            if case == "paywall":
                run("""document.body.insertAdjacentHTML('beforeend', `
                    <div role="dialog" aria-modal="true" class="paywall-overlay"
                         style="position:fixed;inset:0;background:white">
                      <h2>Subscribe to continue reading</h2><button>Subscribe now</button>
                    </div>`);""")
            elif case in ("trimmed", "restored"):
                run("""const root=document.querySelector('article');
                    const last=root.lastElementChild;
                    last.remove();
                    if (arguments[0]) setTimeout(()=>root.append(last),80);""", case == "restored")
            else:
                run("""const root=document.querySelector('article');
                    const [heading,first,second]=root.children;
                    if(arguments[0]) {
                      heading.textContent='Coastal weather outlook';
                      first.textContent='The weather service expects a moderate breeze tomorrow morning.';
                      second.textContent='Fishermen should prepare for rough seas in the afternoon.';
                    }
                    root.replaceChildren(heading,first,second);""", case == "replaced")
            if case in ("restored", "replaced"):
                time.sleep(1)
                assert not run(opened), case
                assert run("return document.querySelectorAll('article p').length;") == (18 if case == "restored" else 2)
                continue
        wait_for(opened)
        body = reader_element(command, "article")
        assert run("""const lines=Array.from(arguments[0].querySelectorAll('p'), p=>p.innerText);
            return lines.length===18 && lines.every((text,i)=>text===window.originalLines[i]);""", body), case
        command("WebDriver:PerformActions", actions=[{"type":"key", "id":"keyboard", "actions":[
            {"type":"keyDown", "value":"\ue010"}, {"type":"keyUp", "value":"\ue010"}
        ]}])
        wait_for("""const d=document.querySelector('dialog[data-zap-reader]:modal');
            return d && d.scrollTop>100 && d.scrollHeight-d.clientHeight-d.scrollTop<2;""")
        assert run("""const rect=arguments[0].lastElementChild.getBoundingClientRect();
            return rect.top>=0 && rect.bottom<=innerHeight;""", body)
        if case == "manual":
            command("WebDriver:PerformActions", actions=[{"type":"key", "id":"keyboard", "actions":[
                {"type":"keyDown", "value":"\ue00c"}, {"type":"keyUp", "value":"\ue00c"}
            ]}])
        else:
            run("arguments[0].click();", reader_element(command, "button"))
        wait_for("return !document.querySelector('dialog[data-zap-reader]');")
        remaining = {"manual": 18, "paywall": 18, "trimmed": 17, "shortened": 2}
        assert run("return document.querySelectorAll('article p').length;") == remaining[case]


def check_reader(command, url, installed):
    def run(script):
        return command("WebDriver:ExecuteScript", script=script, args=[], newSandbox=True)["value"]

    def wait_for(script, expected=True):
        for _ in range(80):
            state = run(script)
            if state == expected:
                return
            time.sleep(0.05)
        raise AssertionError((url, script, state, expected))

    command("WebDriver:Navigate", url=url)
    reader = "dialog[open][data-zap-reader]"
    state = f"""
        return [document.querySelectorAll('article p').length,
                !!document.querySelector('#gateway-content')?.getClientRects().length,
                !!document.querySelector('{reader}')];
    """
    wait_for(state, [83, False, False])
    if not installed:
        wait_for(state, [10, True, False])
        assert run("return document.querySelector('main').inert;")
        return

    # While reading, leave the original dialog and its layout completely
    # untouched underneath the isolated top layer.
    wait_for(state, [10, True, True])
    assert run(f"""const d=document.querySelector('{reader}');
        return document.querySelector('main').inert && d.matches(':modal') &&
          getComputedStyle(d).backgroundColor==='rgb(11, 11, 12)' &&
          getComputedStyle(d.firstElementChild).backgroundColor==='rgb(11, 11, 12)' &&
          getComputedStyle(d).scrollBehavior==='auto';""")
    # The driver can inspect the isolated reader on this synthetic fixture.
    line = reader_element(command, "article p:last-child")
    assert command("WebDriver:ExecuteScript", args=[line], newSandbox=True, script="""
        const p=arguments[0], css=getComputedStyle(p);
        return p.textContent.startsWith('At stop 83,') && css.color==='rgb(230, 230, 231)' &&
          css.webkitTextFillColor===css.color && getComputedStyle(p.parentElement).backgroundColor==='rgb(11, 11, 12)';
    """)["value"]
    # A script on the underlying page must not consume reader wheel events.
    run("""document.addEventListener('wheel', e=>{
        if(document.querySelector('dialog:modal')) e.preventDefault();
    }, {passive:false});""")
    wheel(command)
    wait_for(f"return document.querySelector('{reader}')?.scrollTop > 100;")
    time.sleep(0.3)
    run(f"""window.originalReader=document.querySelector('{reader}');
        window.initialScroll=window.originalReader.scrollTop;
        window.refreshes=0;
        requestAnimationFrame(function refresh() {{
          const p=document.querySelector('#gateway-content');
          p.replaceWith(p.cloneNode(true));
          if (++window.refreshes<15) requestAnimationFrame(refresh);
        }});
        return true;""")
    wait_for("return window.refreshes===15;")
    assert run(f"""return window.originalReader===document.querySelector('{reader}') &&
        Math.abs(window.originalReader.scrollTop-window.initialScroll)<=2;""")
    command("WebDriver:PerformActions", actions=[{"type":"key", "id":"keyboard", "actions":[
        {"type":"keyDown", "value":" "}, {"type":"keyUp", "value":" "}
    ]}])
    wait_for(f"return document.querySelector('{reader}')?.scrollTop>window.initialScroll+100;")
    command("WebDriver:PerformActions", actions=[{"type":"key", "id":"keyboard", "actions":[
        {"type":"keyDown", "value":"\ue00c"}, {"type":"keyUp", "value":"\ue00c"}
    ]}])
    wait_for(state, [10, False, False])
    wait_for("return !document.querySelector('main').inert;")
    wait_for("return !!document.elementFromPoint(innerWidth/2,innerHeight/2)?.closest('article');")
    top = "document.querySelector('article').getBoundingClientRect().top"
    before = run(f"return {top};")
    wheel(command)
    wait_for(f"return {before} - {top} > 100;")
    assert run(state) == [10, False, False]


def check_stream(command, url, installed, supported=True):
    stream_hits.clear()
    command("WebDriver:Navigate", url=url)
    for _ in range(60):
        state = command("WebDriver:ExecuteScript", script="""
            const d = document.documentElement.dataset;
            return [d.flag,d.nonBoolean,d.stream,d.tracker];
        """, args=[], newSandbox=True)["value"]
        if all(state):
            break
        time.sleep(0.05)
    active = installed and supported
    expected = ["false" if active else "true", "player state",
                "received" if active or not installed else "blocked",
                "blocked" if installed else "received"]
    assert state == expected, (url, state, expected)
    expected_hits = [stream_path, tracker_path] if not installed else ([stream_path] if active else [])
    assert sorted(stream_hits) == sorted(expected_hits), (url, stream_hits)


def test(work, server, cleanup):
    host_name='com.zap.fixture' + uuid.uuid4().hex
    with socket.socket() as portfinder:
        portfinder.bind(("127.0.0.1", 0))
        port = portfinder.getsockname()[1]
    # A second native host name prevents a test from touching a real install.
    if os.environ.get("ZAP_FIXTURE_BRIDGE"):
        # macOS Finder's native host location is account-relative even when
        # HOME is overridden. Use a unique test host and remove only our file.
        registry = Path.home() / "Library/Application Support/Mozilla/NativeMessagingHosts"
        registry.mkdir(parents=True,exist_ok=True)
        launcher=work / "fixture"
        worker=ROOT.parent / ".build/combined/Zap.app/Contents/MacOS/ZapDNS"
        assert worker.is_file()
        import shlex
        launcher.write_text("#!/bin/sh\nexport HOME="+shlex.quote(str(work))+"\nexec "+
          shlex.quote(str(worker))+' com.zap.desktop.json "$2"\n')
        launcher.chmod(0o700)
        manifest=registry/(host_name+".json")
        with manifest.open("x") as f:
            cleanup.callback(manifest.unlink,missing_ok=True)
            json.dump({"type":"stdio","name":host_name,
                "path":str(launcher),"description":"Disposable Zap test","allowed_extensions":["companion@zap.desktop"]},f)
    profile = work / "profile"
    profile.mkdir()
    prefs = {
        "marionette.port": port, "browser.startup.page": 0, "browser.shell.checkDefaultBrowser": False,
        "browser.startup.homepage": "about:blank", "datareporting.policy.dataSubmissionEnabled": False,
        "browser.newtabpage.enabled": False, "browser.newtabpage.activity-stream.feeds.telemetry": False,
        "app.update.auto": False, "extensions.update.enabled": False, "network.trr.mode": 5,
        "network.proxy.type": 1, "network.proxy.http":"127.0.0.1", "network.proxy.http_port":1,
        "network.proxy.ssl":"127.0.0.1", "network.proxy.ssl_port":1,
        "network.proxy.no_proxies_on":"localhost,127.0.0.1,.test", "network.dns.disablePrefetch": True,
        "network.dns.localDomains":"ads.learn.test,publisher.test,unrelated.test,www.youtube.test,"
                                   "www.paramountplus.test,pubads.g.doubleclick.test",
        "network.captive-portal-service.enabled": False, "network.connectivity-service.enabled":False,
    }
    (profile / "user.js").write_text("".join(
        'user_pref(' + json.dumps(k) + ', ' + json.dumps(v) + ');\n' for k,v in prefs.items()))
    # All synthetic network targets resolve to loopback only.
    addon = work / "test.xpi"
    with zipfile.ZipFile(ROOT / "dist/Zap-firefox.zip") as src, zipfile.ZipFile(addon, "w") as out:
        for f in src.namelist():
            data = src.read(f)
            if f == "background.js":
                data += READER_TOOLBAR
            # Remap only the packaged scripts' origin checks and matches in
            # this disposable XPI. Exercise the real registration code.
            if f in ("youtube-registration.js", "youtube-response.js", "youtube-player.js"):
                for host in (b"youtube", b"youtube-nocookie", b"youtubei.googleapis", b"paramountplus", b"cbs"):
                    for dot in (b".", rb"\."):
                        data = data.replace(host + dot + b"com", host + dot + b"test")
                data = data.replace(b"https:", b"http:")
            if f == "playback.js":
                data = data.replace(b"https:", b"http:").replace(
                    rb"\.com$", rb"\.test:" + str(server.server_port).encode() + b"$")
            # Isolate the test from any installed Zap native host.
            if f in ("sharing.js", "sponsor-background.js", "playback-background.js"):
                data=data.replace(b"com.zap.desktop", host_name.encode())
            if f == "playback.json":
                # Preserve the packaged resource types, paths, priorities, actions
                # and initiator scoping. Only change the network origin to loopback.
                rules = json.loads(data)
                for rule in rules:
                    cond = rule["condition"]
                    cond["initiatorDomains"] = [s.replace("paramountplus.com", "paramountplus.test")
                                                 for s in cond["initiatorDomains"]]
                    cond["regexFilter"] = cond["regexFilter"].replace(
                        r"^https://pubads\.g\.doubleclick\.net/",
                        r"^http://pubads\.g\.doubleclick\.test:" + str(server.server_port) + "/")
                data = json.dumps(rules).encode()
            if f == "delivery.json":
                rules = json.loads(data)
                for cond in ({"urlFilter":"|http://127.0.0.1:" + str(server.server_port) + "/ad.js^"},
                             {"requestDomains":["pubads.g.doubleclick.test"]},
                             {"requestDomains":["localhost"],"domainType":"thirdParty"}):
                    cond["excludedResourceTypes"] = ["main_frame"]
                    rules.append({"id":len(rules)+1,"priority":1,"action":{"type":"block"},"condition":cond})
                data = json.dumps(rules).encode()
            out.writestr(f, data)
    process = subprocess.Popen([BROWSER,"--headless","--no-remote","--profile",str(profile),
                                "--marionette","about:blank"], env={**os.environ,"MOZ_NO_REMOTE":"1","HOME":str(work)},
                               stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    try:
        for _ in range(120):
            if process.poll() is not None:
                raise RuntimeError("Headless Firefox exited")
            try:
                sock = socket.create_connection(("127.0.0.1",port),timeout=0.3)
                break
            except OSError:
                time.sleep(0.1)
        else:
            raise RuntimeError("No connection to temporary profile")
        with sock, sock.makefile("rb") as stream:
            sock.settimeout(14)
            def recv():
                digits = b""
                while True:
                    c = stream.read(1)
                    if c == b":":
                        return json.loads(stream.read(int(digits)))
                    if not c.isdigit():
                        raise ValueError("Malformed response")
                    digits += c
            assert recv()["marionetteProtocol"] == 3
            index = 0
            def command(name,**params):
                nonlocal index
                index += 1
                payload = json.dumps([0,index,name,params]).encode()
                sock.sendall(str(len(payload)).encode()+b":"+payload)
                reply = recv()
                assert reply[0:2] == [1,index] and not reply[2], str(reply[2])[:500]
                return reply[3]
            session = command("WebDriver:NewSession", capabilities={"alwaysMatch":{}})
            assert Path(session["capabilities"]["moz:profile"]).resolve() == profile.resolve()
            print("Firefox", session["capabilities"]["browserVersion"], flush=True)
            origin = "http://127.0.0.1:" + str(server.server_port) + "/"
            watch = origin.replace("127.0.0.1", "www.youtube.test") + "watch?v=zap-test-00"
            article = origin.replace("127.0.0.1", "publisher.test") + "article"
            playback = origin.replace("127.0.0.1", "www.paramountplus.test") + "stream"
            def check(url=origin):
                command("WebDriver:Navigate", url=url)
                time.sleep(0.8)
                outcome = command("WebDriver:ExecuteScript",script=
                    'return ["slot","normal"].map(id=>getComputedStyle(document.getElementById(id)).display)',
                    args=[],newSandbox=True)
                return outcome["value"]
            assert check() == ["block","block"] and sorted(hits) == ["/ad.js","/normal.js","/partner.js"], hits
            hits.clear()
            check_player(command, watch, False)
            check_stream(command, playback, False)
            check_article(command, article, False)
            check_late_article(command, article + "-late", False)
            check_reader(command, article + "-reader", False)
            answer = command("Addon:Install",path=str(addon),temporary=True)
            time.sleep(2)
            check_player(command, watch, True)
            check_player(command, watch.replace("www.youtube.test", "unrelated.test"), False)
            print("PASS Firefox dynamic MAIN bootstrap, fetch/XHR, isolated ad mute, skip and restore, scope", flush=True)
            check_stream(command, playback, True)
            check_stream(command, playback.replace("www.paramountplus.test", "unrelated.test"), True, False)
            print("PASS Firefox playback bootstrap, manifest load, tracker block and unrelated site", flush=True)
            check_article(command, article, True)
            check_late_article(command, article + "-late", True)
            print("PASS Firefox automatic reader at load and late hydration, gateway backdrop and wheel scrolling", flush=True)
            print("PASS Firefox article dialog removal, scrolling and inline subscription preservation", flush=True)
            check_reader(command, article + "-reader", True)
            print("PASS Firefox rendered article reader, wheel scrolling, Escape and original page scrolling", flush=True)
            check_plain_reader(command, article)
            print("PASS Firefox toolbar, automatic reader over intact story and silent cuts, reflow and navigation", flush=True)
            after = check()
            print("Firefox fixture:",after,hits,flush=True)
            assert after == ["none","block"] and hits == ["/normal.js"]
            publisher = origin.replace("127.0.0.1", "publisher.test") + "learn"
            hits.clear()
            assert check(publisher) == ["none","block"] and sorted(hits) == ["/new.js","/normal.js"], hits
            hits.clear()
            assert check(publisher) == ["none","block"] and hits == ["/normal.js"], hits
            hits.clear()
            assert check(publisher.replace("publisher.test", "unrelated.test")) == ["none","block"] \
                and sorted(hits) == ["/new.js","/normal.js"], hits
            print("PASS Firefox learned new ad source after first detection, blocked next attempt, isolated unrelated site")
            if os.environ.get("ZAP_FIXTURE_BRIDGE"):
                saved=work / "Library/Application Support/Zap/browser-rules.json"
                assert saved.exists() and any("ads.learn.test" in row for row in json.loads(saved.read_text())), "No bridge fixture"
                print("PASS Firefox native messaging fixture")
            command("Addon:Uninstall",id=answer["value"])
            check_player(command, watch, False)
            check_stream(command, playback, False)
            hits.clear()
            assert check() == ["block","block"] and len(hits)==3
            print("PASS Firefox MV3 load, exact and third-party network prevention, cosmetic rule, removal")
            command("Marionette:Quit",flags=["eForceQuit"])
    finally:
        try:
            process.wait(timeout=3)
        except subprocess.TimeoutExpired:
            process.terminate()
            process.wait(timeout=6)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="zap-firefox-test-") as directory, \
            http.server.ThreadingHTTPServer(("127.0.0.1",0), Handler) as local:
        threading.Thread(target=local.serve_forever,daemon=True).start()
        try:
            with contextlib.ExitStack() as cleanup:
                test(Path(directory),local,cleanup)
        finally:
            local.shutdown()
