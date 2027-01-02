"""Verify the staged Mac payload. No GUI, network access or user state required."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import plistlib
import re
import struct
import subprocess
import tempfile

root = Path(__file__).resolve().parents[2]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('applications', type=Path, nargs='?',
                    default=root / '.build/installer/mac/Applications')
parser.add_argument('--rosetta', action='store_true',
                    help='Also run the Intel worker on Apple silicon with Rosetta installed')
parser.add_argument('--static-only', action='store_true', help='Skip launching both helper executables')
options = parser.parse_args()
if not __debug__:
    raise SystemExit('Run without Python optimization flags to keep all checks enabled.')
apps = options.applications.resolve()
desktop = apps / 'Zap.app'
safari = apps / 'Zap for Safari.app'
extensions = safari / 'Contents/PlugIns'
rules = extensions / 'ZapRules.appex'
youtube = extensions / 'ZapYouTube.appex'
worker = desktop / 'Contents/MacOS/ZapDNS'
route = desktop / 'Contents/MacOS/ZapRoute'
architectures = ('arm64', 'x86_64')

def plist(bundle):
    return plistlib.loads((bundle / 'Contents/Info.plist').read_bytes())

binaries = {route:'routing', worker:'resolver'}
for bundle, suffix in ((desktop,'desktop'), (safari,'safari'), (rules,'safari.rules'), (youtube,'safari.youtube')):
    info = plist(bundle)
    assert info['CFBundleShortVersionString'] == '0.8.3'
    assert info['CFBundleIdentifier'] == 'personal.zap.' + suffix
    assert info['LSMinimumSystemVersion'] == '14.8.9'
    subprocess.run(['codesign', '--verify', '--all-architectures', '--deep', '--strict', bundle], check=True)
    executable = bundle / 'Contents/MacOS' / info['CFBundleExecutable']
    assert os.access(executable, os.X_OK)
    binaries[executable] = suffix
    for arch in architectures:
        command = ['codesign', '-d', '--architecture', arch]
        if bundle == desktop:
            report = subprocess.check_output(command + ['-vvv', bundle], stderr=subprocess.STDOUT, text=True)
            assert 'Identifier=personal.zap.desktop\n' in report
            assert re.search(r'^CDHash=[0-9a-f]{40}$', report, re.M), report
        else:
            entitlement = subprocess.check_output(command + ['--entitlements', '-', '--xml', bundle],
                                                  stderr=subprocess.DEVNULL)
            expected = {'com.apple.security.app-sandbox': True}
            if bundle in (rules, youtube):
                read = ['safari-rules.json'] if bundle == rules else ['sponsor-mode.txt', 'playback-enabled.txt', 'browser-web.json']
                expected['com.apple.security.temporary-exception.files.home-relative-path.read-only'] = [
                    '/Library/Application Support/Zap/' + leaf for leaf in read]
                if bundle == youtube:
                    expected['com.apple.security.temporary-exception.files.home-relative-path.read-write'] = [
                        '/Library/Application Support/Zap/playback-until.txt']
            assert plistlib.loads(entitlement) == expected

assert 0 < route.stat().st_size <= 2_000_000
assert {p for p in apps.rglob('*') if p.is_file() and p.stat().st_mode & 0o111} == binaries.keys()
for binary, identifier in binaries.items():
    assert set(subprocess.check_output(['lipo', binary, '-archs'], text=True).split()) == set(architectures)
    subprocess.run(['codesign', '--verify', '--all-architectures', '--strict',
                    f'-R=identifier "personal.zap.{identifier}"', binary], check=True)
for name, label in (('maximum','Maximum'), ('suffixes','Suffix'),
                    ('expanded','Filter'), ('automatic','Standard')):
    data = (desktop / 'Contents/Resources' / (name + '.txt')).read_bytes()
    assert data == (root / 'shared' / (name + '.txt')).read_bytes()
    assert plist(desktop)['Zap' + label + 'SHA256'] == hashlib.sha256(data).hexdigest()
print('Universal binaries, code signatures, entitlements, desktop helper and filter checks passed.')

def exercise_bridge(architecture):
    # A launch outside the enrolled launchd job must terminate before any routing changes.
    rejected = subprocess.run(['/usr/bin/arch', '-' + architecture, route], timeout=20)
    assert rejected.returncode == 64
    with tempfile.TemporaryDirectory(prefix='zap-bridge-') as isolated:
        def message(args, edits):
            raw = json.dumps({'v': 1, 'edits': edits}).encode()
            response = subprocess.check_output(
                ['/usr/bin/arch', '-' + architecture, worker, *args],
                input=struct.pack('<I', len(raw)) + raw, timeout=20,
                env={**os.environ, 'HOME': isolated})
            assert struct.unpack('<I', response[:4])[0] == len(response) - 4
            result = json.loads(response[4:])
            assert result['ok']
            return result

        slot = 'block\tpublisher.org\thttps\tadverts.publisher.org\timage\t'
        style = 'hide\tpublisher.org\tdiv#advertisement > img.small'
        chrome = ['chrome-extension://ifclpfiecmlbgiiedlnekcppeilhlnaj/']
        firefox = [str(Path(isolated) / 'com.zap.desktop.json'), 'companion@zap.desktop']
        assert message(chrome, [slot])['blocked'] == ['adverts.publisher.org']
        assert set(message(firefox, [style])['rows']) == {slot, style}
        assert set(message(chrome, [])['rows']) == {slot, style}
        assert (Path(isolated) / 'Library/Application Support/Zap/browser-rules.json').is_file()
    print(f'{architecture} worker passed an isolated Chromium and Firefox native messaging round trip.')

if not options.static_only:
    exercise_bridge(platform.machine())
if not options.static_only and options.rosetta and platform.machine() == 'arm64':
    exercise_bridge('x86_64')
