"""Exercise real remote rule-set refresh with local HTTP, DNS fixtures and a disposable cache."""
import argparse
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from pathlib import Path
from queue import Empty, Queue
import socket
import subprocess
from tempfile import TemporaryDirectory
from threading import Thread
import time

import build
from test_profiles import request


class Download(BaseHTTPRequestHandler):
    """Model the release redirect, conditional requests and a broken upstream."""
    def log_message(self, *args):
        pass

    def do_GET(self):
        server = self.server
        if self.path == "/download/" + server.asset:
            self.send_response(302)
            self.send_header("Location", "/assets/" + server.asset)
            self.end_headers()
            return
        if self.path != "/assets/" + server.asset:
            self.send_error(404)
            return
        status, etag, body = server.release
        previous = self.headers.get("If-None-Match")
        if previous and previous == etag:
            status, body = 304, b""
        self.send_response(status)
        if etag:
            self.send_header("ETag", etag)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
        server.events.put((status, etag, previous))


def fetched(server, status, etag, previous):
    end = time.monotonic() + 10
    while time.monotonic() < end:
        try:
            seen = server.events.get(timeout=1)
        except Empty:
            continue
        if seen[:2] == (status, etag):
            assert seen[2] == previous, seen
            return
    raise RuntimeError(f"Missing download for {server.asset} ({status} {etag})")


def replacement(engine, work, host):
    source = work / "replacement.json"
    binary = source.with_suffix(".srs")
    source.write_text(json.dumps({"version": 3, "rules": [
        {"domain": [host, *build.PLAYBACK], "domain_suffix": ["updates.example.org"]}
    ]}))
    subprocess.run([engine, "rule-set", "compile", source, "-o", binary], check=True, timeout=20)
    return binary.read_bytes()


@contextmanager
def isolated(engine, work, config, hosts):
    # Replace the TUN and all platform lookups before starting the engine.
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as reserve:
        reserve.bind(("127.0.0.1", 0))
        port = reserve.getsockname()[1]
    config["inbounds"] = [{"type": "direct", "listen": "127.0.0.1", "listen_port": port,
                           "network": "udp", "override_address": build.ENDPOINTS[0],
                           "override_port": 53}]
    config["dns"]["servers"] = [{"type": "hosts", "tag": "device",
                                 "predefined": {h: ["192.0.2.1", "2001:db8::1"] for h in hosts}}]
    path = work / "fixture.json"
    path.write_text(json.dumps(config))
    process = subprocess.Popen([engine, "run", "-c", path], cwd=work)
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.connect(("127.0.0.1", port))
            sock.settimeout(0.5)
            for _ in range(40):
                if process.poll() is not None:
                    raise RuntimeError("sing-box exited before answering DNS")
                try:
                    if request(sock, "news.example.org", 1) == (0, 1):
                        break
                except (ConnectionRefusedError, TimeoutError):
                    time.sleep(0.08)
            else:
                raise RuntimeError("Loopback DNS fixture did not start")
            yield sock
    finally:
        process.terminate()
        try:
            process.wait(timeout=6)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
            raise


def answers(sock, checks):
    for host, blocked in checks.items():
        for qtype in (1, 28):
            actual = request(sock, host, qtype)
            assert actual == ((3, 0) if blocked else (0, 1)), (host, qtype, actual)


def exercise(engine, work, server, assets, light):
    name = "Zap-Light" if light else "Zap"
    config = json.loads((assets / (name + ".json")).read_bytes())
    assert config == build.profile(light=light)
    remote, = config["route"]["rule_set"]
    assert remote["type"] == "remote" and remote["format"] == "binary"
    assert remote["update_interval"] == "12h" and remote["http_client"] == "updates"
    assert config["experimental"]["cache_file"]["enabled"]
    server.asset = name + ".srs"
    assert remote["url"].endswith("/" + server.asset)
    remote["url"] = f"http://127.0.0.1:{server.server_port}/download/{server.asset}"
    remote["update_interval"] = "1s"
    config["experimental"]["cache_file"]["path"] = str(work / "shared.db")
    server.events = Queue()
    server.release = (200, '"first"', (assets / server.asset).read_bytes())
    host = "light.example.org" if light else "maximum.example.org"
    updated = replacement(engine, work, host)
    before = dict.fromkeys(["news.example.org", "maximum.example.org", "light.example.org",
                            "ad.updates.example.org", "notupdates.example.org", *build.PLAYBACK], False)
    before.update({"ads.pubmatic.com": True, "sub.openx.net": not light})
    after = dict.fromkeys(before, False)
    after.update({host: True, "ad.updates.example.org": True})
    with isolated(engine, work, config, before) as sock:
        fetched(server, 200, '"first"', None)
        answers(sock, before)
        fetched(server, 304, '"first"', '"first"')
        answers(sock, before)
        server.release = (200, '"next"', updated)
        fetched(server, 200, '"next"', '"first"')
        # HTTP delivery precedes rule parsing and activation.
        for _ in range(60):
            if request(sock, host, 1) == (3, 0):
                break
            time.sleep(0.05)
        answers(sock, after)
        server.release = (200, '"broken"', b"invalid SRS")
        fetched(server, 200, '"broken"', '"next"')
        server.release = (503, None, b"service unavailable")
        fetched(server, 503, None, '"next"')
        answers(sock, after)
        server.release = (200, '"next"', updated)
        fetched(server, 304, '"next"', '"next"')
        answers(sock, after)
    print("PASS", name, "redirect, ETag, live additions and removals, malformed data and outage")
    return name, config, after


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sing-box", type=Path, required=True)
    parser.add_argument("--assets", type=Path, required=True)
    args = parser.parse_args()
    if not __debug__:
        raise SystemExit("Do not disable test assertions")
    engine = args.sing_box.resolve(strict=True)
    with TemporaryDirectory() as folder:
        work = Path(folder)
        with HTTPServer(("127.0.0.1", 0), Download) as server:
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                cases = [exercise(engine, work, server, args.assets, light) for light in (False, True)]
            finally:
                server.shutdown()
                thread.join()
        # Both profiles shared one file. With HTTP unavailable each must restore
        # its own updated list, including removals, without another download.
        for name, config, expected in cases:
            with isolated(engine, work, config, expected) as sock:
                answers(sock, expected)
            print("PASS", name, "offline restart with independent cached rules")


if __name__ == "__main__":
    main()
