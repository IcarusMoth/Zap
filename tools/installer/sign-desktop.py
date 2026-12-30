"""Sign a staged desktop release offline or verify its pinned Mac identity."""
import argparse
import hashlib
import os
from pathlib import Path
import plistlib
import re
import subprocess
import tempfile

root = Path(__file__).resolve().parents[2]
pin = re.search(r'static let releaseSigner = "([0-9a-f]{40})"', (root/'mac/RouteProtocol.swift').read_text())[1]
# Official apple-codesign 0.29.0 macos-universal executable, not the archive.
tool_sha = '75ef370d4de9fc99d8b26a168bed9c256da8364d8b9fdb2be762ab42fc6a9978'
identifier = 'personal.zap.desktop'
helpers = {'ZapDNS': 'personal.zap.resolver', 'ZapRoute': 'personal.zap.routing'}


def require(ok, why):
    if not ok:
        raise SystemExit(why)


def rule(name):
    return f'identifier "{name}" and certificate leaf = H"{pin}"'


def verify(app):
    for path, name in [(app, identifier)] + [(app/'Contents/MacOS'/k, v) for k, v in helpers.items()]:
        subprocess.run(['/usr/bin/codesign', '--verify', '--all-architectures', '--strict', '--deep',
                        '-R=' + rule(name), path], check=True)
        binary = app/'Contents/MacOS/Zap' if path == app else path
        for arch in subprocess.check_output(['/usr/bin/lipo', binary, '-archs'], text=True).split():
            details = subprocess.check_output(['/usr/bin/codesign', '-d', '--architecture', arch,
                                               '--verbose=3', '-r-', path], stderr=subprocess.STDOUT, text=True)
            require('(runtime)' in details, 'Missing hardened runtime')
            if path == app:
                require('designated => ' + rule(name) in details.splitlines(), 'Desktop identity changed')
    print('Verified the release signer, identifiers, hardened runtime and desktop requirements.')


def sign(app):
    folder = Path(os.environ['ZAP_MAC_SIGNING_DIR']).absolute()
    tool = Path(os.environ['ZAP_RCODESIGN']).resolve()
    require(hashlib.sha256(tool.read_bytes()).hexdigest() == tool_sha, 'Unexpected signing tool')
    require(folder.resolve() == folder and root not in folder.parents and folder != root and
            folder.stat().st_uid == os.getuid() and not folder.stat().st_mode & 0o077,
            'Use a private signing folder outside the checkout')
    key, cert = folder/'desktop-key.pem', folder/'desktop-cert.pem'
    for path in (key, cert):
        require(path.is_file() and not path.is_symlink() and path.stat().st_nlink == 1 and
                path.stat().st_uid == os.getuid() and not path.stat().st_mode & 0o077,
                'Signing files must be private and owned by the publishing user')
    # Apple uses the SHA-1 fingerprint of the leaf in requirement syntax.
    der = subprocess.check_output(['/usr/bin/openssl', 'x509', '-in', cert, '-outform', 'der'])
    require(hashlib.sha1(der).hexdigest() == pin, 'Release certificate does not match the Zap pin')
    require(not any(p.is_symlink() for p in app.rglob('*')), 'Unexpected link in staged Zap')
    require({p.name for p in (app/'Contents/MacOS').iterdir()} == {'Zap', *helpers}, 'Unexpected executable')
    with tempfile.TemporaryDirectory() as tmp:
        blob = Path(tmp)/'desktop.req'
        subprocess.run(['/usr/bin/csreq', '-r', '=' + rule(identifier), '-b', blob], check=True)
        args = [tool, '-C', '/dev/null', 'sign', '--timestamp-url', 'none', '--pem-file', cert,
                '--pem-file', '/dev/stdin', '--code-requirements-file', blob, '--code-signature-flags', 'runtime']
        for binary, name in helpers.items():
            scope = 'Contents/MacOS/' + binary + ':'
            args += ['--binary-identifier', scope + name, '--code-signature-flags', scope + 'runtime']
        # Pipe PKCS#8 directly to the offline signer. No key files in build output.
        with subprocess.Popen(['/usr/bin/openssl', 'pkcs8', '-topk8', '-nocrypt', '-in', key],
                              stdout=subprocess.PIPE) as convert:
            subprocess.run([*args, app], stdin=convert.stdout, check=True,
                           env={'PATH': '/usr/bin:/bin', 'HOME': tmp, 'LC_ALL': 'C'})
            require(convert.wait() == 0, 'Failed to load desktop signing key')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--sign', action='store_true')
    parser.add_argument('app', type=Path)
    opts = parser.parse_args()
    target = opts.app.resolve()
    require(target.name == 'Zap.app' and
            plistlib.loads((target/'Contents/Info.plist').read_bytes())['CFBundleIdentifier'] == identifier,
            'Expected a Zap desktop app')
    if opts.sign:
        require((root/'.build') in target.parents, 'Only sign staged builds')
        sign(target)
    verify(target)
