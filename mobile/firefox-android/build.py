"""Build the Android Firefox preview offline. No AMO key, phone or desktop install required."""
import json
from pathlib import Path
import sys
import tempfile
import zipfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path[:0] = [str(ROOT / "browser"), str(HERE.parent / "safari-ios")]
import build as desktop
import web as mobile


def replace(path, old, new):
    text = path.read_text()
    if text.count(old) != 1:
        raise ValueError(f"Review Firefox Android adapter for {path.name} at {old[:50]}")
    path.write_text(text.replace(old, new))


def resources(dest):
    firefox = desktop.manifest(True)
    version = firefox["version"]
    mobile.build(dest, version)
    manifest = json.loads((dest / "manifest.json").read_text())
    gecko = firefox["browser_specific_settings"]["gecko"]
    gecko["id"] = "web-android@zap.mobile"
    manifest.update(
        permissions=["storage", "alarms", "declarativeNetRequest"],
        host_permissions=desktop.MATCHES,
        incognito="not_allowed",
        browser_specific_settings={"gecko": gecko, "gecko_android": {"strict_min_version": gecko["strict_min_version"]}},
        web_accessible_resources=firefox["web_accessible_resources"],
        background={"scripts": [*mobile.SHARED, "feed.js", "android.js", "sponsor-background.js"]},
    )
    # Host access comes from the extension's regular HTTPS grant. The separate
    # browsing activity permission is requested only on the community switch.
    del manifest["optional_host_permissions"]
    (dest / "web-safari.js").unlink()
    for name in ("android.js", "feed.js"):
        (dest / name).write_bytes((HERE / name).read_bytes())
    for name in ("quiet.js", "quiet.png"):
        (dest / name).write_bytes((ROOT / "browser/src" / name).read_bytes())
    for name in ("settings.js", "mobile.js", "status-safari.js"):
        path = dest / name
        path.write_text(path.read_text().replace("Safari", "Firefox"))
    # iOS installs a second Safari content blocker. Firefox needs these
    # shared cosmetic rules in the same extension as the network lists.
    replace(dest / "protection-content.js", "rules.length && document.documentElement", "document.documentElement")
    replace(dest / "protection-content.js", "rules.join(',')+'{display:none!important}'",
            "ZapPolicy.appearance(site,rules)")
    replace(dest / "mobile.js", "request({origins:['https://sponsor.ajay.app/*']})",
            "request({data_collection:['browsingActivity']})")
    replace(dest / "mobile.js", "status.textContent=result?.permission==='host'?",
            "status.textContent=result?.permission==='activity'?'Allow the optional Firefox permission for community timestamps.':\n"
            "          result?.permission==='host'?")
    replace(dest / "sponsor-background.js", "if (await api.permissions.contains({origins:[origin]}))",
            "if (!await api.permissions.contains({data_collection:['browsingActivity']})) permission='activity';\n"
            "      else if (await api.permissions.contains({origins:[origin]}))")
    hosts, domains, paths, fixed = desktop.read_pack(split=True)
    rules = desktop.compile_rules(hosts, domains, paths, fixed)
    playback = desktop.streaming.rules()
    if len(rules) + len(playback) > 30000:
        raise ValueError("Too many static rules")
    packs = []
    # Keep each resource small enough for the extension validator.
    def add(name, entries):
        path = name + ".json"
        (dest / path).write_text(json.dumps(entries, separators=(",", ":")))
        packs.append(dict(id=name, enabled=True, path=path))
    for i in range(0, len(rules), 10000):
        add("delivery" + str(i // 10000), rules[i:i+10000])
    add("playback", playback)
    manifest["declarative_net_request"] = {"rule_resources": packs}
    (dest / "NOTICE.txt").write_text((ROOT / "shared/NOTICE.txt").read_text() + """
Zap Web for Firefox adapts the above sources into third-party domain and
path filters and exact ad hosts (delivery*.json), under CC BY-SA 3.0.
Optional community timestamps © SponsorBlock contributors, CC BY-NC-SA 4.0.
https://sponsor.ajay.app/ https://creativecommons.org/licenses/by-nc-sa/4.0/
""")
    (dest / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print("Firefox Android", version, len(rules), "delivery rules,", len(playback), "playback rules")


def package(output):
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as scratch:
        dest = Path(scratch)
        resources(dest)
        with zipfile.ZipFile(output, "w") as archive:
            for file in sorted(dest.rglob("*")):
                if file.is_file():
                    info = zipfile.ZipInfo(file.relative_to(dest).as_posix(), (2026, 1, 1, 0, 0, 0))
                    info.external_attr = 0o100644 << 16
                    archive.writestr(info, file.read_bytes(), compress_type=zipfile.ZIP_DEFLATED)
    print(output)


if __name__ == "__main__":
    package(Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "dist/Mobile/Zap-Firefox-Android.xpi")
