"""Offline checks for the signed, zipaligned APK built by ../build.sh."""
import base64
import hashlib
import os
from pathlib import Path
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
import zipfile


ROOT = Path(__file__).resolve().parents[3]
ANDROID = ROOT / "mobile/android"
ATTR = "{http://schemas.android.com/apk/res/android}"


def require(check, message):
    if not check:
        raise SystemExit(message)


def version():
    manifest = ET.parse(ANDROID / "AndroidManifest.xml").getroot()
    name = manifest.get(ATTR + "versionName", "")
    code = manifest.get(ATTR + "versionCode", "")
    require(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", name) and code.isdecimal()
            and 2 <= int(code) <= 2_100_000_000, "Invalid Android release version")
    return name, code


def release_pin():
    pin = (ANDROID / "release-cert.sha256").read_text(encoding="ascii").strip().lower()
    require(re.fullmatch(r"[0-9a-f]{64}", pin), "Invalid Android release certificate pin")
    return pin


def check_key():
    # Reject an unrelated or disposable signer before compiling or using its private key.
    key = Path(os.environ["ZAP_ANDROID_KEYSTORE"])
    password = Path(os.environ["ZAP_ANDROID_PASSWORD_FILE"])
    for path in (key, password):
        require(path.is_absolute() and path.is_file() and path.stat().st_size > 0,
                "Release signing requires full paths to a keystore and password file")
        require(path.stat().st_uid == os.getuid() and path.stat().st_mode & 0o077 == 0,
                "Release signing files must be owner-only (chmod 600)")
    cert = subprocess.run(["keytool", "-exportcert", "-alias", "zap", "-keystore", str(key),
                           "-storepass:file", str(password)], stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, check=True).stdout
    require(hashlib.sha256(cert).hexdigest() == release_pin(), "Wrong Android release certificate")


def check_signer(apk, signers, name):
    report = signers.read_text(encoding="utf-8")
    fingerprints = re.findall(r"^Signer #\d+ certificate SHA-256 digest: ([0-9a-f]{64})$", report, re.M)
    require(len(fingerprints) == 1 and "Verified using v3 scheme (APK Signature Scheme v3): true" in report,
            "Expected one verified Android v3 signature")
    if apk.name == "Zap-Android.apk":
        require(fingerprints[0] == release_pin() and "Signer #1 certificate DN: CN=Zap Android" in report.splitlines(),
                "APK signed by an unexpected release certificate")
    else:
        require(apk.name == f"Zap-Android-{name}-preview.apk"
                and "Signer #1 certificate DN: CN=Zap Mobile Preview" in report.splitlines(),
                "Unexpected preview filename or signing certificate")


def check_manifest():
    app = ET.parse(ANDROID / "AndroidManifest.xml").getroot().find("application")
    require(app.get(ATTR + "allowBackup") == app.get(ATTR + "usesCleartextTraffic") == "false",
            "Disable backups and plaintext traffic")
    for cls in (".AndroidInstaller", ".UpdateReceiver"):
        require(any(node.get(ATTR + "name") == cls and node.get(ATTR + "exported") == "false"
                    for node in app.findall("receiver")), "Missing private receiver " + cls)
    require(any(node.get(ATTR + "name") == ".UpdateJob"
                and node.get(ATTR + "permission") == "android.permission.BIND_JOB_SERVICE"
                for node in app.findall("service")), "Missing protected update job")


def verify(apk, badging, signers):
    name, code = version()
    check_signer(apk, signers, name)
    check_manifest()
    report = badging.read_text(encoding="utf-8")
    require(f"package: name='app.zap.mobile' versionCode='{code}' versionName='{name}'" in report,
            "Unexpected package identity or version")
    require("minSdkVersion:'33'" in report and "targetSdkVersion:'36'" in report,
            "Unexpected minimum or target Android API")
    require("launchable-activity: name='app.zap.mobile.MainActivity'" in report
            and "application-label:'Zap'" in report and "application-debuggable" not in report,
            "Debug build or missing Zap launcher")
    expected = {"INTERNET", "ACCESS_NETWORK_STATE", "FOREGROUND_SERVICE",
                "FOREGROUND_SERVICE_SYSTEM_EXEMPTED", "POST_NOTIFICATIONS", "RECEIVE_BOOT_COMPLETED",
                "REQUEST_INSTALL_PACKAGES", "UPDATE_PACKAGES_WITHOUT_USER_ACTION"}
    permissions = set(re.findall(r"^uses-permission[^:]*: name='([^']+)'", report, re.M))
    require(permissions == {"android.permission." + item for item in expected},
            "Unexpected Android permission set")

    assets = {"assets/" + item for item in ("NOTICE.txt", "maximum.txt", "suffixes.txt")}
    allowed = assets | {"AndroidManifest.xml", "classes.dex", "resources.arsc",
                        "res/drawable/icon.xml", "res/drawable/bolt.xml"}
    signatures = {"META-INF/MANIFEST.MF", "META-INF/ZAP.SF", "META-INF/ZAP.RSA"}
    with zipfile.ZipFile(apk) as package:
        files = set(package.namelist())
        require(len(files) == len(package.namelist()) and files - signatures == allowed, "Unexpected APK layout")
        require(package.testzip() is None, "APK entry integrity check failed")
        for asset in assets:
            data = (ROOT / "shared" / Path(asset).name).read_bytes()
            if asset.endswith("/NOTICE.txt"):
                license = package.read(asset)[len(data):]
                require(hashlib.sha256(license).hexdigest() ==
                        "89e61e44dcdd5bf128446fcdb8b2adf41d597d5c5a3de25e91c0b682af710ed8",
                        "Unexpected signature verification library notice")
                data += license
            require(package.read(asset) == data, "Packaged filter or attribution mismatch")
        manifest = package.read("AndroidManifest.xml")
        for text in (".ShareActivity", "android.intent.action.SEND", ".ZapVpn", "android.permission.BIND_VPN_SERVICE",
                     "android.net.VpnService.SUPPORTS_ALWAYS_ON", ".AndroidInstaller", ".UpdateReceiver",
                     ".UpdateJob", "android.permission.BIND_JOB_SERVICE"):
            require(text.encode("utf-16le") in manifest or text.encode("utf-8") in manifest,
                    "Missing service or receiver declaration " + text)
        dex = package.read("classes.dex")
        require(dex.startswith(b"dex\n"), "Missing bytecode")
        for cls in ("MainActivity", "ShareActivity", "CleanLink", "ZapVpn", "DomainRules", "DnsPacket", "FilterFeed", "WebFeed", "RulesStore",
                    "AppFeed", "AndroidInstaller", "UpdateReceiver", "UpdateJob"):
            require(("Lapp/zap/mobile/" + cls + ";").encode() in dex, "Missing class " + cls)
        # Both release channels share their respective public verification keys with desktop.
        keys = (ROOT / "dns/release_keys.go").read_text(encoding="utf-8")
        for channel, cls in (("app", "AppFeed"), ("filters", "FilterFeed")):
            raw, = re.findall(r'^const ' + channel + r'PublicKey = "([0-9a-f]{64})"$', keys, re.M)
            key = base64.b64encode(bytes.fromhex("302a300506032b6570032100" + raw))
            source = (ANDROID / "src/app/zap/mobile" / (cls + ".java")).read_bytes()
            require(key in source and key in dex, "Missing pinned key for " + cls)
        for item in files:
            data = package.read(item).replace(b"\0", b"")
            for token in (b"/Users/", b"/home/", b"/private/var/folders/", b"\\Users\\", b"ZAP_ANDROID_KEYSTORE"):
                require(token not in data, "Local build path in APK")
            require(not re.search(rb"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----", data), "Private key in APK")
    print(f"PASS Android {name} ({code}), API 33–36, launcher, VPN, updates, permissions, files, filters and signing keys")


if __name__ == "__main__":
    if sys.argv[1:] == ["--version"]:
        print(version()[0])
    elif sys.argv[1:] == ["--check-key"]:
        check_key()
    elif len(sys.argv) == 4:
        verify(*map(Path, sys.argv[1:]))
    else:
        raise SystemExit("Usage: package.py APK AAPT2_BADGING APKSIGNER_REPORT")
