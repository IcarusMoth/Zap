"""Site-scoped playback exceptions shared by the MV3 and WebKit builds."""

SITES = ["paramountplus.com", "cbs.com"]

# Both RE2 and WebKit accept this subset. Match complete, case-sensitive HTTPS
# paths, with optional query parameters for signed stream URLs.
_END = r"(\?.*)?$"
_PUBADS = r"^https://pubads\.g\.doubleclick\.net/"
_ID = r"[a-zA-Z0-9_-][a-zA-Z0-9._:-]*"
_SCRIPT = ("script",)
_XHR = ("xmlhttprequest",)
_MANIFEST = ("xmlhttprequest", "media")


def _allowances():
    yield r"^https://imasdk\.googleapis\.com/js/sdkloader/ima3_dai\.js" + _END, _SCRIPT
    yield r"^https://s0\.2mdn\.net/instream/html5/ima3\.js" + _END, _SCRIPT

    # Google DAI uses the same origin for tracking and stream setup. Enumerate
    # the live/event and VOD/content layouts, including legacy plural "streams".
    # Never allow the entire origin, general ad requests, or tracking endpoints.
    for fmt, filenames in (("dash", (r"manifest\.mpd",)),
                           ("hls", (r"master\.m3u8", r"manifest\.m3u8",
                                    r"index\.m3u8", r"playlist\.m3u8"))):
        vod = _PUBADS + f"ondemand/(v1/)?{fmt}/content/{_ID}(/vid/{_ID})?"
        live = _PUBADS + f"linear/(v1/)?{fmt}/(pa/)?event/{_ID}"
        for base in (vod, live):
            yield base + "/streams?/?" + _END, _XHR
            session = f"(([A-Z][A-Z][A-Z]/)?streams?/{_ID}/)?"
            for filename in filenames:
                yield base + "/" + session + filename + _END, _MANIFEST


def _redirects():
    # Local stand-ins finish a load without contacting the advertising service.
    yield r"^https://ad\.doubleclick\.net/", ("image",), "/quiet.png"
    for path in (r"securepubads\.g\.doubleclick\.net/tag/js/gpt\.js",
                 r"www\.googletagservices\.com/tag/js/gpt\.js",
                 r"pagead2\.googlesyndication\.com/pagead/js/adsbygoogle\.js"):
        yield "^https://" + path + _END, _SCRIPT, "/quiet.js"


def rules():
    """Static playback rules above delivery blocks and below user exceptions."""
    result = []

    def add(pattern, types, action):
        result.append({"id": len(result) + 1, "priority": 5, "action": action,
                       "condition": {"initiatorDomains": SITES.copy(),
                                     "regexFilter": pattern,
                                     "isUrlFilterCaseSensitive": True,
                                     "resourceTypes": list(types)}})

    for pattern, types in _allowances():
        add(pattern, types, {"type": "allow"})
    for pattern, types, asset in _redirects():
        add(pattern, types, {"type": "redirect", "redirect": {"extensionPath": asset}})
    return result


def safari_rules():
    """Append after WebKit network blocks. Keep ad tags and images blocked."""
    top = [r"^https://([a-z0-9-]+\.)*" + site.replace(".", r"\.") + "/" for site in SITES]
    webkit = {"script": ["script"], "xmlhttprequest": ["raw", "fetch"], "media": ["media"]}
    return [{"trigger": {"url-filter": pattern, "url-filter-is-case-sensitive": True,
                         "if-top-url": top.copy(),
                         "resource-type": [t for kind in types for t in webkit[kind]]},
             "action": {"type": "ignore-previous-rules"}}
            for pattern, types in _allowances()]
