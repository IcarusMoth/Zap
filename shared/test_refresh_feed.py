"""Offline checks for the GitHub filter publisher input."""
import gzip
import io
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from zipfile import ZipFile

import refresh_feed as feed


def with_hosts(data, *new):
    return b"".join(h + b"\n" for h in sorted(data.splitlines() + list(new)))


class RefreshTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.files = {name: (feed.HERE / name).read_bytes() for name in feed.ENTRIES}

    def test_reproducible_archive_from_snapshots_and_mock_public_sources(self):
        sources = {url: (feed.HERE / (name + ".txt.gz")).read_bytes()
                   for _, urls in feed.SOURCES for name, url in urls.items()}
        with TemporaryDirectory() as temp:
            output = Path(temp) / "filters.zip"
            with patch.object(feed, "fetch", side_effect=AssertionError("Network in offline mode")):
                feed.build(output, offline=True)
            first = output.read_bytes()
            with ZipFile(output) as archive:
                self.assertEqual(tuple(archive.namelist()), feed.ENTRIES)
                for entry in archive.infolist():
                    self.assertEqual(archive.read(entry), self.files[entry.filename])
                    self.assertEqual(entry.external_attr >> 16, 0o100644)
                    self.assertEqual(entry.date_time, (1980, 1, 1, 0, 0, 0))
                    self.assertFalse(entry.extra or entry.comment)
            with patch.object(feed, "fetch", side_effect=lambda url: gzip.decompress(sources[url])) as fetch:
                feed.build(output)
            self.assertCountEqual([call.args[0] for call in fetch.call_args_list], list(sources))
            self.assertEqual(first, output.read_bytes())

    def test_download_checks(self):
        url = feed.generate.FEEDS["easylist"]
        for status, destination, data, length in (
                (404, url, b"missing", 7), (200, "http://example.org/", b"redirect", 8),
                (200, url, b"short", 20), (200, url, b"a" * 4_000_001, 4_000_001)):
            response = io.BytesIO(data)
            response.status, response.url = status, destination
            response.headers = {"Content-Length": str(length)}
            with patch("urllib.request.build_opener") as opener, self.assertRaises(ValueError):
                opener.return_value.open.return_value = response
                feed.fetch(url)
        with self.assertRaises(ValueError):
            feed.fetch("https://raw.githubusercontent.com.example.net/list")

    def test_publication_invariants(self):
        files = self.files
        base = files["automatic.txt"]
        broad = files["maximum.txt"]
        for changes in (
                {"browser-rules.json": b"[]"}, {"NOTICE.txt": b""},
                {"automatic.txt": base.rstrip()}, {"automatic.txt": base + base.splitlines(True)[-1]},
                {"automatic.txt": b"".join(base.splitlines(True)[200:])},
                {"maximum.txt": with_hosts(broad, b"notinotherpacks.com")},
                {"maximum.txt": broad + b"z" * 2_000_000},
                {"automatic.txt": base.replace(b"imasdk.googleapis.com\n", b"")}):
            with self.subTest(fields=list(changes)), self.assertRaises(ValueError):
                feed.validate({**files, **changes})

    def test_protected_domains_and_invalid_names(self):
        for host in (b"api.github.com", b"release-assets.githubusercontent.com", b"githubassets.com",
                     b"downloads.windowsupdate.com", b"localhost", b"*.com", b"http://fake.com"):
            with self.subTest(host=host), self.assertRaisesRegex(ValueError, "Unsafe hostname"):
                feed.validate({**self.files, **{
                    name: with_hosts(self.files[name], host) for name in ("expanded.txt", "maximum.txt")}})

    def test_prior_artifact_survives_failure(self):
        with TemporaryDirectory() as temp:
            path = Path(temp) / "filters.zip"
            path.write_bytes(b"previous")
            with patch.object(feed, "fetch", side_effect=TimeoutError), self.assertRaises(TimeoutError):
                feed.build(path)
            with patch.object(feed, "compile_inputs", return_value={}), self.assertRaises(ValueError):
                feed.build(path)
            with patch.object(feed, "compile_inputs", return_value=self.files), \
                    patch.object(feed, "validate"), patch.object(ZipFile, "writestr", side_effect=OSError), \
                    self.assertRaises(OSError):
                feed.build(path)
            self.assertEqual(path.read_bytes(), b"previous")
            self.assertEqual(list(path.parent.iterdir()), [path])


if __name__ == "__main__":
    unittest.main()
