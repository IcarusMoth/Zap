"""Inspect a finished Mac installer without installing it or opening any apps."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import plistlib
import subprocess
import sys
from tempfile import TemporaryDirectory
from xml.etree import ElementTree as XML
from zipfile import ZipFile

here = Path(__file__).resolve().parent
project = here.parents[1]
release = project / 'dist'
version = '0.7.0'
minimum = '14.8.9'
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('package', type=Path, nargs='?',
                    default=release / 'Installers' / f'Zap-{version}-macOS-Universal.pkg')
parser.add_argument('--smoke', action='store_true', help='Run packaged helpers with a temporary home')
parser.add_argument('--rosetta', action='store_true', help='Smoke test Intel helpers too, using Rosetta')
options = parser.parse_args()
pkg = options.package.resolve()
if not __debug__:
    raise SystemExit('Run without Python optimization flags to keep all checks enabled.')


def check_product(base):
    domain = plistlib.loads(subprocess.check_output(['installer', '-dominfo', '-plist', '-pkg', pkg]))
    assert domain == [{'Domain': 'CurrentUserHomeDirectory'}], domain
    dist = XML.parse(base / 'Distribution')
    assert set(dist.find('options').get('hostArchitectures').split(',')) == {'arm64', 'x86_64'}
    assert dist.find('.//os-version').get('min') == minimum
    assert {node.get('id') for node in dist.findall('.//must-close/app')} == {'personal.zap.desktop', 'personal.zap.safari'}
    assert {node.text for node in dist.findall('pkg-ref') if node.get('version') == version} == {'#Zap.pkg'}
    assert {f.name for f in base.glob('*.pkg')} == {'Zap.pkg'}
    for page in ('welcome', 'conclusion'):
        path = dist.find(page).get('file')
        assert (base / 'Resources' / path).read_bytes() == (here / 'resources' / path).read_bytes()
    info = XML.parse(base / 'Zap.pkg/PackageInfo')
    assert info.getroot().get('install-location') == '/Applications'
    assert info.getroot().get('identifier') == 'personal.zap.suite'
    assert info.getroot().get('version') == version
    assert not info.findall('.//relocate/bundle')
    assert not (base / 'Zap.pkg/Scripts').exists()
    for group in ('bundle-version', 'upgrade-bundle', 'strict-identifier'):
        assert {b.get('id') for b in info.findall(group+'/bundle')} == {'personal.zap.safari', 'personal.zap.desktop'}
    print('PASS per-user Applications destination, OS minimum, upgrade checks, no scripts')


def check_apps(apps):
    desktop = apps / 'Zap.app'
    safari = apps / 'Zap for Safari.app'
    plugins = safari / 'Contents/PlugIns'
    mode = ['--rosetta'] if options.rosetta else [] if options.smoke else ['--static-only']
    subprocess.run([sys.executable, '-B', here / 'test-universal.py', apps, *mode], check=True)
    rules = plugins / 'ZapRules.appex'
    assert b'Go Authors' in (desktop / 'Contents/Resources/NOTICE.txt').read_bytes()
    with ZipFile(release / 'Zap-Safari.zip') as z:
        for path in safari.rglob('*'):
            if path.is_file() and 'Resources' in path.parts:
                assert z.read(str(path.relative_to(apps))) == path.read_bytes(), path
    count = len(json.loads((rules / 'Contents/Resources/blockerList.json').read_bytes()))
    assert count == 65394
    print('PASS six signed universal executables, four desktop filter packs, both Safari extensions,', count, 'Safari rules')


def check_browsers(setup):
    assert (setup / 'Browser-Setup.html').read_bytes() == (here / 'Browser-Setup.html').read_bytes()
    chrome = setup / 'Add-ons/Chromium'
    firefox = setup / 'Add-ons/Zap-Firefox.xpi'
    assert {p.name for p in setup.iterdir()} == {'Browser-Setup.html', 'Add-ons'}
    assert {p.name for p in chrome.parent.iterdir()} == {'Zap-Firefox.xpi', 'Chromium'}
    assert firefox.read_bytes() == (release / 'Zap-Firefox.xpi').read_bytes()
    with ZipFile(firefox) as ff, ZipFile(release / 'Zap-chromium.zip') as cr:
        assert {str(f.relative_to(chrome)) for f in chrome.rglob('*') if f.is_file()} == set(cr.namelist())
        for name in cr.namelist():
            assert (chrome / name).read_bytes() == cr.read(name), name
        for archive in (ff, cr):
            assert not archive.testzip()
            manifest = json.loads(archive.read('manifest.json'))
            assert manifest['version'] == version and 'nativeMessaging' in manifest['permissions']
            if archive is cr:
                key = base64.b64decode(manifest['key'], validate=True)
                ext_id = hashlib.sha256(key).hexdigest()[:32].translate(str.maketrans('0123456789abcdef','abcdefghijklmnop'))
                assert ext_id == 'ifclpfiecmlbgiiedlnekcppeilhlnaj'
            else:
                assert manifest['browser_specific_settings']['gecko']['id'] == 'companion@zap.desktop'
    print('PASS offline setup guide, Chrome, Edge and Firefox Developer Edition releases and native messaging IDs')


with TemporaryDirectory() as temp:
    base = Path(temp) / 'expanded'
    subprocess.run(['pkgutil', '--expand-full', pkg, base], check=True)
    check_product(base)
    apps = base / 'Zap.pkg/Payload'
    assert {p.name for p in apps.iterdir()} == {'Zap.app', 'Zap for Safari.app', 'Zap Setup'}
    for path in base.rglob('*'):
        assert not path.is_symlink(), path
        if path.is_file():
            assert (str(Path.home()) + '/').encode() not in path.read_bytes(), path
    check_apps(apps)
    check_browsers(apps / 'Zap Setup')
