"""Smoke-test the packaged physical-device build without device access."""
from collections import Counter
import json
from pathlib import Path
import plistlib
import re
import subprocess
import sys

if not __debug__:
    raise RuntimeError("Run verify.py without Python optimization")

root = Path(__file__).resolve().parents[2]
app = Path(sys.argv[1])
extension = app / "PlugIns" / "ZapRules.appex"


def inspect(bundle, kind):
    info = plistlib.loads((bundle / "Info.plist").read_bytes())
    assert info["CFBundlePackageType"] == kind
    assert info["UIDeviceFamily"] == [1, 2]
    assert info["CFBundleSupportedPlatforms"] == ["iPhoneOS"]
    exe = bundle / info["CFBundleExecutable"]
    contents = exe.read_bytes().replace(b"\0", b"")
    for local in (str(root), "/Users/", "/private/var/folders/"):
        assert local.encode() not in contents, "Local paths in release binary"
    assert "arm64" in subprocess.check_output(["xcrun", "lipo", "-archs", exe], text=True).split()
    header = subprocess.check_output(["xcrun", "vtool", "-show-build", exe], text=True)
    assert re.search(r"platform +IOS\s", header)
    assert "minos " + info["MinimumOSVersion"] in header
    return info


host = inspect(app, "APPL")
blocker = inspect(extension, "XPC!")
assert blocker["CFBundleIdentifier"] == host["CFBundleIdentifier"] + ".rules"
for key in ("CFBundleShortVersionString", "CFBundleVersion", "MinimumOSVersion"):
    assert host[key] == blocker[key]
assert blocker["NSExtension"]["NSExtensionPointIdentifier"] == "com.apple.Safari.content-blocker"
handler = blocker["NSExtension"]["NSExtensionPrincipalClass"].encode()
assert handler in (extension / "ZapRules").read_bytes()
for icon in ("Icon60@2x", "Icon60@3x", "Icon76@2x", "Icon83.5@2x"):
    assert (app / (icon + ".png")).is_file()
print("PASS iPhone and iPad device binaries, extension identity and icons")

notice = (extension / "NOTICE.txt").read_bytes()
assert (root / "shared" / "NOTICE.txt").read_bytes() in notice and b"blockerList.json" in notice
rules = json.loads((extension / "blockerList.json").read_bytes())
assert len(rules) == int((extension / "rule-count.txt").read_text())
assert 1000 < len(rules) < 150000
counts = Counter(rule["action"]["type"] for rule in rules)
assert counts["block"] > 1000 and counts["css-display-none"] >= 2
assert counts["ignore-previous-rules"] > 0
assert any('iframe[title="Advertisement" i]' in rule["action"].get("selector", "") for rule in rules)
assert all("document" not in r["trigger"]["resource-type"] for r in rules if r["action"]["type"] == "block")
assert any(r["action"]["type"] == "block" and
           re.match(r["trigger"]["url-filter"], "https://ads.pubmatic.com/banner.gif")
           for r in rules if "pubmatic" in r["trigger"]["url-filter"])
print("PASS", len(rules), "Safari rules, ad-host sample, page navigation, selectors and attribution")

web = app / "PlugIns" / "ZapWeb.appex"
info = inspect(web, "XPC!")
assert info["CFBundleIdentifier"] == host["CFBundleIdentifier"] + ".web"
for key in ("CFBundleShortVersionString", "CFBundleVersion", "MinimumOSVersion"):
    assert host[key] == info[key]
assert info["NSExtension"]["NSExtensionPointIdentifier"] == "com.apple.Safari.web-extension"
assert info["NSExtension"]["NSExtensionPrincipalClass"].encode() in (web / "ZapWeb").read_bytes()
manifest = json.loads((web / "manifest.json").read_text())
assert manifest["version"] == host["CFBundleShortVersionString"] and manifest["manifest_version"] == 3
assert manifest["background"]["persistent"] is False
assert manifest["action"]["default_popup"] == "sponsor.html"
for path in [*manifest["icons"].values(), *manifest["background"]["scripts"]]:
    assert (web / path).is_file(), path
for entry in manifest["content_scripts"]:
    assert entry["run_at"] == "document_start"
    for path in entry["js"]:
        assert (web / path).is_file(), path
for path in re.findall(r'(?:src|href)="([^"]+)"', (web / "sponsor.html").read_text()):
    assert (web / path).is_file(), path
for path in ("articles.js", "web-protection.js", "media-player.js", "sponsor-player.js", "youtube-player.js"):
    assert (web / path).read_bytes() == (root / "browser/src" / path).read_bytes()
assert "ZapTouchArm" in (web / "protection-content.js").read_text()
assert "sendNativeMessage" not in (web / "sponsor-background.js").read_text()
assert "mobileSkips" in (web / "sponsor-background.js").read_text()
assert (web / "web-filter.pub").read_bytes().hex() in (root / "dns/release_keys.go").read_text()
assert b"SponsorBlock" in notice
print("PASS Zap Web, shared scripts, popup resources, touch picker, local sponsor controls and pinned feed key")
