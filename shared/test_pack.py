"""Offline pack checks. Run with python3 -B shared/test_pack.py."""
from pathlib import Path
from tempfile import TemporaryDirectory
import io
import unittest
from unittest.mock import patch

import generate as pack


class PackTests(unittest.TestCase):
    def test_format_and_offline_rebuild(self):
        with patch("sys.argv", ["generate.py", "--check"]), patch("urllib.request.urlopen") as fetch:
            pack.main()
            fetch.assert_not_called()
        raw = (pack.HERE / "automatic.txt").read_bytes()
        self.assertTrue(raw.endswith(b"\n"))
        self.assertNotIn(b"\r", raw)
        self.assertLessEqual(len(raw), 1_000_000)
        hosts = raw.decode("ascii").splitlines()
        self.assertEqual(hosts, sorted(set(hosts)))
        self.assertLessEqual(len(hosts), 20_000)
        self.assertGreaterEqual(len(hosts), 700)
        self.assertTrue(all(pack.valid(h) and not pack.protected(h) for h in hosts))
        self.assertTrue(pack.BASE.issubset(hosts))
        self.assertTrue({"s.nitropay.com", "overwolf-d.openx.net", "ads.pubmatic.com",
                         "pubads.g.doubleclick.net", "fastlane.rubiconproject.com",
                         "imasdk.googleapis.com", "tpc.googlesyndication.com"}.issubset(hosts))
        self.assertFalse({"content.overwolf.com", "www.curseforge.com", "api.curseforge.com",
                          "mrkt.forgecdn.net", "mediafilez.forgecdn.net", "ads.google.com",
                          "ssbsync.smartadserver.com", "www.google-analytics.com",
                          "accounts.doubleclick.net", "update.rubiconproject.com"} & set(hosts))

    def test_contextual_rules_and_non_ad_services(self):
        easylist = """||video-ads.provider.com^
||adserver.partners.net^$third-party
@@||ads.ignored.net^
||adservice.ignored.net^$domain=site.net
||*.partner.net^
||ads.service.com/path^
||auction.testco.net^
||sso.service.com^
||ads.github.com^
||ads.curseforge.com^
||ads.cloudfront.net^
"""
        exact = """127.0.0.1 bidder.auction.testco.net # independently listed
127.0.0.1 auth.auction.testco.net
127.0.0.1 telemetry.auction.testco.net
127.0.0.1 c.ignored.net
127.0.0.1 adserver.testco.net
127.0.0.1 adserver.testco.net
127.0.0.1 static.notauction.testco.net
127.0.0.1 ads.curseforge.com
127.0.0.1 ads.invalid hostsfile
localhost ads.fake.net
"""
        result = set(pack.compile_pack(easylist, exact, "# comment\nserve.sample.net\n"))
        self.assertEqual(result - pack.BASE, {"adserver.testco.net", "bidder.auction.testco.net",
                                               "video-ads.provider.com", "serve.sample.net"})

    def test_malformed_or_protected_supplements(self):
        invalid = ["foo", "ads.service.local", "ads.testco.net.", "ads.123.456", "ads..org",
                   "ads.-service.com", "ads.service-.net", "ads.😀.com", "*.myblog.net",
                   "||ads.blog.com^", "127.0.0.1", "example.com", "ads.site.com #comment",
                   "ads.site.com\talias", "A.b.co", "ads.root.xyz/", "a"*64+".some.net",
                   "cdn.curseforge.com", "api.overwolf.com", "ads.media.forgecdn.net",
                   "login.sample.org", "account.sample.com", "app.sample.com", "api.adobe.local"]
        for name in invalid:
            with self.subTest(name=name), self.assertRaises(ValueError):
                pack.compile_pack("", "", name)

    def test_broken_refresh_preserves_files(self):
        with TemporaryDirectory(dir=pack.HERE) as d:
            out = Path(d) / "automatic.txt"
            out.write_bytes(b"keep\n")
            bad = io.BytesIO(b" " * 150_000)
            bad.url = pack.FEEDS["easylist"]
            with patch.object(pack, "HERE", Path(d)), patch("sys.argv", ["generate.py", "--update"]), \
                    patch("urllib.request.urlopen", return_value=bad), self.assertRaises(ValueError):
                pack.main()
            self.assertEqual(out.read_bytes(), b"keep\n")


if __name__ == "__main__":
    unittest.main()
