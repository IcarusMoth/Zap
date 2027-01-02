"""Produce iPhone/iPad Safari resources directly from Zap's shared browser code."""
from pathlib import Path
import json
import re
import sys

ROOT = Path(__file__).resolve().parents[2]
BROWSER = "browser/src/"
MOBILE = "mobile/safari-ios/Web/"
PIN = "dns/release_keys.go"
ICONS = {str(n): f"icons/{n}.png" for n in (16, 32, 128)}
SHARED = ["policy.js", "web-protection.js", "preferences.js"]
SOURCE = {
    **{k: BROWSER + k for k in [*SHARED, *ICONS.values(), "settings.js", "popup.css",
        "articles.js", "media-player.js", "protection-content.js", "sponsor-background.js",
        "sponsor-player.js", "youtube-response.js", "youtube-player.js", "playback.js"]},
    **{k: "safari/" + k for k in ["web-safari.js", "privacy-safari.js", "status-safari.js",
                                 "articles-safari.js", "articles-toggle.js"]},
    **{k: MOBILE + k for k in ["sponsor.html", "mobile.css", "mobile.js", "touch.js"]},
}
INPUTS = [*SOURCE.values(), PIN, "browser/streaming.py"]
OUTPUTS = [*SOURCE, "manifest.json", "web-filter.pub"]


def manifest(version):
    sys.path.insert(0, str(ROOT / "browser"))
    from streaming import SITES
    sites = ["http://*/*", "https://*/*"]
    videos = ["https://" + host + "/*" for host in ("youtube.com", "www.youtube.com",
              "m.youtube.com", "music.youtube.com", "youtube-nocookie.com", "www.youtube-nocookie.com")]
    streams = ["https://" + prefix + host + "/*" for host in SITES for prefix in ("", "www.")]
    optional = ["https://sponsor.ajay.app/*"]

    def content(matches, scripts, world="ISOLATED", frames=False):
        return dict(matches=matches, js=scripts, world=world, all_frames=frames, run_at="document_start",
                    **({"exclude_matches": optional} if matches == sites else {}))

    return dict(
        manifest_version=3, name="Zap Web", version=version,
        description="Clean up web pages, read articles, choose what to hide and manage video skips.",
        permissions=["storage", "nativeMessaging", "alarms", "declarativeNetRequest"],
        host_permissions=videos + streams + sites, optional_host_permissions=optional, icons=ICONS,
        action=dict(default_popup="sponsor.html", default_title="Zap Web", default_icon=ICONS),
        background=dict(scripts=[*SHARED, "web-safari.js", "sponsor-background.js"], persistent=False),
        content_scripts=[
            content(videos, ["youtube-response.js"], "MAIN", True),
            content(videos, ["media-player.js", "youtube-player.js", "sponsor-player.js"], frames=True),
            content(streams, ["playback.js"], "MAIN"),
            content(sites, ["privacy-safari.js"], "MAIN"),
            content(sites, [*SHARED, "media-player.js", "touch.js", "protection-content.js",
                            "articles.js", "articles-safari.js"]),
        ])


def adapt(name, data):
    # Keep edits confined to desktop integration points. Fail on upstream drift.
    if name not in {"settings.js", "protection-content.js", "sponsor-background.js", "web-safari.js"}:
        return data
    text = data.decode()

    def replace(old, new):
        nonlocal text
        if text.count(old) != 1:
            raise ValueError("Review mobile adapter for " + name + " at " + old[:50])
        text = text.replace(old, new)

    if name == "settings.js":
        # Mobile uses local storage even when the browser normalizes the popup URL.
        replace("manifest.action.default_popup==='sponsor.html'", "true")
        replace("Click the item within 15 seconds. Escape cancels.", "Tap an item within 15 seconds, or tap Cancel.")
    elif name == "protection-content.js":
        replace("api.runtime.getManifest().action?.default_popup==='sponsor.html'", "true")
        replace("const pick=e=>{", "const dismiss=ZapTouchArm(()=>stop());\n    const pick=e=>{")
        replace("clearTimeout(timer);style.remove();", "clearTimeout(timer);dismiss();style.remove();")
    elif name == "sponsor-background.js":
        start = text.index("  // The desktop is")
        end = text.index("    if (mode !== effective)", start)
        replace(text[start:end], """  // Use the desktop player's existing status fields for chapter selection
  // (desktop) and separately authorized community requests (mode).
  async function update() {
    const prefs=(await api.storage.local.get('mobileSkips')).mobileSkips || {};
    const desktop=prefs.paid===true ? (prefs.creator===true?'both':'on') :
      prefs.creator===true?'selfpromo':'off';
    let mode='off',permission='';
    if (prefs.community===true && categories.has(desktop)) {
      if (await api.permissions.contains({origins:[origin]})) mode=desktop;
      else permission='host';
    }
""")
        start = text.index("  if (safari && api.alarms)")
        end = text.index("  // Size limit", start)
        replace(text[start:end], """  api.storage.onChanged.addListener((changes,area)=>{
    if (area==='local' && changes.mobileSkips) changed();
  });

""")
    elif name == "web-safari.js":
        # Safari can suspend background pages. Check again after a wake, but
        # cap requests on all paths, including repeated failed downloads.
        replace("'com.zap.desktop'", "'zap.web'")
        replace("const state=await store.get(['zapOptions','webFeed','networkState']);", """if (refresh) {
      const now=Date.now(), last=(await store.get('mobileFeedCheck')).mobileFeedCheck || 0;
      if (now>=last && now-last<12*3600000) return {ok:true};
      await store.set({mobileFeedCheck:now});
    }
    const state=await store.get(['zapOptions','webFeed','networkState']);""")
        replace("if (result?.ok) web=result.web;",
                "if (result?.ok && (!web || Number(result.web?.version)>Number(web.version))) web=result.web;")
        replace("periodInMinutes:60", "periodInMinutes:720")
        replace("      check();\n    }", "    }\n    check();")
    return text.encode()


def build(dest, version):
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        raise ValueError("Invalid Safari version")
    dest.mkdir(exist_ok=True, parents=True)
    for name, source in SOURCE.items():
        out = dest / name
        out.parent.mkdir(exist_ok=True, parents=True)
        out.write_bytes(adapt(name, (ROOT / source).read_bytes()))
    pin = re.search(r'const filtersPublicKey = "([a-f0-9]{64})"', (ROOT / PIN).read_text())
    if not pin:
        raise ValueError("Missing filter verification key")
    (dest / "web-filter.pub").write_bytes(bytes.fromhex(pin[1]))
    (dest / "manifest.json").write_text(json.dumps(manifest(version), indent=2) + "\n")


if __name__ == "__main__":
    build(Path(sys.argv[1]), sys.argv[2])
