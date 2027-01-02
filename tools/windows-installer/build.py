#!/usr/bin/env python3
"""Build a self-contained per-user Windows setup. Verify the actual NSIS contents."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import tempfile
import zlib
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
DIST = ROOT / 'dist'
VERSION = '0.8.3'
OUT = DIST / 'Installers' / f'Zap-{VERSION}-Windows-x64-Setup.exe'
ARCHIVES = ['Zap-Windows-x64.zip', 'Zap-chromium.zip', 'Zap-Firefox.xpi']


def require(ok, what):
    if not ok:
        raise SystemExit(what)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def pe_machine(data):
    require(data[:2] == b'MZ', 'Missing MZ header')
    pos = struct.unpack_from('<I', data, 60)[0]
    require(data[pos:pos + 4] == b'PE\0\0', 'Missing PE header')
    return struct.unpack_from('<H', data, pos + 4)[0]


def installed_readme(data):
    text = data.decode().split('## Offline Windows smoke test')[0].rstrip()
    text = re.sub(r'Run \*\*Zap.exe\*\*.*?development build\.',
                  'Open **Zap** from Start on Windows 10 or 11 x64. This personal build is unsigned. '
                  'Use **Zap Browser Setup** and **Zap Add-ons** in Start to enable extensions.', text)
    text = re.sub(r'Turn off both before moving.*?before uninstalling\.',
                  'Before uninstalling, turn off both features. Uninstall Zap from Windows Settings '
                  'and approve DNS task removal if prompted.', text)
    text = text.replace('Launch Zap from its permanent folder after extracting all three applications.',
                        'Keep Zap and its companions together in the installed folder.')
    text = re.sub(r'Quit Zap and run .*?restores registration\.',
                  'Remove the extensions in each browser and quit Zap. The uninstaller removes '
                  'the matching native host registrations. Local preference and rule data remain.', text)
    require('extracted' not in text and 'extracting' not in text, 'Review installed README wording')
    return (text + '\n').encode()


def payload():
    sums = {name: checksum for checksum, name in
            (line.split() for line in (DIST / 'SHA256SUMS.txt').read_text().splitlines())}
    for name in ARCHIVES:
        require(digest((DIST / name).read_bytes()) == sums.get(name), 'Unverified input ' + name)
    with ZipFile(DIST / ARCHIVES[0]) as z:
        files = {name: z.read(name) for name in z.namelist()}
        require(len(z.namelist()) == 6 and files.keys() ==
                {'Zap.exe', 'ZapDNSManager.exe', 'ZapDNS.exe', 'README.md', 'DNS-README.md', 'NOTICE.txt'},
                'Unexpected Windows archive contents')
    for name, data in files.items():
        if name.endswith('.exe'):
            require(pe_machine(data) == 0x8664, name + ' must be x64')
    require(VERSION.encode('utf-16le') in files['Zap.exe'], 'Windows app version mismatch')
    pin = digest(files['ZapDNSManager.exe'])
    require(pin.encode() in files['Zap.exe'] and pin == (ROOT / 'windows/manager.sha256').read_text().strip(),
            'Wrong manager pin')
    require(digest(files['ZapDNS.exe']).encode() in files['ZapDNSManager.exe'], 'Wrong DNS worker pin')
    require(digest(files['ZapDNS.exe']).encode() in files['Zap.exe'], 'Wrong update worker pin')
    files['README.md'] = installed_readme(files['README.md'])
    files['Browser-Setup.html'] = (ROOT / 'tools/installer/Browser-Setup.html').read_bytes()
    require(rb'%LOCALAPPDATA%\Programs\Zap\Add-ons\Chromium' in files['Browser-Setup.html'],
            'Browser setup path mismatch')
    files['Add-ons/Zap-Firefox.xpi'] = (DIST / ARCHIVES[2]).read_bytes()
    with ZipFile(DIST / ARCHIVES[2]) as z:
        m = json.loads(z.read('manifest.json'))
        require(m['version'] == VERSION and m['browser_specific_settings']['gecko']['id'] ==
                'companion@zap.desktop' and z.testzip() is None, 'Firefox add-on mismatch')
    with ZipFile(DIST / ARCHIVES[1]) as z:
        m = json.loads(z.read('manifest.json'))
        extid = digest(base64.b64decode(m['key']))[:32].translate(
            str.maketrans('0123456789abcdef', 'abcdefghijklmnop'))
        require(m['version'] == VERSION and extid == 'ifclpfiecmlbgiiedlnekcppeilhlnaj',
                'Chromium add-on mismatch')
        names = z.namelist()
        require(len(names) == len(set(n.lower() for n in names)), 'Duplicate archive member')
        for name in names:
            require(re.fullmatch(r'(?:icons/)?[A-Za-z0-9_-]+\.[a-z0-9]+', name), 'Unexpected member ' + name)
            files['Add-ons/Chromium/' + name] = z.read(name)
    for name, data in files.items():
        require(str(Path.home()).encode() not in data, 'Found local home path in ' + name)
    return files


def runtime_notices():
    require(os.environ.get('MINGW_BIN'), 'Set MINGW_BIN to the LLVM-MinGW bin directory')
    llvm = Path(os.environ['MINGW_BIN']).resolve().parent
    mingw = llvm / 'x86_64-w64-mingw32/share/mingw32'
    go = Path(subprocess.check_output(['go', 'env', 'GOROOT'], text=True).strip())
    sources = [('Go', go / 'LICENSE' if (go / 'LICENSE').exists() else go.parent / 'LICENSE'),
               ('LLVM', llvm / 'LICENSE.TXT'),
               ('MinGW-w64', mingw / 'COPYING.MinGW-w64-runtime.txt'),
               ('winpthreads', mingw / 'COPYING.winpthreads.txt')]
    return b'\n'.join((name + '\n\n').encode() + f.read_bytes() for name, f in sources)


def wizard_bitmap(path):
    # Render the desktop bolt vector in windows/icon.cpp on the setup sidebar.
    w, h = 164, 314
    vertices = [(.566, .136), (.222, .562), (.465, .562), (.387, .869),
                (.783, .439), (.531, .439), (.633, .136)]
    def inside(x, y):
        hit = False
        a, b = vertices[-1]
        for c, d in vertices:
            if (b > y) != (d > y) and x < a + (c-a)*(y-b)/(d-b):
                hit = not hit
            a, b = c, d
        return hit
    pixels = bytearray()
    for row in reversed(range(h)):
        for x in range(w):
            y = row - (h-w)//2
            coverage = (sum(inside((x+(i+.5)/4)/w, (y+(j+.5)/4)/w) for i in range(4)
                            for j in range(4)) if 0 <= y < w else 0)
            shade = 17 + round(13*(1-row/h)**2)
            value = round(shade + coverage*(246-shade)/16)
            pixels.extend((value + 1, value, value))
    path.write_bytes(struct.pack('<2sIHHIIiiHHIIiiII', b'BM', 54+len(pixels), 0, 0, 54,
                                 40, w, h, 1, 24, 0, len(pixels), 0, 0, 0, 0) + pixels)


def compile_setup(tmp, files):
    files['Runtime-Notices.txt'] = runtime_notices()
    extract, remove = ['!macro ExtractPayload'], ['!macro RemovePayload root']
    dirs = set()
    current = None
    for name, data in sorted(files.items(), key=lambda p: (os.path.dirname(p[0]), p[0])):
        dst = tmp / 'payload' / name
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes(data)
        win = name.replace('/', chr(92))
        parent = win.rpartition(chr(92))[0]
        if current != parent:
            current = parent
            suffix = chr(92) + parent if parent else ''
            extract += [f'  SetOutPath "$Stage{suffix}"', '  IfErrors stageError']
            if parent:
                dirs.add(parent)
        extract += [f'  File "payload\\{win}"']
        remove += [f'  Delete "${{root}}\\{win}"']
    for folder in sorted(dirs, reverse=True):
        remove += [f'  RMDir "${{root}}\\{folder}"']
    remove += ['  Delete "${root}\\Uninstall.exe"', '  RMDir "${root}"']
    guards = ['!macro CheckFolders', '  !insertmacro RejectLink "$INSTDIR"']
    guards += [f'  !insertmacro RejectLink "$INSTDIR\\{name}"' for name in sorted(dirs)]
    (tmp / 'payload.nsh').write_text('\n'.join(extract + ['!macroend'] + remove +
                                              ['!macroend'] + guards + ['!macroend', '']))
    shutil.copyfile(ROOT / 'windows/Zap.ico', tmp / 'Zap.ico')
    shutil.copyfile(HERE / 'setup.nsi', tmp / 'setup.nsi')
    wizard_bitmap(tmp / 'Bolt.bmp')
    size = sum(len(b) for b in files.values()) // 1024
    subprocess.run(['makensis', '-WX', '-V3', '-DVERSION=' + VERSION, f'-DSIZE_KB={size}', 'setup.nsi'],
                   cwd=tmp, check=True)


def verify(tmp, exe, expected):
    seven = os.environ.get('SEVENZIP') or shutil.which('7zz') or shutil.which('7z')
    require(seven, 'Provide 7zz or 7z via PATH or SEVENZIP')
    def unpack(path, target):
        data = path.read_bytes()
        require(pe_machine(data) == 0x14c and VERSION.encode('utf-16le') in data and
                b'asInvoker' in data, 'Unexpected NSIS binary ' + path.name)
        require(zlib.crc32(data[512:-4]) == int.from_bytes(data[-4:], 'little'),
                'Invalid NSIS CRC in ' + path.name)
        subprocess.run([seven, 'x', '-bd', '-y', '-o' + str(target), str(path)], check=True,
                       stdout=subprocess.DEVNULL)
        return data

    check = tmp / 'inspection'
    setup = unpack(exe, check)
    roots = [p.parent for p in check.rglob('Zap.exe')]
    require(len(roots) == 1, 'Unable to locate the installed application payload')
    root = roots[0]
    require({p.relative_to(root).as_posix() for p in root.rglob('*') if p.is_file()} ==
            set(expected) | {'Runtime-Notices.txt', 'Uninstall.exe'}, 'Unexpected installed files')
    for name, data in expected.items():
        path = root / name
        require(path.is_file() and path.read_bytes() == data, 'Wrong or missing setup file ' + name)
    require((root / 'Runtime-Notices.txt').stat().st_size > 20000, 'Missing runtime notices')
    uncheck = tmp / 'uninstaller'
    unpack(root / 'Uninstall.exe', uncheck)
    managers = list(uncheck.rglob('ZapDNSManager.exe'))
    require(len(managers) == 1 and managers[0].read_bytes() == expected['ZapDNSManager.exe'],
            'Uninstaller DNS manager mismatch')
    print(f'Verified {len(expected)} files against the package inputs, including all three x64 programs, '
          'both add-ons and the setup guide. Verified both NSIS CRCs and uninstaller DNS manager.')
    print(f'{digest(setup)}  {OUT.name}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--verify-only', action='store_true')
    args = parser.parse_args()
    inputs = payload()
    OUT.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='zap-setup-') as stage:
        tmp = Path(stage)
        if args.verify_only:
            verify(tmp, OUT, inputs)
        else:
            compile_setup(tmp, inputs)
            exe = tmp / OUT.name
            verify(tmp, exe, inputs)
            shutil.move(exe, OUT)


if __name__ == '__main__':
    main()
