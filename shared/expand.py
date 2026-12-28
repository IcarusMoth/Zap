"""Compile Zap's expanded desktop DNS pack without changing the browser pack."""
import argparse
import gzip
import hashlib
from pathlib import Path
import re
from tempfile import TemporaryDirectory
import urllib.request

from generate import ADS, BASE, HERE, eligible, protected, under, valid

FEEDS = {
    "adguard": "https://raw.githubusercontent.com/AdguardTeam/cname-trackers/master/data/combined_disguised_ads_justdomains.txt",
    "thirdparty": "https://raw.githubusercontent.com/easylist/easylist/master/easylist/easylist_thirdparty.txt",
}
# Select exact ad-serving hosts only. No bare network in this set is emitted
# on its own. New sources and exceptions need a review before installation.
NETWORKS = set("""
33across.com aarki.net aatkit.com ad-locus.com adacado.com adadapted.com
adalliance.io addealsnetwork.com adelement.com adfurikun.jp adgrx.com adhaven.com
adhese.com adition.com adjoe.zone adkmob.com admarketplace.net admarvel.com
admost.com adnetwork.vn adnxs-simple.com adop.cc adpopcorn.com adpushup.com
adroll.com adrtx.net adsbynimbus.com adsmoloco.com adswizz.com adtech.de
adtechus.com adtiming.com adup-tech.com advanseads.com adventori.com
advertnative.com advertserve.com adview.cn adview.com adx.io adzerk.net
aniview.com anzu.io anzuinfra.com appier.net appnext.com appodeal.com
bfmio.com bidgear.com bidr.io buysellads.net celtra.com chartboost.com
concert.io connatix.com cpmstar.com crispadvertising.com criteo.com
durationmedia.net everestads.net flashtalking.com fyber.com geoadnxs.com
gumgum.com heyzap.com hyprmx.com inmobi.cn inmobicdn.net inner-active.mobi
innity.com innovid.com inskinad.com ipromote.com kargo.com liftoff.io lijit.com
mantisadnetwork.com media.net mixadvert.com mobadvent.com mobvista.com
mradx.net mydas.mobi ogury.io outbrain.com outbrain.org outbrainimg.com pangle.io
pubnative.net rayjump.com revjet.com s-onetag.com salmonads.com serving-sys.com
simpli.fi smadex.com smartnews-ads.com snapads.com sonobi.com springserve.com
ssacdn.com startappservice.com supersonicads.com taboola.com tapjoy.com
tappx.com targetspot.com tpbid.com tubemogul.com turn.com tutoads.tv
uberads.com undertone.com vertamedia.com vi-serve.com vidazoo.com videohub.tv
voodoo-ads.io vpadn.com vpon.com vrvm.com yieldmo.com zemanta.com
""".split())
DELIVERY = re.compile(
    r"(?:adserving|advast|adx|rtb|dsp|ssp|prebid|adtag|auction|bid|bidder|bids|bidstream"
    r"|cpm|ad-delivery|addelivery|a-delivery|adsdk|ad-serving|creative|creatives"
    r"|video-ads|audioad|ad-assets|banners?|video-ad|admob)[0-9]*(?:[.-])"
)
# Exclude shared service roots, distribution infrastructure, ambiguous
# CNAME labels, measurement URLs, identity functions and non-production names.
SHARED = set("""
pages.dev workers.dev herokuapp.com herokudns.com netlify.app b-cdn.net
akamaihd.net imgix.net cdn77.org appspot.com kxcdn.com railway.app github.io
cdn77.com firebasestorage.app firebaseapp.com blob.core.windows.net
azurewebsites.net discord.com discordapp.com live.com amazon.com amazon.co.uk
adobe.com google.net googlevideo.com fastlylb.net cloudflare-dns.com
apple.net windowsupdate.com office.net office.com mozilla.org roblox.com
epicgames.com battle.net steampowered.com steamcommunity.com steamstatic.com
minecraft.net minecraftservices.com mojang.com ea.com riotgames.com twitch.tv
spotify.com openai.com dropbox.com github.com gitlab.com android.com
reddit.com facebook.net tiktok.com bit.ly h24.news hubhubhub.name
""".split())
UNSAFE = re.compile(
    r"(?:licens|licenc|release|oauth|session|install|package|registration|purchase"
    r"|activation|downloads?|launcher|upgrade|patch|profile|unsubscrib|monitor|measure"
    r"|heartbeat|tracing|clickthrough|impression|attribution|conversio|revenue|[.]gov[.])"
    r"|(?:^|[.-])(?:click|clk|account|sso|user|users|crm|admin|captcha|auth|checkout|pay"
    r"|cdnjs|shop|store|test|stage|dev|debug|status|metrics|id|qa|analytics|piwik|logs?|consent"
    r"|win|postback|collect|counter|redirect|redir|ping|access|text|webmail|help|support|download"
    r"|news|vpn|grants|survey|error|profiling|report|sdkconfig|trace"
    r"|securelogin|panel|dashboard|email|mail|geo|atlas|map|notify|push|docs|flags|ns|ftp|nslookup"
    r"|backup|token|cert|ocsp|ip|stats|beta|training|staging|verification|telemetry|www)[0-9]*(?:[.-])"
)
AMBIGUOUS = re.compile(
    r"(?:api|app|apps|console|files|content|tools|dl|dns|cloud|proxy|shop|gateway|bridge|media"
    r"|portal|img|images?|static|css|js|fonts?|icons?|forum|player|download|cdn|dashboard|chat|client"
    r"|video|web|go|blog|community|dev|search|testing|demo|play|mobile|live|host|landing|secure|assets?)[0-9]*(?:[.-])"
)
REVIEWED = {"creativecdn.com", "config.aps.amazon-adsystem.com"}
CRITICAL = BASE | set("""
s.nitropay.com openbid.pubmatic.com fastlane.rubiconproject.com imasdk.googleapis.com
tpc.googlesyndication.com prebid.adnxs.com pubads.g.doubleclick.net
""".split())
LIMIT = 19_500
BYTE_LIMIT = 950_000


def allowed(host):
    return (eligible(host) and not UNSAFE.search(host) and host not in SHARED
            and not under(host, SHARED))


def confirmed(data):
    result = set()
    for host in data.splitlines():
        if not host or host.startswith("#"):
            continue
        if not (host in REVIEWED or allowed(host)):
            raise ValueError(f"Invalid or protected detected host: {host!r}")
        result.add(host)
    return result


def ad_sources(easylist, thirdparty, adaway):
    # Contextual browser filters (such as $third-party and path-only rules)
    # cannot establish that a whole host is safe to block.
    result = set()
    for data in (easylist, thirdparty):
        for line in data.splitlines():
            if line.startswith("||") and line.endswith("^"):
                host = line[2:-1]
                if allowed(host) and (ADS.match(host) or DELIVERY.match(host) or under(host, NETWORKS)):
                    result.add(host)
    for line in adaway.splitlines():
        fields = line.partition("#")[0].split()
        if len(fields) == 2 and fields[0] == "127.0.0.1":
            host = fields[1]
            if allowed(host) and (ADS.match(host) or DELIVERY.match(host) or under(host, NETWORKS)):
                result.add(host)
    return result


def select(base, detected, delivery, aliases):
    result = set(base)
    if not CRITICAL <= result or not all(valid(h) and not protected(h) for h in result):
        raise ValueError("Missing critical base hosts or unsafe input")
    print(f"Base: {len(result)}")
    for label, batch in [("Reviewed", detected), ("Additional ad serving", delivery)]:
        before = len(result)
        result.update(batch)
        print(f"{label}: {len(result) - before}")
    size = sum(len(h) + 1 for h in result)
    if len(result) > LIMIT or size >= BYTE_LIMIT:
        raise ValueError("Priority list exceeds limit")
    before = len(result)
    # If future feeds exceed the budget, prioritize explicit named bidding
    # and ad serving operations ahead of less informative CNAME aliases.
    def priority(host):
        return (not bool(ADS.match(host) or DELIVERY.match(host)), len(host), host)
    for host in sorted(aliases - result, key=priority):
        if len(result) >= LIMIT or size + len(host) + 1 >= BYTE_LIMIT:
            break
        result.add(host)
        size += len(host) + 1
    print(f"Additional exact CNAME aliases: {len(result) - before}")
    if len(result) < 10_000:
        raise ValueError("Insufficient hosts, check feed format")
    return ("\n".join(sorted(result)) + "\n").encode("ascii")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true")
    mode.add_argument("--update", action="store_true", help="refresh the two expansion feeds only")
    args = parser.parse_args()
    blobs = {}
    for key, url in FEEDS.items():
        if args.update:
            with urllib.request.urlopen(url, timeout=30) as response:
                if response.url != url:
                    raise ValueError("Unexpected redirect")
                blobs[key] = response.read(4_000_001)
        else:
            with gzip.open(HERE / (key + ".txt.gz")) as file:
                blobs[key] = file.read(4_000_001)
        if not 20_000 <= len(blobs[key]) <= 4_000_000:
            raise ValueError("Unexpected snapshot size")
    if (not blobs["adguard"].startswith(b"# Title: AdGuard CNAME disguised ads list")
            or blobs["thirdparty"].count(b"\n||") < 500):
        raise ValueError("Expansion feed format changed")
    lock = "".join(f"{hashlib.sha256(data).hexdigest()}  {key}.txt\n"
                   for key, data in sorted(blobs.items())).encode("ascii")
    if not args.update and (HERE / "expanded.sha256").read_bytes() != lock:
        raise ValueError("Expansion snapshot mismatch")
    for row in (HERE / "sources.sha256").read_text(encoding="ascii").splitlines():
        digest, name = row.split()
        if name not in {"easylist.txt", "adaway.txt"}:
            raise ValueError("Unexpected base snapshot")
        with gzip.open(HERE / (name + ".gz")) as file:
            blob = file.read(4_000_001)
        if hashlib.sha256(blob).hexdigest() != digest:
            raise ValueError("Base snapshot mismatch")
        blobs[name.split(".")[0]] = blob
    reviewed = HERE / "detected.txt"
    inputs = {k: v.decode("utf-8") for k, v in blobs.items()}
    aliases = {h for h in inputs.pop("adguard").splitlines() if allowed(h) and not AMBIGUOUS.match(h)}
    output = select((HERE / "automatic.txt").read_text(encoding="ascii").splitlines(),
                    confirmed(reviewed.read_text(encoding="ascii") if reviewed.exists() else ""),
                    ad_sources(**inputs), aliases)
    if args.check:
        if output != (HERE / "expanded.txt").read_bytes():
            raise SystemExit("expanded.txt differs from its sources")
    else:
        files = {"expanded.txt": output}
        if args.update:
            files.update({k + ".txt.gz": gzip.compress(blobs[k], mtime=0) for k in FEEDS})
            files["expanded.sha256"] = lock
        with TemporaryDirectory(dir=HERE) as tmp:
            for name, data in files.items():
                path = Path(tmp) / name
                path.write_bytes(data)
                path.replace(HERE / name)
    print(f"{output.count(bytes([10]))} exact hosts, {len(output)} bytes")


if __name__ == "__main__":
    main()
