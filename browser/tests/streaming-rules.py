"""Offline scope checks for playback rules in both browser engines."""
from pathlib import Path
import re
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import streaming

dnr = streaming.rules()
safari = streaming.safari_rules()
assert set(streaming.SITES) == {"paramountplus.com", "cbs.com"}
for i, rule in enumerate(dnr, 1):
    assert rule["id"] == i and 4 <= rule["priority"] <= 10
    assert rule["condition"]["isUrlFilterCaseSensitive"]
    assert rule["action"]["type"] in ("allow", "redirect")
for rule in safari:
    assert rule["action"] == {"type": "ignore-previous-rules"}
    assert rule["trigger"]["url-filter-is-case-sensitive"]


def check(url, kind, expected=None, site="www.paramountplus.com"):
    matches = []
    for rule in dnr:
        condition = rule["condition"]
        if (kind in condition["resourceTypes"]
                and any(site == s or site.endswith("." + s) for s in condition["initiatorDomains"])
                and re.search(condition["regexFilter"], url)):
            action = rule["action"]
            matches.append(action["redirect"]["extensionPath"] if action["type"] == "redirect" else "allow")
    assert matches == ([expected] if expected else []), (site, url, kind, matches)

    # WebKit's content blocker cannot serve local stand-ins. Never replace
    # a redirect with an allowance that would load the original tag or pixel.
    for resource in (["raw", "fetch"] if kind == "xmlhttprequest" else [kind]):
        count = sum(1 for r in safari for t in [r["trigger"]]
                    if resource in t["resource-type"]
                    and any(re.search(p, "https://" + site + "/watch/") for p in t["if-top-url"])
                    and re.search(t["url-filter"], url))
        assert count == int(expected == "allow"), (site, url, resource, count)


pubads = "https://pubads.g.doubleclick.net/"
vod = pubads + "ondemand/dash/content/2559737/vid/tos-dash/"
live = pubads + "linear/hls/pa/event/sample-01/"
fixtures = [
    ("https://imasdk.googleapis.com/js/sdkloader/ima3_dai.js", "script", "allow"),
    ("https://s0.2mdn.net/instream/html5/ima3.js?v=1", "script", "allow"),
    (vod + "streams", "xmlhttprequest", "allow"),
    (pubads + "ondemand/v1/dash/content/42/vid/clip/stream", "xmlhttprequest", "allow"),
    (pubads + "ondemand/hls/content/42/streams", "xmlhttprequest", "allow"),
    (pubads + "linear/v1/dash/event/test_1/stream", "xmlhttprequest", "allow"),
    (pubads + "ondemand/hls/content/42/vid/test/master.m3u8", "media", "allow"),
    (vod + "streams/test-1/manifest.mpd", "xmlhttprequest", "allow"),
    (vod + "ATL/streams/test-1/manifest.mpd?key=1", "media", "allow"),
    (live + "stream/uuid:DLS/master.m3u8?sig=test", "xmlhttprequest", "allow"),
    ("https://ad.doubleclick.net/ddm/activity/test", "image", "/quiet.png"),
    ("https://securepubads.g.doubleclick.net/tag/js/gpt.js", "script", "/quiet.js"),
    ("https://www.googletagservices.com/tag/js/gpt.js", "script", "/quiet.js"),
    ("https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=test", "script", "/quiet.js"),
]
for url, kind, action in fixtures:
    for site in ("paramountplus.com", "www.paramountplus.com", "cbs.com", "video.cbs.com"):
        check(url, kind, action, site)
    for site in ("publisher.test", "notparamountplus.com", "cbs.com.test", "notcbs.com"):
        check(url, kind, None, site)
    check(url, "main_frame")
    check(url.replace("https://", "http://"), kind)
    check(url.replace("https://", "https://sub."), kind)
    check(url.replace(".net/", ".net.invalid/").replace(".com/", ".com.invalid/"), kind)
    check("https://example.org/?next=" + url, kind)

for invalid in ("gampad/ads?url=/streams", "ondemand/hls/ads/master.m3u8",
                "ondemand/tracking/content/42/streams", "linear/hls/event/test/ads/index.m3u8"):
    check(pubads + invalid, "xmlhttprequest")
for suffix in ("streams/123/tracking", "streams/123/metadata", "streams/123/view",
               "streams/123/ads/manifest.mpd", "streams/123/creative.mp4", "streams/123/ad.mpd",
               "streams/123/manifest.mpd.js", "streams/123/manifest.mpd/tracking", "streams.js"):
    for resource in ("xmlhttprequest", "media"):
        check(vod + suffix, resource)
check(vod + "streams", "media")
check(vod + "streams/123/manifest.mpd", "script")
check("https://imasdk.googleapis.com/js/sdkloader/ima3.js", "script")
check("https://imasdk.googleapis.com/js/sdkloader/ima3_dai.js.bak", "script")
check("https://ad.doubleclick.net/ddm/activity/", "xmlhttprequest")
check("https://securepubads.g.doubleclick.net/tag/js/gpt.js/extra", "script")
print("PASS playback scope, manifest and SDK requests, local redirects, ad paths and lookalikes")
