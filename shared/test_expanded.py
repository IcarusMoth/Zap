"""Offline checks for the expanded and maximum packs."""
import unittest
from unittest.mock import patch
from pathlib import Path
from tempfile import TemporaryDirectory
import io
import hashlib

import expand
import maximum
from generate import HERE, protected, under, valid


class DesktopPackTests(unittest.TestCase):
    def hosts(self, filename, low, high, size):
        raw = (HERE / filename).read_bytes()
        self.assertTrue(raw.endswith(b"\n"))
        self.assertNotIn(b"\r", raw)
        hosts = raw.decode("ascii").splitlines()
        self.assertLess(len(raw), size)
        self.assertEqual(hosts, sorted(set(hosts)))
        self.assertGreaterEqual(len(hosts), low)
        self.assertLessEqual(len(hosts), high)
        self.assertTrue(all(valid(h) and not protected(h) for h in hosts))
        return set(hosts)

    def test_rebuilds_without_network(self):
        with patch("urllib.request.urlopen") as fetch:
            for module in (expand, maximum):
                with patch("sys.argv", [module.__name__, "--check"]):
                    module.main()
            fetch.assert_not_called()
        for row in (HERE / "maximum.sha256").read_text("ascii").splitlines():
            digest, name = row.split()
            self.assertEqual(hashlib.sha256((HERE / name).read_bytes()).hexdigest(), digest)

    def test_exact_names_and_priority(self):
        base = self.hosts("automatic.txt", 700, 20_000, 1_000_000)
        expanded = self.hosts("expanded.txt", 10_000, 19_500, 950_000)
        broad = self.hosts("maximum.txt", 40_000, 100_000, 2_000_000)
        suffixes = self.hosts("suffixes.txt", 40_000, 100_000, 2_000_000)
        self.assertTrue(base <= expanded)
        self.assertTrue(expand.CRITICAL <= base)
        self.assertTrue(maximum.CRITICAL_ADS <= suffixes)
        self.assertEqual(expanded | suffixes, broad)
        reviewed = HERE / "detected.txt"
        if reviewed.exists():
            self.assertTrue(expand.confirmed(reviewed.read_text("ascii")) <= expanded)
        for service in ("adsdk.bing.net", "bidder.criteo.com", "overwolf-d.openx.net",
                        "s.nitropay.com", "prebid.adnxs.com", "imasdk.googleapis.com"):
            self.assertIn(service, expanded)
        for service in ("api.curseforge.com", "mediafilez.forgecdn.net", "content.overwolf.com",
                        "launcher.mojang.com", "download.windowsupdate.com", "accounts.google.com",
                        "raw.githubusercontent.com", "ads.microsoft.com", "ssbsync.smartadserver.com",
                        "store.steampowered.com", "cdn.discordapp.com", "swcdn.apple.com",
                        "www.google-analytics.com", "office.com", "login.live.com"):
            self.assertNotIn(service, broad)
            if service != "ssbsync.smartadserver.com":
                self.assertFalse(under(service, suffixes))

    def test_strict_rules(self):
        context = """||api.distributor.com^$third-party
||ad.delivery.example.org/path^
||*.bad.com^
||ads.github.com^
||ads.windows.com^
||ads.s3.amazonaws.com^
||advert.test.local^
||ads.licensing.net^
||ads.user.photocdn.com^
||download.protectedsite.net^
||ads.testco.org^
||genuineadnetwork.org^
@@||adexception.com^
! Anti-drainer eth phishing
||suspecthost.com^
"""
        self.assertEqual(maximum.suffixes(context, ""), {"ads.testco.org", "genuineadnetwork.org"})
        self.assertEqual(expand.ad_sources("", context, ""), {"ads.testco.org"})
        for value in ("localhost", "a.ads.overwolf.com", "z.licenseco.net", "ads.gitlab.com",
                      "ads.site.net #comment", "*.ads.site.net", "ads.site.net/path", "AD.site.net"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                expand.confirmed(value)

    def test_priority_when_full(self):
        base = expand.CRITICAL | {f"ad{n}.partner.org" for n in range(10_000)}
        with patch.object(expand, "LIMIT", len(base) + 3):
            raw = expand.select(base, {"ad.reviewed.net"}, {"bid.known.net"},
                                {"z.hello.net", "rtb.hello.net"})
        hosts = set(raw.decode("ascii").splitlines())
        self.assertEqual(hosts - base, {"ad.reviewed.net", "bid.known.net", "rtb.hello.net"})

    def test_refresh_rejects_damaged_feed(self):
        with TemporaryDirectory(dir=HERE) as d:
            out = Path(d) / "expanded.txt"
            out.write_bytes(b"preserve\n")
            bad = io.BytesIO(b" " * 30_000)
            bad.url = expand.FEEDS["adguard"]
            with patch.object(expand, "HERE", Path(d)), patch("sys.argv", ["expand", "--update"]), \
                    patch("urllib.request.urlopen", return_value=bad), self.assertRaises(ValueError):
                expand.main()
            self.assertEqual(out.read_bytes(), b"preserve\n")


if __name__ == "__main__":
    unittest.main()
