"""Publish the tested, fixed set of files only to the separate iOS prerelease."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import time

REPO = "IcarusMoth/Zap"
TAG = "zap-ios"
# A new profile should only become available after its rules are in place.
ASSETS = ("NOTICE.txt", "Zap.srs", "Zap-Light.srs", "Zap.json", "Zap-Light.json",
          "Setup.html", "Zap-iOS-DNS.zip")
NOTES = """## One-time setup for iPhone and iPad

Install [sing-box MT](https://apps.apple.com/us/app/sing-box-mt/id6785326793). In **Profiles → + → Create Manually**, choose **Remote**. Paste one address and enable **Auto Update** with a 60-minute interval.

**Zap** includes Maximum ad filtering and exact phishing and malware hostnames.

`https://github.com/IcarusMoth/Zap/releases/download/zap-ios/Zap.json`

**Zap Light** uses the smaller ad list.

`https://github.com/IcarusMoth/Zap/releases/download/zap-ios/Zap-Light.json`

Select the new profile, leave **Include All Networks** off and connect. Remote updates can change the VPN configuration. Only subscribe if you trust this repository. Previous local profiles need a one-time replacement.

[Setup, QR codes and troubleshooting](https://github.com/IcarusMoth/Zap/blob/main/mobile/profiles/README.md) · [List attribution](https://github.com/IcarusMoth/Zap/releases/download/zap-ios/NOTICE.txt)

The profiles use the device's VPN slot and existing DNS resolver. The active profile checks for list changes every 12 hours. iOS can delay checks. No Apple developer membership or hosted DNS server is needed.
"""


def gh(*args):
    return subprocess.check_output(["gh", *args], text=True, timeout=90).strip()


def published():
    release = json.loads(gh("api", f"repos/{REPO}/releases/tags/{TAG}"))
    if release["tag_name"] != TAG or not release["prerelease"] or release["draft"]:
        raise ValueError("Refusing to modify an unexpected release")
    return {asset["name"]: asset["digest"] for asset in release["assets"]}


def digest(path):
    return "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest()


def publish(folder):
    if (os.environ.get("GITHUB_REPOSITORY") != REPO or os.environ.get("GITHUB_REF") != "refs/heads/main"
            or os.environ.get("GITHUB_ACTIONS") != "true"):
        raise ValueError("Publish from the repository's main workflow only")
    head = gh("api", f"repos/{REPO}/commits/main", "--jq", ".sha")
    if not head or head != os.environ.get("GITHUB_SHA") or head != subprocess.check_output(
            ["git", "rev-parse", "HEAD"], text=True).strip():
        raise ValueError("Refusing to publish from a superseded revision")
    if {p.name for p in folder.iterdir()} != set(ASSETS):
        raise ValueError("Unexpected output files")
    paths = [folder / name for name in ASSETS]
    if any(p.is_symlink() or not p.is_file() or not 0 < p.stat().st_size < 2_000_000 for p in paths):
        raise ValueError("Invalid release file")
    expected = {p.name: digest(p) for p in paths}
    tags = gh("release", "list", "--repo", REPO, "--limit", "1000",
              "--json", "tagName", "--jq", ".[].tagName").splitlines()
    if TAG not in tags:
        gh("release", "create", TAG, "--repo", REPO, "--target", head,
           "--prerelease", "--latest=false", "--title", "Zap for iPhone and iPad",
           "--notes", NOTES, *paths)
    else:
        current = published()
        for path in paths:
            if current.get(path.name) == expected[path.name]:
                print("Unchanged", path.name)
                continue
            # Retry temporary API failures. A client keeps its cached list while a
            # GitHub asset is being replaced. Never touch the stable app release.
            for attempt in range(3):
                try:
                    gh("release", "upload", TAG, "--repo", REPO, "--clobber", path)
                    break
                except subprocess.CalledProcessError:
                    if attempt == 2:
                        raise
                    time.sleep(5 * (attempt + 1))
            print("Updated", path.name)
    current = published()
    if any(current.get(name) != value for name, value in expected.items()):
        raise ValueError("Published asset digest mismatch")
    print("All published iOS asset digests verified")


if __name__ == "__main__":
    publish(Path(sys.argv[1]))
