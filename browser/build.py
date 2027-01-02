#!/usr/bin/env python3
"""Offline build. Read the project's pinned feed and write two local MV3 variants."""
import gzip
import hashlib
import json
from pathlib import Path
import re
import zipfile
import streaming

HERE = Path(__file__).resolve().parent
SHARED = HERE.parent / "shared"
MATCHES = ["http://*/*", "https://*/*"]
# Omit generic service providers and common application roots from the extended
# third-party pack. Dedicated entries in expanded.txt are still exact.
PROTECTED = set("""
apple.com icloud.com microsoft.com windows.com github.com githubusercontent.com
google.com googleapis.com youtube.com googleusercontent.com gstatic.com
curseforge.com curseforge.net forgecdn.net overwolf.com overwolf.net
amazonaws.com cloudflare.com cloudfront.net akamai.net akamaized.net
azure.com azureedge.net github.io vercel.app fastly.net edgekey.net
akamaiedge.net akadns.net cloudflare.net fastly.com twitter.com x.com
pinterest.com linkedin.com facebook.com snapchat.com yahoo.com bing.com
amazon.com reddit.com mozilla.org jsdelivr.net unpkg.com stripe.com paypal.com
""".split())
DNS = re.compile(r"(?:[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?\.)+[a-z]{2,63}")
SIMPLE = re.compile(r"\|\|([a-z0-9.-]+)\^(?:\$third-party)?")
SIMPLE_PATH = re.compile(r"(\|\|([a-z0-9.-]+)/[-_./a-zA-Z0-9]{2,96}\^?)(?:\$third-party)?")
# Ad infrastructure already identified by the desktop filter. Apply these
# suffixes to embedded third-party resources only. The desktop exact rules
# and direct navigation exceptions stay independent.
EMBED_NETWORKS = frozenset("""
doubleclick.net googlesyndication.com googleadservices.com unityads.unity3d.com
adsjumbo.com adviverse.com adtilt.com mopub.com vungle.com applovin.com
applvn.com inmobi.com criteo.net
""".split())
PATHS = (
    "||content.overwolf.com/libs/ads/",
    "||www.google.com/pagead/ads^",
    "||www.google.com/adsense/search/ads.js^",
    "||youtube.com/api/stats/ads^",
    "||youtube.com/pagead/",
    "||youtube.com/youtubei/v1/player/ad_break^",
    "||youtube.com/get_midroll_info^",
    "||youtube.com/get_video_info?*adformat=",
    "||youtube-nocookie.com/youtubei/v1/player/ad_break^",
    "||youtube-nocookie.com/pagead/",
    "||youtube-nocookie.com/get_midroll_info^",
    "||google.com/afs/ads?",
    "||cse.google.com/cse_v2/ads^",
)


def checked(name, lock_name, compressed=True):
    source = ((gzip.decompress((SHARED / (name + ".gz")).read_bytes())) if compressed
              else (SHARED / name).read_bytes())
    lock = (SHARED / lock_name).read_text("ascii").splitlines()
    if hashlib.sha256(source).hexdigest() + "  " + name not in lock:
        raise ValueError(f"{name} does not match the pinned file")
    return source.decode("utf-8").splitlines()


def read_pack(split=False):
    hosts = (SHARED / "expanded.txt").read_text("ascii").splitlines()
    maximum = set(checked("maximum.txt", "maximum.sha256", False))
    suffixes = set(checked("suffixes.txt", "maximum.sha256", False))
    if (not hosts or any(not DNS.fullmatch(h) or len(h) > 253 for h in hosts)
            or len(set(hosts)) != len(hosts) or len(hosts) > 14_000
            or maximum != set(hosts) | suffixes):
        raise ValueError("Invalid or oversized expanded.txt")
    source = checked("easylist.txt", "sources.sha256") + checked("thirdparty.txt", "expanded.sha256")
    broad = set(EMBED_NETWORKS)
    independent = set(EMBED_NETWORKS)
    paths = {"||flocdn.com/*/ads-coordinator/", "||sdk.apester.com/*.adsbygoogle.min.js"}
    for line in source:
        path = SIMPLE_PATH.fullmatch(line)
        if path and DNS.fullmatch(path[2]) and len(path[2]) <= 253:
            paths.add(path[1])
            continue
        m = SIMPLE.fullmatch(line)
        if not m:
            continue
        host = m[1]
        if len(host) > 253 or not DNS.fullmatch(host):
            continue
        labels = host.split(".")
        if any(".".join(labels[i:]) in PROTECTED for i in range(len(labels))):
            continue
        if set(labels[:-1]).intersection({"auth", "login", "payment", "accounts", "support", "updates", "download"}):
            continue
        broad.add(host)
        if line.endswith("$third-party"):
            independent.add(host)
    if split:
        # Retain explicit children when removing a parent. Browser-only
        # entries and reviewed networks must survive desktop list changes.
        mutable = (broad & suffixes) - independent
        return sorted(hosts), sorted(mutable), sorted(paths), sorted(broad - mutable)
    # requestDomains also includes children. Eliminate redundant suffix entries.
    return sorted(hosts), sorted(h for h in broad if not any(
        ".".join(h.split(".")[i:]) in broad for i in range(1, h.count(".")))), sorted(paths)


def compile_rules(hosts, domains, paths, fixed=()):
    rules = []
    def block(**condition):
        # Explicitly exclude top-level navigation, even if a browser's defaults change.
        condition["excludedResourceTypes"] = ["main_frame"]
        rules.append({"id": len(rules)+1, "priority": 1, "action": {"type": "block"},
                      "condition": condition})
    for host in hosts:
        for scheme in ("http", "https"):
            block(urlFilter="|" + scheme + "://" + host + "^")
    block(urlFilter="||blocked.zap.invalid^")
    for path in PATHS:
        block(urlFilter=path)
    for path in paths:
        block(urlFilter=path, domainType="thirdParty")
    for offset in range(0, len(fixed), 1024):
        block(requestDomains=fixed[offset:offset+1024], domainType="thirdParty")
    # Limit the number of siblings to copy if a single root is removed.
    for offset in range(0, len(domains), 128):
        block(requestDomains=domains[offset:offset+128], domainType="thirdParty")
    if len(rules) > 30000:
        raise ValueError("Static rules exceed guaranteed browser capacity")
    return rules


def manifest(firefox):
    icons = {str(n): "icons/" + str(n) + ".png" for n in (16, 32, 128)}
    out = {
        "manifest_version": 3, "version": "0.8.3", "name": "Zap",
        "description": "Block ad requests, hide ad slots and learn site-specific filters. Right-click an item to Zap it.",
        "icons": icons, "incognito": "not_allowed",
        "permissions": ["declarativeNetRequest", "storage", "scripting", "contextMenus", "activeTab", "nativeMessaging", "alarms"],
        "host_permissions": MATCHES,
        "declarative_net_request": {"rule_resources": [
            {"id": "delivery", "enabled": True, "path": "delivery.json"},
            {"id": "playback", "enabled": True, "path": "playback.json"}]},
        "web_accessible_resources": [{
            "resources": ["quiet.js", "quiet.png"],
            "matches": ["https://*." + site + "/*" for site in streaming.SITES]}],
        "action": {"default_title": "Zap", "default_popup": "popup.html", "default_icon": icons},
        "content_scripts": [{"matches": MATCHES, "js": ["policy.js","web-protection.js","preferences.js","media-player.js","protection-content.js","articles.js", "content.js"],
                             "run_at": "document_start", "all_frames": False},
                            {"matches": ["https://" + prefix + site + "/*" for site in streaming.SITES
                                         for prefix in ("", "www.")], "js": ["playback-session.js"],
                             "run_at": "document_start", "all_frames": False}],
    }
    if firefox:
        out["background"] = {"scripts": ["policy.js","web-protection.js","preferences.js","network.js", "youtube-registration.js", "sponsor-background.js", "playback-background.js", "sharing.js", "background.js"]}
        out["browser_specific_settings"] = {"gecko": {
            "id": "companion@zap.desktop", "strict_min_version": "144.0",
            "data_collection_permissions": {"required": ["none"], "optional": ["browsingActivity"]}}}
    else:
        out["key"] = (HERE / "chromium-public.key").read_text("ascii").strip()
        out["minimum_chrome_version"] = "123"
        out["background"] = {"service_worker": "background.js"}
    return out


def build():
    hosts, domains, paths, fixed = read_pack(split=True)
    rules = compile_rules(hosts, domains, paths, fixed)
    playback = streaming.rules()
    if len(rules) + len(playback) > 30000:
        raise ValueError("Combined rules exceed guaranteed browser capacity")
    mutable = set(domains)
    groups = [[r["id"], r["condition"]["requestDomains"]] for r in rules
              if r["condition"].get("requestDomains", [None])[0] in mutable]
    data = json.dumps(rules, separators=(",", ":")).encode("utf-8")
    notice = (SHARED / "NOTICE.txt").read_text("utf-8") + """
The browser adaptation in delivery.json is also CC BY-SA 3.0. It adds
third-party subresource filters for simple EasyList domains and paths, including
subdomains. It omits shared service roots and unsupported syntax, groups domains
for updates, and adds ad-specific paths and the expanded host pack.
Optional YouTube sponsor timestamps use SponsorBlock data (https://sponsor.ajay.app/)
licensed under CC BY-NC-SA 4.0 (https://creativecommons.org/licenses/by-nc-sa/4.0/).
"""
    for target in ("chromium", "firefox"):
        dest = HERE / "dist" / target
        dest.mkdir(parents=True, exist_ok=True)
        files = {f.relative_to(HERE / "src").as_posix(): f.read_bytes()
                 for f in (HERE / "src").rglob("*") if f.suffix in {".js", ".html", ".css", ".png"}}
        files.update({"manifest.json": json.dumps(manifest(target == "firefox"), indent=2).encode(),
                      "delivery.json": data, "NOTICE.txt": notice.encode(),
                      "playback.json": json.dumps(playback, separators=(",", ":")).encode(),
                      "filter-map.json": json.dumps(groups, separators=(",", ":")).encode("ascii"),
                      "known.txt": ("\n".join(hosts) + "\n").encode("ascii")})
        archive = dest.parent / ("Zap-" + target + ".zip")
        with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as package:
            for name, blob in sorted(files.items()):
                path = dest / name
                path.parent.mkdir(exist_ok=True, parents=True)
                path.write_bytes(blob)
                info = zipfile.ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
                info.external_attr = 0o100644 << 16
                package.writestr(info, blob, compress_type=zipfile.ZIP_DEFLATED)
        print(archive)
    print(len(hosts), "exact hosts,", len(domains)+len(fixed), "third-party domains,",
          len(PATHS) + len(paths), "path filters,", len(rules), "browser rules")


if __name__ == "__main__":
    build()
