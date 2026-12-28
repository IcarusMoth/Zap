"""Compile a reviewed set of exact ad-delivery hostnames. No system writes."""
import argparse
import gzip
import hashlib
from pathlib import Path
import re
import tempfile
import urllib.request

HERE = Path(__file__).resolve().parent
FEEDS = {
    "easylist": "https://raw.githubusercontent.com/easylist/easylist/master/easylist/easylist_adservers.txt",
    "adaway": "https://raw.githubusercontent.com/AdAway/adaway.github.io/master/hosts.txt",
}
BASE = set("""
pagead2.googlesyndication.com googleads.g.doubleclick.net securepubads.g.doubleclick.net
serve.adviverse.com ads.pubmatic.com ad.doubleclick.net ib.adnxs.com overwolf-d.openx.net
""".split())

# Never turn contextual, path, wildcard or third-party-only rules into
# unconditional mappings. Expand bare ad-network rules only to independently
# listed exact subdomains. An entry in AdAway alone is not enough to classify
# an analytics or application server as an ad server.
LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
ADS = re.compile(
    r"(?:ads?|adserver|adservers|adserving|adservice|adservices|adexchange|adserv|adsrv"
    r"|adcdn|adtech|adnetwork|ad-delivery|ad-server|advertising|prebid|googleads"
    r"|videoads|video-ads|showads|admedia|adview|adsdk|adscdn|bannerads|mobileads"
    r"|ad-bidder|inappads|ad-bid|ad-render|vast|adslot)[0-9]*(?:\.|-)"
)
# Exclude analytics, affiliate, consent, sign-in and software services even
# when they are hosted on an advertising network.
SKIP = re.compile(
    r"(?:account|analyti|auth|beacon|blocker|clicktrack|collector|consent|crash|debug"
    r"|diagnostic|download|event|fingerprint|impression|insight|log(?:s|ger|ging)?[.-]"
    r"|login|match|measure|metric|monitor|pixel|privacy|profile|report|scorecard|signin"
    r"|sign-in|single-sign|stats|survey|sync|telemetry|track|update|optout|opt-out"
    r"|token|cookie|redirect|postback|identity|idpix|notify|config|settings)"
)
SKIP_LABELS = set("""
www help support admin id app developer mail tele mx px pix trk cm cs cmp fls dmp
audience dashboard sso stage staging test licensing payment billing publishers
passport register click aud optchk tr ums ids data seg dash imp fls-fe fls-eu fls-na
""".split())
RESERVED = set("""
local localhost intranet invalid example localdomain lan home corp private onion
arpa internal localnet
""".split())
SKIP_NETWORKS = set("""
moatads.com mookie1.com ad-score.com adsafeprotected.com adsafety.net activemetering.com
affiliatefuture.com adtraction.com clickagy.com impactradius.com ipredictive.com
crwdcntrl.net webcontentassessor.com agkn.com adrta.com ads.yahoo.com alphonso.tv
atdmt.com bluecava.com convertexperiments.com crsspxl.com domdex.com doubleverify.com
dtscdn.com eyeota.net g2afse.com id5-sync.com media6degrees.com ml314.com o18.click
pushnami.com quantserve.com rlcdn.com scarabresearch.com watchingthat.net upush.co
admitad.com tynt.com linksynergy.com ad.gt
""".split())
PROTECTED = set("""
apple.com icloud.com microsoft.com windows.com github.com githubusercontent.com
google.com googleapis.com youtube.com googleusercontent.com gstatic.com
curseforge.com curseforge.net forgecdn.net overwolf.com overwolf.net
amazonaws.com cloudflare.com cloudfront.net akamai.net akamaized.net
azure.com azureedge.net github.io vercel.app fastly.net edgekey.net
akamaiedge.net akadns.net cloudflare.net fastly.com twitter.com x.com
pinterest.com linkedin.com facebook.com snapchat.com
""".split())
# Never install automatically selected entries under these shared roots.
# Reviewed exceptions are limited to individual ad endpoints.
APPROVED = {"imasdk.googleapis.com", "adservice.google.com", "displayads-formats.googleusercontent.com"}
# Dedicated ad networks whose AdAway entries may not have a matching
# bare-domain rule in EasyList (some browser rules are conditional).
NETWORKS = set("""
googlesyndication.com googleadservices.com doubleclick.net adsrvr.org
criteo.net applovin.com applvn.com vungle.com inmobi.com mopub.com adcolony.com
admob.com googletagservices.com unityads.unity3d.com adtilt.com
""".split())


def valid(host):
    labels = host.split(".")
    return (host.isascii() and len(host) <= 253 and len(labels) >= 2
            and all(LABEL.fullmatch(label) for label in labels)
            and bool(re.fullmatch("[a-z]{2,63}", labels[-1])))


def under(host, networks):
    labels = host.split(".")
    return any(".".join(labels[i:]) in networks for i in range(1, len(labels) - 1))


def protected(host):
    return (not valid(host) or bool(set(host.split(".")) & RESERVED)
            or host in PROTECTED or (host not in APPROVED and under(host, PROTECTED)))


def eligible(host):
    labels = host.split(".")
    return (not protected(host) and len(labels) >= 3 and not SKIP.search(host)
            and not (set(labels[:-1]) & SKIP_LABELS)
            and not under(host, SKIP_NETWORKS)
            and host not in SKIP_NETWORKS
            and host not in {"advertising.yahoo.com", "apps.admob.com", "api.glance.inmobi.com"})


def compile_pack(easylist, adaway, extra):
    bare = {line[2:-1] for line in easylist.splitlines()
            if line.startswith("||") and line.endswith("^") and valid(line[2:-1])}
    exact = set()
    for line in adaway.splitlines():
        fields = line.partition("#")[0].split()
        if len(fields) == 2 and fields[0] == "127.0.0.1" and valid(fields[1]):
            exact.add(fields[1])
    networks = bare | NETWORKS
    result = {host for host in exact if eligible(host) and
              (ADS.match(host) or under(host, networks) or host in APPROVED)}
    result |= {host for host in bare if eligible(host) and ADS.match(host)}
    for host in extra.splitlines():
        if not host or host.startswith("#"):
            continue
        if not (eligible(host) or host == "www.googletagservices.com"):
            raise ValueError(f"Invalid or protected supplemental host: {host!r}")
        result.add(host)
    result.update(BASE)
    return sorted(result)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--update", action="store_true", help="refresh the two snapshots over HTTPS before compiling")
    modes.add_argument("--check", action="store_true", help="compare the existing pack to its local sources")
    args = parser.parse_args()
    blobs = {}
    for key, url in FEEDS.items():
        if args.update:
            with urllib.request.urlopen(url, timeout=30) as response:
                if response.url != url:
                    raise ValueError("Unexpected feed redirect")
                data = response.read(4_000_001)
        else:
            with gzip.open(HERE / (key + ".txt.gz")) as stream:
                data = stream.read(4_000_001)
        if not 100_000 <= len(data) <= 4_000_000:
            raise ValueError("Unexpected feed size")
        blobs[key] = data
    lock = "".join(f"{hashlib.sha256(blob).hexdigest()}  {key}.txt\n"
                   for key, blob in sorted(blobs.items())).encode("ascii")
    if not args.update and (HERE / "sources.sha256").read_bytes() != lock:
        raise SystemExit("Input snapshots differ from sources.sha256")
    extra = HERE / "extra.txt"
    inputs = {key: blob.decode("utf-8") for key, blob in blobs.items()}
    if inputs["easylist"].count("\n||") < 5_000 or inputs["adaway"].count("\n127.0.0.1 ") < 1_000:
        raise ValueError("Unexpected feed format or truncated list")
    hosts = compile_pack(**inputs, extra=extra.read_text(encoding="ascii") if extra.exists() else "")
    output = ("\n".join(hosts) + "\n").encode("ascii")
    if not 700 <= len(hosts) <= 20_000 or len(output) > 1_000_000:
        raise ValueError("Unexpected generated pack size")
    files = {"automatic.txt": output}
    if args.update:
        for key, blob in blobs.items():
            files[key + ".txt.gz"] = gzip.compress(blob, mtime=0)
        files["sources.sha256"] = lock
    if args.check:
        for key, expected in files.items():
            if (HERE / key).read_bytes() != expected:
                raise SystemExit(f"{key} differs from the current inputs")
    else:
        for key, data in files.items():
            with tempfile.NamedTemporaryFile(dir=HERE, delete=False) as temp:
                temp.write(data)
            path = Path(temp.name)
            path.chmod(0o644)
            path.replace(HERE / key)
    print(f"{len(hosts)} exact hosts, {len(output)} bytes")


if __name__ == "__main__":
    main()
