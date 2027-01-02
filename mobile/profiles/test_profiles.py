"""Check generated profiles. --sing-box adds isolated tests using a trusted CLI."""
import argparse
from urllib.parse import quote
import ipaddress
import json
from pathlib import Path
import socket
import struct
import subprocess
from tempfile import TemporaryDirectory
import time
from unittest.mock import patch
from zipfile import ZipFile

import build


def structure(config, light):
    assert config.keys() == {"log", "dns", "inbounds", "route", "experimental", "http_clients"}
    tag = "zap-light-v1" if light else "zap-maximum-v1"
    name = "Zap-Light" if light else "Zap"
    assert config["experimental"] == {"cache_file": {"enabled": True, "cache_id": tag,
                                                       "store_dns": False, "store_rdrc": False}}
    assert config["http_clients"] == [{"tag": "updates", "domain_resolver": "device"}]
    assert config["route"]["rule_set"] == [{
        "type": "remote", "tag": tag, "format": "binary", "http_client": "updates",
        "url": f"https://github.com/IcarusMoth/Zap/releases/download/zap-ios/{name}.srs",
        "update_interval": "12h"}]
    assert config["log"] == {"disabled": True}
    tun, = config["inbounds"]
    assert set(tun) == {"type", "address", "auto_route", "route_address", "dns_mode", "dns_address"}
    assert set(config["route"]) == {"rules", "rule_set", "default_domain_resolver"}
    assert config["route"]["default_domain_resolver"] == "device"
    assert set(config["dns"]) == {"servers", "rules", "cache_capacity", "final"}
    assert tun["type"] == "tun" and tun["dns_mode"] == "native" and tun["auto_route"]
    routes = [ipaddress.ip_network(r) for r in tun["route_address"]]
    assert [r.version for r in routes] == [4, 6]
    for net, server, addr in zip(routes, tun["dns_address"], tun["address"], strict=True):
        interface = ipaddress.ip_interface(addr)
        assert net.num_addresses == 1 and str(net.network_address) == server
        assert net.network_address in interface.network and interface.ip != net.network_address
        assert not net.network_address.is_global and not interface.ip.is_global
    assert config["route"]["rules"] == [
        {"ip_cidr": tun["route_address"], "port": 53, "action": "hijack-dns"}, {"action": "reject"}]
    assert config["dns"]["servers"] == [{"type": "local", "tag": "device"}]
    assert config["dns"]["final"] == "device"
    allow, deny = config["dns"]["rules"]
    assert allow == {"domain": ["imasdk.googleapis.com", "pubads.g.doubleclick.net"],
                     "action": "route", "server": "device"}
    assert deny == {"rule_set": [tag], "action": "predefined", "rcode": "NXDOMAIN"}
    print("PASS", name, "remote subscription, restricted DNS routes, playback exceptions and cache policy")


def request(sock, host, qtype):
    # All questions and answers stay on loopback. The test upstream is a fixed
    # hosts map, including a positive record for every name that should be blocked.
    labels = b"".join(bytes([len(label)]) + label.encode() for label in host.split("."))
    query = struct.pack(">6H", 1743, 256, 1, 0, 0, 0) + labels + b"\0" + struct.pack(">HH", qtype, 1)
    sock.send(query)
    response = sock.recv(4096)
    ident, flags, questions, answers = struct.unpack_from(">4H", response)
    assert ident == 1743 and (flags & 0x8000) and questions == 1
    return flags & 15, answers


def threat_probe(files, web):
    hosts = set(web["Hosts"])
    baseline = build.domains(files)
    combined = build.domains(files, threats=hosts)
    suffixes = set(baseline["domain_suffix"])
    assert baseline["domain_suffix"] == combined["domain_suffix"]
    assert set(combined["domain"]) == (set(baseline["domain"]) | hosts) - suffixes
    assert build.domains(files, True, hosts) == build.domains(files, True)
    # Pick a name that is new in Maximum. Both it and its child should
    # resolve in Light. DNS answers come only from the local fixture.
    old = set(baseline["domain"]) | set(build.domains(files, True)["domain"]) | set(build.PLAYBACK)
    all_names = old | hosts | suffixes
    for name in web["Hosts"]:
        if name in old or len(name) > 240 or "child." + name in all_names:
            continue
        parts = name.split(".")
        if any(".".join(parts[i:]) in suffixes for i in range(len(parts))):
            continue
        return name
    raise AssertionError("Missing an independent Maximum threat probe")


def runtime(engine, path, config, light, assets, live, threat):
    subprocess.run([engine, "check", "-c", path], check=True, timeout=15)
    checks = {
        "ads.pubmatic.com": True, "adservice.google.com": True,
        "inside.adservice.google.com": False, "sub.openx.net": not light,
        "notopenx.net": False, "pubads.g.doubleclick.net": False,
        "imasdk.googleapis.com": False, "securepubads.g.doubleclick.net": True,
        "news.example.org": False, "apps.apple.com": False,
    }
    if threat:
        checks[threat] = not light
        checks["child." + threat] = False
    # Keep the real update URL for the live test only. Use a local fixture
    # for every DNS question, including the unblocked controls.
    remote, = config["route"]["rule_set"]
    if not live:
        config["route"]["rule_set"] = [{
            "type": "local", "format": "binary", "tag": remote["tag"],
            "path": str((assets / path.with_suffix(".srs").name).resolve(strict=True)),
        }]
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as reserve:
        reserve.bind(("127.0.0.1", 0))
        port = reserve.getsockname()[1]
    config["inbounds"] = [{"type": "direct", "listen": "127.0.0.1", "listen_port": port,
                           "network": "udp", "override_address": build.ENDPOINTS[0],
                           "override_port": 53}]
    config["dns"]["servers"].append({"type": "hosts", "tag": "fixture",
                                       "predefined": {h: ["192.0.2.1", "2001:db8::1"] for h in checks}})
    config["dns"]["final"] = "fixture"
    config["dns"]["rules"][0]["server"] = "fixture"
    temp = path.with_name("loopback.json")
    temp.write_text(json.dumps(config))
    process = subprocess.Popen([engine, "run", "-c", temp], cwd=temp.parent)
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.connect(("127.0.0.1", port))
            sock.settimeout(0.35)
            for _ in range(200 if live else 30):
                if process.poll() is not None:
                    raise RuntimeError("sing-box test process exited")
                try:
                    if request(sock, "news.example.org", 1) == (0, 1):
                        break
                except (ConnectionRefusedError, TimeoutError):
                    time.sleep(0.08)
            else:
                raise RuntimeError("Loopback DNS fixture did not start")
            for name, blocked in checks.items():
                for qtype in (1, 28):
                    result = request(sock, name, qtype)
                    assert result == ((3, 0) if blocked else (0, 1)), (qtype, blocked, result)
    finally:
        process.terminate()
        process.wait(timeout=8)
    print("PASS sing-box check and", 2 * len(checks), "isolated A and AAAA lookups")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sing-box", type=Path)
    parser.add_argument("--assets", type=Path)
    parser.add_argument("--feed", type=Path)
    parser.add_argument("--live", action="store_true", help="Fetch real HTTPS rule sets from GitHub")
    args = parser.parse_args()
    if not __debug__:
        raise SystemExit("Do not disable test assertions")
    if args.sing_box and not args.assets:
        parser.error("--sing-box requires --assets")
    if args.live and not args.sing_box:
        parser.error("--live requires --sing-box and --assets")
    web = threat = None
    if args.feed:
        # A corrupt or unrelated daily archive must never be republished.
        with TemporaryDirectory() as tmp:
            copy = Path(tmp)
            original = (args.feed / "Zap-filters.zip").read_bytes()
            manifest = (args.feed / "Zap-filters.json").read_bytes()
            for bad_name in ("Payload", "Signature", "ZIP"):
                envelope = json.loads(manifest)
                body = original
                if bad_name == "ZIP":
                    body = bytes([body[0] ^ 1]) + body[1:]
                else:
                    envelope[bad_name] = ("A" if envelope[bad_name][0] != "A" else "B") + envelope[bad_name][1:]
                (copy / "Zap-filters.zip").write_bytes(body)
                (copy / "Zap-filters.json").write_text(json.dumps(envelope))
                try:
                    build.verified_feed(copy)
                except ValueError:
                    continue
                raise AssertionError("Accepted tampered " + bad_name)
            (copy / "Zap-web.json").write_bytes(manifest)
            try:
                build.verified_web(copy)
            except ValueError:
                pass
            else:
                raise AssertionError("Accepted ad manifest as browser data")
            for field in ("Payload", "Signature"):
                envelope = json.loads((args.feed / "Zap-web.json").read_bytes())
                envelope[field] = ("A" if envelope[field][0] != "A" else "B") + envelope[field][1:]
                (copy / "Zap-web.json").write_text(json.dumps(envelope))
                try:
                    build.verified_web(copy)
                except ValueError:
                    continue
                raise AssertionError("Accepted tampered web " + field)
        files = build.verified_feed(args.feed)
        web = build.verified_web(args.feed)
        for offset in (11 * 86400, -3601):
            with patch("build.time.time", return_value=web["Published"] + offset):
                try:
                    build.verified_web(args.feed)
                except ValueError:
                    continue
                raise AssertionError("Accepted expired or future browser data")
        threat = threat_probe(files, web)
        print("PASS publisher refused tampering, channel substitution and invalid dates")
    with TemporaryDirectory() as work:
        root = Path(work)
        output = root / "Zap.zip"
        build.build(output, web)
        before = output.read_bytes()
        build.build(output, web)
        assert output.read_bytes() == before
        with ZipFile(output) as archive:
            assert set(archive.namelist()) == {"Zap.json", "Zap-Light.json", "README.md", "NOTICE.txt", "Setup.html"}
            notice = archive.read("NOTICE.txt")
            assert notice.startswith((build.SHARED / "NOTICE.txt").read_bytes())
            if web:
                assert notice.endswith(web["Notice"].encode("utf-8"))
            setup = archive.read("Setup.html").decode()
            if args.assets:
                with ZipFile(args.assets / "Zap-iOS-DNS.zip") as remote_zip:
                    assert set(remote_zip.namelist()) == set(archive.namelist())
                    for item in archive.namelist():
                        assert remote_zip.read(item) == archive.read(item)
                for item in ("Setup.html", "NOTICE.txt"):
                    assert (args.assets / item).read_bytes() == archive.read(item)
            for name in ("Zap.json", "Zap-Light.json"):
                light = name == "Zap-Light.json"
                body = archive.read(name)
                config = json.loads(body)
                structure(config, light)
                url = build.BASE + name
                assert url in setup and "sing-box://import-remote-profile?url=" + quote(url, safe="") in setup
                if args.assets:
                    assert (args.assets / name).read_bytes() == body
                if args.sing_box:
                    path = root / name
                    path.write_bytes(body)
                    runtime(args.sing_box.resolve(), path, config, light, args.assets, args.live, threat)


if __name__ == "__main__":
    main()
