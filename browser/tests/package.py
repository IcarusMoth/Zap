from pathlib import Path
import json
import zipfile

base = Path(__file__).resolve().parents[1]
expected = set((base.parent / "shared/expanded.txt").read_text().splitlines())
for browser in ("chromium", "firefox"):
    files = base / "dist" / browser
    with zipfile.ZipFile(base / "dist" / ("Zap-" + browser + ".zip")) as z:
        assert not z.testzip()
        for entry in z.namelist():
            assert z.read(entry) == (files / entry).read_bytes()
        assert z.read("NOTICE.txt").startswith((base.parent / "shared/NOTICE.txt").read_bytes())
        hosts = z.read("known.txt").decode("ascii").splitlines()
        assert hosts == sorted(expected)
        groups = json.loads(z.read("filter-map.json"))
        m = json.loads(z.read("manifest.json"))
        assert m["manifest_version"] == 3
        assert m["content_scripts"][0] == {"matches":["http://*/*","https://*/*"],
            "js":["policy.js","web-protection.js","preferences.js","media-player.js","protection-content.js","articles.js","content.js"],"run_at":"document_start","all_frames":False}
        assert z.read("articles.js") == (base/"src/articles.js").read_bytes()
        for script in ("youtube-response.js", "youtube-player.js", "youtube-registration.js",
                       "sharing.js", "background.js"):
            assert z.read(script) == (base / "src" / script).read_bytes()
        if browser == "firefox":
            assert m["background"]["scripts"].index("youtube-registration.js") < m["background"]["scripts"].index("background.js")
        else:
            assert b"'youtube-registration.js'" in z.read("background.js")
        assert "service_worker" in m["background"] if browser == "chromium" else "scripts" in m["background"]
        assert sorted(m["host_permissions"]) == ["http://*/*", "https://*/*"]
        for name in list(m["icons"].values()) + m["content_scripts"][0]["js"] + ["popup.html", "popup.css", "popup.js", "background.js"]:
            assert z.read(name)
        rules = json.loads(z.read(m["declarative_net_request"]["rule_resources"][0]["path"]))
    assert len(rules) <= 30000
    domains, exact = set(), set()
    for idx,r in enumerate(rules,1):
        assert r["id"] == idx and r["priority"] == 1 and r["action"] == {"type":"block"}
        c = r["condition"]
        assert c["excludedResourceTypes"] == ["main_frame"]
        if "requestDomains" in c:
            assert c["domainType"] == "thirdParty" and 0 < len(c["requestDomains"]) <= 1024
            domains.update(c["requestDomains"])
        elif not c["urlFilter"].startswith("||"):
            exact.add(c["urlFilter"])
    assert exact == {"|" + s + "://" + h + "^" for s in ("http","https") for h in expected}
    for i, host in enumerate(hosts):
        for offset, scheme in enumerate(("http","https")):
            assert rules[2*i+offset]["condition"]["urlFilter"] == "|" + scheme + "://" + host + "^"
    replaceable = set()
    for group_id, names in groups:
        assert 0 < len(names) <= 128
        assert rules[group_id-1]["condition"]["requestDomains"] == names
        assert not replaceable.intersection(names)
        replaceable.update(names)
    assert replaceable <= set((base.parent / "shared/suffixes.txt").read_text().splitlines())
    assert {"googlesyndication.com", "doubleclick.net", "sharethrough.com"}.isdisjoint(replaceable)
    assert "pubmatic.com" in replaceable
    assert len(domains)>1000 and {"pubmatic.com", "openx.net", "unityads.unity3d.com",
                                  "googlesyndication.com", "doubleclick.net", "adviverse.com"}.issubset(domains)
    targets = {r["condition"].get("urlFilter") for r in rules}
    assert {"||youtube.com/youtubei/v1/player/ad_break^",
            "||youtube-nocookie.com/youtubei/v1/player/ad_break^"}.issubset(targets)
    assert not any(t and t.rstrip("^").endswith("/youtubei/v1/player") for t in targets)
    for shared in ("forgecdn.net","curseforge.com","overwolf.com","google.com","youtube.com","github.com"):
        assert not any(host == shared or host.endswith("."+shared) for host in domains)
    print("PASS",browser,"manifest, archive, notices,",len(expected),"exact hosts,",len(domains),"third-party domains")
