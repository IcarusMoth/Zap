"""Build Zap's data-only update ZIP from the four upstream feeds or pinned snapshots."""
import argparse
import gzip
import hashlib
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import urllib.request
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

import expand
import generate
import maximum

HERE = Path(__file__).resolve().parent
SOURCES = (("sources.sha256", generate.FEEDS), ("expanded.sha256", expand.FEEDS))
GENERATORS = ("generate.py", "expand.py", "maximum.py")
# Each row gives the lower and upper host count and exclusive byte limit.
BOUNDS = {
    "automatic.txt": (700, 20_000, 1_000_000),
    "expanded.txt": (10_000, 19_500, 950_000),
    "maximum.txt": (50_000, 100_000, 2_000_000),
    "suffixes.txt": (40_000, 100_000, 2_000_000),
}
ENTRIES = (*BOUNDS, "NOTICE.txt")
UPDATE_ROOTS = set("""
github.com githubusercontent.com githubassets.com github.io github.dev githubapp.com
windowsupdate.com mozilla.org mozilla.com chrome.com ajay.app
""".split())


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def fetch(url):
    if not url.startswith("https://raw.githubusercontent.com/"):
        raise ValueError("Unexpected upstream host")
    with urllib.request.build_opener(NoRedirect).open(url, timeout=30) as response:
        if response.status != 200 or response.url != url:
            raise ValueError("Unexpected upstream response")
        data = response.read(4_000_001)
        length = response.headers.get("Content-Length")
        if not data or len(data) > 4_000_000 or (length is not None and len(data) != int(length)):
            raise ValueError("Incomplete or oversized upstream feed")
        return data


def compile_inputs(work, offline):
    # Run the original generators in a separate directory so refresh failures
    # cannot leave the desktop release with a mixture of old and new snapshots.
    for name in (*GENERATORS, "extra.txt", "detected.txt"):
        shutil.copyfile(HERE / name, work / name)
    for lock, urls in SOURCES:
        if offline:
            for name in (lock, *(key + ".txt.gz" for key in urls)):
                shutil.copyfile(HERE / name, work / name)
            continue
        rows = []
        for key, url in sorted(urls.items()):
            data = fetch(url)
            digest = hashlib.sha256(data).hexdigest()
            print(f"{key} {len(data)} bytes SHA-256 {digest}", flush=True)
            (work / (key + ".txt.gz")).write_bytes(gzip.compress(data, mtime=0))
            rows.append(f"{digest}  {key}.txt\n")
        (work / lock).write_bytes("".join(rows).encode("ascii"))
    for script in GENERATORS:
        subprocess.run([sys.executable, "-B", script], cwd=work, check=True, timeout=120)
    files = {name: (work / name).read_bytes() for name in BOUNDS}
    files["NOTICE.txt"] = (HERE / "NOTICE.txt").read_bytes()
    return files


def checked_hosts(name, data):
    low, high, size = BOUNDS[name]
    if len(data) >= size or not data.endswith(b"\n") or not low <= data.count(b"\n") <= high:
        raise ValueError(f"{name} outside host count or size limits")
    lines = data[:-1].decode("ascii").split("\n")
    hosts = set(lines)
    if lines != sorted(hosts):
        raise ValueError(f"Unsorted or duplicate host in {name}")
    baseline = set((HERE / name).read_text("ascii").splitlines())
    added, removed = len(hosts - baseline), len(baseline - hosts)
    print(f"{name} +{added} -{removed}")
    if removed * 100 > len(baseline) * 15 or (added + removed) * 100 > len(baseline) * 30:
        raise ValueError(f"{name} requires review against the checked-in baseline")
    return hosts


def validate(files):
    if set(files) != set(ENTRIES):
        raise ValueError("Unexpected filter files")
    if sum(map(len, files.values())) > 6_000_000:
        raise ValueError("Uncompressed filters exceed limit")
    notice = files["NOTICE.txt"]
    if not 0 < len(notice) < 65_536 or notice != (HERE / "NOTICE.txt").read_bytes():
        raise ValueError("Missing or unexpected attribution")
    base, expanded, broad, roots = (checked_hosts(name, files[name]) for name in BOUNDS)
    if not (expand.CRITICAL <= base <= expanded and maximum.CRITICAL_ADS <= roots
            and broad == expanded | roots):
        raise ValueError("Critical coverage or filter hierarchy changed")
    if any(generate.protected(h) or h.endswith(".test") or h in UPDATE_ROOTS
           or generate.under(h, UPDATE_ROOTS) for h in broad):
        raise ValueError("Unsafe hostname in feed")
    if not all(maximum.suitable(h) for h in roots):
        raise ValueError("Unsafe suffix in feed")


def build(output, offline=False):
    if output.suffix != ".zip" or output.is_symlink():
        raise ValueError("Choose a .zip output path without a symlink")
    with TemporaryDirectory(prefix="zap-filter-inputs-") as temp:
        files = compile_inputs(Path(temp), offline)
    validate(files)
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output.parent) as temp:
        staged = Path(temp) / "filters.zip"
        with ZipFile(staged, "w", allowZip64=False) as archive:
            for name in ENTRIES:
                # Fixed timestamps, modes and ordering. No source paths or local metadata.
                entry = ZipInfo(name, (1980, 1, 1, 0, 0, 0))
                entry.create_system = 3
                entry.external_attr = 0o100644 << 16
                archive.writestr(entry, files[name], compress_type=ZIP_DEFLATED, compresslevel=9)
        if staged.stat().st_size > 4_000_000:
            raise ValueError("Compressed filters exceed limit")
        with ZipFile(staged) as archive:
            if tuple(archive.namelist()) != ENTRIES or any(
                    archive.read(name) != files[name] for name in ENTRIES):
                raise ValueError("Filter archive verification failed")
        digest = hashlib.sha256(staged.read_bytes()).hexdigest()
        staged.replace(output)
    print(f"{digest}  {output.name}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path, help="Destination .zip for the checked feed")
    parser.add_argument("--offline", action="store_true", help="Use the pinned repository snapshots")
    args = parser.parse_args()
    build(args.output, args.offline)
