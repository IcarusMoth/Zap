"""Build remote sing-box profiles and matching binary DNS rule sets for iOS."""
import argparse
import base64
from pathlib import Path
import hashlib
import json
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SHARED = ROOT / "shared"
sys.path.insert(0, str(SHARED))
import refresh_feed

BASE = "https://github.com/IcarusMoth/Zap/releases/download/zap-ios/"
NAMES = ("Zap", "Zap-Light")
ENDPOINTS = ("198.18.75.2", "fd3e:af46:3df5:5a70::2")
ROUTES = [ENDPOINTS[0] + "/32", ENDPOINTS[1] + "/128"]
PLAYBACK = ["imasdk.googleapis.com", "pubads.g.doubleclick.net"]


def require(condition, message):
    if not condition:
        raise ValueError(message)


def snapshot():
    files = {name: (SHARED / name).read_bytes() for name in refresh_feed.ENTRIES}
    refresh_feed.validate(files)
    return files


def signed_document(manifest, channel, limit):
    require(manifest.stat().st_size <= limit, "Oversized daily manifest")
    envelope = json.loads(manifest.read_bytes())
    payload, signature = (base64.b64decode(envelope[k], validate=True) for k in ("Payload", "Signature"))
    require(len(signature) == 64 and 0 < len(payload) <= 245_000, "Invalid signature or payload length")
    key, = re.findall(r'^const filtersPublicKey = "([a-f0-9]{64})"$',
                      (ROOT / "dns/release_keys.go").read_text("ascii"), re.M)
    with TemporaryDirectory() as temp:
        path = Path(temp)
        # Ed25519 SubjectPublicKeyInfo for OpenSSL, using the desktop trust anchor.
        (path / "public.der").write_bytes(bytes.fromhex("302a300506032b6570032100" + key))
        (path / "payload").write_bytes(payload)
        (path / "signature").write_bytes(signature)
        result = subprocess.run(["openssl", "pkeyutl", "-verify", "-rawin", "-pubin", "-keyform", "DER",
                                 "-inkey", "public.der", "-sigfile", "signature", "-in", "payload"],
                                cwd=path, capture_output=True, timeout=10)
        require(result.returncode == 0, "Invalid filter signature or unsupported OpenSSL")
    doc = json.loads(payload)
    stamp = doc["Published"]
    now = int(time.time())
    require(doc["Repository"] == "IcarusMoth/Zap" and doc["Channel"] == channel and doc["Schema"] == 1
            and type(stamp) is int and doc["Version"] == str(stamp)
            and now - 10 * 86400 <= stamp <= now + 3600, "Unexpected or expired filter release")
    return doc, payload


def verified_web(folder):
    """Only exact threat names cross from the browser feed to the DNS rules."""
    doc, payload = signed_document(folder / "Zap-web.json", "web", 330_000)
    # Share the desktop public-suffix and protected-service checks. Browser
    # markers are validated with the document but must never become DNS rules.
    subprocess.run(["go", "run", "-mod=readonly", HERE / "validate_web.go"],
                   cwd=ROOT / "dns", input=payload, check=True, timeout=120)
    print("Verified signed threat feed", doc["Published"], len(doc["Hosts"]), "exact names")
    return doc


def verified_feed(folder):
    """Verify the same data-only artifact that desktop and Android updates consume."""
    archive = folder / "Zap-filters.zip"
    require(archive.stat().st_size <= 4_000_000, "Oversized daily download")
    doc, _ = signed_document(folder / "Zap-filters.json", "filters", 16384)
    data = archive.read_bytes()
    require(doc["Files"] == {archive.name: {"Size": len(data), "SHA256": hashlib.sha256(data).hexdigest()}},
            "Filter ZIP does not match its signed manifest")
    from io import BytesIO
    with ZipFile(BytesIO(data)) as z:
        require(tuple(z.namelist()) == refresh_feed.ENTRIES and
                sum(f.file_size for f in z.infolist()) <= 6_000_000, "Unexpected filter ZIP contents")
        files = {name: z.read(name) for name in z.namelist()}
    refresh_feed.validate(files)
    print("Verified signed daily feed", doc["Published"])
    return files


def profile(light=False):
    """Settings update through the Remote profile. Rules refresh inside the tunnel."""
    tag = "zap-light-v1" if light else "zap-maximum-v1"
    return {
        "log": {"disabled": True},
        "experimental": {"cache_file": {"enabled": True, "cache_id": tag,
                                        "store_dns": False, "store_rdrc": False}},
        "http_clients": [{"tag": "updates", "domain_resolver": "device"}],
        "dns": {
            "servers": [{"type": "local", "tag": "device"}],
            "final": "device",
            "cache_capacity": 1024,
            "rules": [
                {"domain": PLAYBACK, "action": "route", "server": "device"},
                {"rule_set": [tag], "action": "predefined", "rcode": "NXDOMAIN"},
            ],
        },
        "inbounds": [{
            "type": "tun",
            "address": ["198.18.75.1/30", "fd3e:af46:3df5:5a70::1/126"],
            "auto_route": True,
            "route_address": ROUTES,
            "dns_mode": "native",
            "dns_address": list(ENDPOINTS),
        }],
        "route": {
            "default_domain_resolver": "device",
            "rule_set": [{
                "tag": tag, "type": "remote", "format": "binary",
                "url": BASE + NAMES[int(light)] + ".srs",
                "http_client": "updates", "update_interval": "12h",
            }],
            "rules": [
                {"ip_cidr": ROUTES, "port": 53, "action": "hijack-dns"},
                {"action": "reject"},
            ],
        },
    }


def domains(files, light=False, threats=()):
    exact = set(files["expanded.txt" if light else "maximum.txt"].decode("ascii").splitlines())
    if not light:
        exact.update(threats)
    suffix = set() if light else set(files["suffixes.txt"].decode("ascii").splitlines())
    # A suffix also matches its apex. Exact-only names must never become suffixes.
    rule = {"domain": sorted(exact - suffix)}
    if suffix:
        rule["domain_suffix"] = sorted(suffix)
    return rule


def compile_rules(engine, output, files, threats=()):
    with TemporaryDirectory() as temp:
        work = Path(temp)
        for light, name in enumerate(NAMES):
            target = output / (name + ".srs")
            rules = domains(files, light, threats)
            source = work / "rules.json"
            source.write_text(json.dumps({"version": 3, "rules": [rules]}), encoding="ascii")
            subprocess.run([engine, "rule-set", "compile", "-o", target, source], check=True, timeout=40)
            require(0 < target.stat().st_size <= 2_000_000, "Invalid binary rule-set size")
            decoded = work / "decoded.json"
            subprocess.run([engine, "rule-set", "decompile", "-o", decoded, target], check=True, timeout=40)
            restored, = json.loads(decoded.read_bytes())["rules"]
            require({k: sorted(v) for k, v in restored.items()} == rules, "Compiled rules changed matching scope")
            print("Verified", name, "rule set", target.stat().st_size, "bytes")


def build(output, web=None):
    """The small local archive is for setup. Remote imports use the published URLs."""
    require(output.suffix == ".zip" and not output.is_symlink(), "Expected a .zip output path")
    items = {"NOTICE.txt": (SHARED / "NOTICE.txt").read_bytes(),
             "README.md": (HERE / "README.md").read_bytes(),
             "Setup.html": (HERE / "setup.html").read_bytes()}
    if web:
        items["NOTICE.txt"] += b"\nZap Maximum threat data\n\n" + web["Notice"].encode("utf-8")
    for light, name in enumerate(NAMES):
        items[name + ".json"] = (json.dumps(profile(light), indent=2) + "\n").encode("ascii")
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output.parent) as work:
        path = Path(work) / output.name
        with ZipFile(path, "w") as archive:
            for name, data in items.items():
                entry = ZipInfo(name, (1980, 1, 1, 0, 0, 0))
                entry.create_system = 3
                entry.external_attr = 0o100644 << 16
                archive.writestr(entry, data, compress_type=ZIP_DEFLATED, compresslevel=9)
        with ZipFile(path) as archive:
            require(archive.namelist() == list(items) and all(archive.read(k) == v for k,v in items.items()),
                    "Failed profile archive verification")
        path.replace(output)
    print(hashlib.sha256(output.read_bytes()).hexdigest(), output.name)
    return items


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "dist/Mobile/Zap-iOS-DNS.zip")
    parser.add_argument("--feed", type=Path, help="Verified daily release input directory")
    parser.add_argument("--sing-box", type=Path, help="Trusted sing-box CLI to build and validate release assets")
    args = parser.parse_args()
    if args.feed and not args.sing_box:
        parser.error("--feed requires --sing-box")
    web = verified_web(args.feed) if args.feed else None
    if args.sing_box:
        files = verified_feed(args.feed) if args.feed else snapshot()
        dest = args.output.parent
        dest.mkdir(parents=True, exist_ok=True)
        compile_rules(args.sing_box, dest, files, web["Hosts"] if web else ())
    items = build(args.output, web)
    if args.sing_box:
        for name, data in items.items():
            if name != "README.md":
                (dest / name).write_bytes(data)
        for name in NAMES:
            subprocess.run([args.sing_box, "check", "-c", dest / (name + ".json")], check=True, timeout=30)
