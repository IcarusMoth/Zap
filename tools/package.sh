#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
export LC_ALL=C
mkdir -p .build/windows-zip dist
codesign --verify --deep --strict .build/combined/Zap.app
for name in automatic expanded maximum suffixes; do
    cmp "shared/$name.txt" ".build/combined/Zap.app/Contents/Resources/$name.txt"
done
cmp shared/maximum.txt dns/data/maximum.txt
cmp shared/suffixes.txt dns/data/suffixes.txt
ditto -c -k --norsrc --keepParent ".build/combined/Zap.app" ".build/Zap-v4.zip"
mv .build/Zap-v4.zip dist/Zap-macOS-arm64.zip
cp windows/dist/Zap.exe .build/dns/{ZapDNS.exe,ZapDNSManager.exe,NOTICE.txt} .build/windows-zip/
cp dns/windows/README.md .build/windows-zip/DNS-README.md
sed 's#](dist/Zap.exe)#](Zap.exe)#g' windows/README.md > .build/windows-zip/README.md
python3 -B - <<'PY'
import hashlib, zipfile, pathlib
here = pathlib.Path('.build/windows-zip')
worker_sha = hashlib.sha256((here/'ZapDNS.exe').read_bytes()).hexdigest().encode()
assert worker_sha in (here/'ZapDNSManager.exe').read_bytes()
app=(here/'Zap.exe').read_bytes()
assert worker_sha in app, 'Windows app is missing the update worker pin'
for name in ['automatic','expanded','maximum','suffixes']:
    assert (pathlib.Path("shared")/(name+".txt")).read_bytes() in app
manager_sha = hashlib.sha256((here/'ZapDNSManager.exe').read_bytes()).hexdigest().encode()
assert manager_sha == pathlib.Path('windows/manager.sha256').read_bytes().strip()
assert manager_sha in app
with zipfile.ZipFile("dist/Zap-Windows-x64.zip","w",zipfile.ZIP_DEFLATED) as z:
    for name in ("Zap.exe","ZapDNSManager.exe","ZapDNS.exe","README.md","DNS-README.md","NOTICE.txt"):
        z.write(here/name,name)
PY
cp browser/dist/Zap-*.zip safari/dist/Zap-Safari.zip dist/
cd dist
cp Zap-firefox.zip Zap-Firefox.xpi
for file in Zap-*.zip; do unzip -tq "$file"; done
unzip -p Zap-Windows-x64.zip Zap.exe | cmp - ../windows/dist/Zap.exe
unzip -p Zap-macOS-arm64.zip Zap.app/Contents/MacOS/Zap | cmp - ../.build/combined/Zap.app/Contents/MacOS/Zap
shasum -a 256 Zap-*.zip Zap-Firefox.xpi > SHA256SUMS.txt
shasum -a 256 -c SHA256SUMS.txt
