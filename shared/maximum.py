"""Build the optional aggressive packs from local verified EasyList snapshots."""
import argparse
import gzip
import hashlib
from pathlib import Path
import re
from tempfile import TemporaryDirectory

from expand import CRITICAL, DELIVERY, HERE, SHARED, UNSAFE
from generate import ADS, APPROVED, SKIP, SKIP_LABELS, SKIP_NETWORKS, protected, under, valid

# Keep a host-specific matcher in the client too. An allowed parent suffix
# must not take precedence over service, login or update exceptions.
EXCLUDE = SHARED | SKIP_NETWORKS | set("""
netlify.com web.app digitaloceanspaces.com cdn77.net bunnycdn.com ngrok.io
cloudflareinsights.com fastly-edge.com firebaseio.com heroku.com wargaming.net
example.com example.net example.org webflow.io github.dev githubassets.com
azurewebsites.net edgecastcdn.net edgecast.net cloudapp.net cloudapp.azure.com
azurefd.net app.link azure.net bitbucket.org appspot.com fastlylb.net
cloudfunctions.net xbox.com xboxlive.com mojang.com tiaa.org azurestaticapps.net
usefathom.com fathomdns.com datacygnal.io bing.com bing.net yahoo.com
chrome.com chromium.org shopify.com ggpht.com original-content.net
apple-dns.net apple-cloudkit.com apple-mapkit.com steamcontent.com
googleapis.cn google.cn firefox.com firefox.net mozilla.com 123-stream.org
co.uk com.au co.nz com.br com.cn com.ar co.jp co.kr co.za co.in io.hk
""".split())
NON_AD = re.compile(
    r"(?:affiliate|counter|trck|trkr|trk[.-]|cmp[.-]|count[.-]|[.]gov$|[.]edu$|[.]mil$"
    r"|[.]gov[.]|[.]edu[.]|webpush|clicktoupd|pushnotif|antivirus|phish|malware|adblock)"
)
# Only specific ad functions or well-defined advertising subdomains
# qualify within a publisher or shared parent. Never promote to the parent.
NAMED = {"g.doubleclick.net", "static.doubleclick.net", "pagead2.googlesyndication.com"}
CRITICAL_ADS = set("""
adnxs.com amazon-adsystem.com googletagservices.com openx.net pubmatic.com
rubiconproject.com sharethrough.com smartadserver.com g.doubleclick.net
""".split())


def suitable(host):
    if (protected(host) or host in APPROVED or host in EXCLUDE or under(host, EXCLUDE)
            or set(host.split(".")[:-1]) & SKIP_LABELS or SKIP.search(host)
            or UNSAFE.search(host) or NON_AD.search(host)):
        return False
    if host.count(".") > 1:
        return bool(ADS.match(host) or DELIVERY.match(host) or host in NAMED)
    # Prefer omission where the root could be a shared caching service.
    return "cdn" not in host or host.startswith(("adcdn", "adscdn", "creativecdn", "cdn4ads", "cdnads"))


def suffixes(easylist, thirdparty):
    result = set()
    for source in (easylist, thirdparty):
        skip = False
        for line in source.splitlines():
            if line.startswith("!"):
                skip = any(word in line.lower() for word in ("phishing", "anti-adblock", "ip addresses"))
                continue
            if not skip and line.startswith("||") and line.endswith("^") and suitable(line[2:-1]):
                result.add(line[2:-1])
    return result


def snapshot(name, lock):
    digest, = [row.split()[0] for row in (HERE / lock).read_text(encoding="ascii").splitlines()
               if row.split()[1:] == [name + ".txt"]]
    with gzip.open(HERE / (name + ".txt.gz")) as stream:
        blob = stream.read(4_000_001)
    if len(blob) > 4_000_000 or hashlib.sha256(blob).hexdigest() != digest:
        raise ValueError("Input snapshot mismatch")
    return blob.decode("utf-8")


def encode(hosts):
    data = ("\n".join(sorted(hosts)) + "\n").encode("ascii")
    if not 40_000 <= len(hosts) <= 100_000 or len(data) >= 2_000_000:
        raise ValueError("Unexpected aggressive pack size")
    return data


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    expanded = set((HERE / "expanded.txt").read_text(encoding="ascii").splitlines())
    if not CRITICAL <= expanded or not all(valid(h) and not protected(h) for h in expanded):
        raise ValueError("Invalid expanded pack")
    domains = suffixes(snapshot("easylist", "sources.sha256"), snapshot("thirdparty", "expanded.sha256"))
    if not CRITICAL_ADS <= domains:
        raise ValueError(f"Review changed ad sources: {sorted(CRITICAL_ADS - domains)}")
    files = {"suffixes.txt": encode(domains), "maximum.txt": encode(expanded | domains)}
    lock = ""
    for name, data in files.items():
        digest = hashlib.sha256(data).hexdigest()
        print(f"{name}: {len(data.splitlines())} hosts, {len(data)} bytes, {digest}")
        lock += f"{digest}  {name}\n"
    files["maximum.sha256"] = lock.encode("ascii")
    if args.check:
        for name, data in files.items():
            if (HERE / name).read_bytes() != data:
                raise SystemExit(f"{name} differs from its sources")
    else:
        with TemporaryDirectory(dir=HERE) as tmp:
            for name, data in files.items():
                path = Path(tmp) / name
                path.write_bytes(data)
                path.replace(HERE / name)


if __name__ == "__main__":
    main()
