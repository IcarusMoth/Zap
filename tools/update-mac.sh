#!/bin/bash
# In-place upgrade of an existing local installation. Dry run by default.
set -euo pipefail
export LC_ALL=C
cd "$(dirname "$0")/.."
case "${1:---check}" in --check|--install) ;; *) exit 2;; esac
if [[ -z "${DEVELOPER_DIR:-}" && -d /Applications/Xcode16.2.app ]]; then export DEVELOPER_DIR=/Applications/Xcode16.2.app/Contents/Developer; fi
(cd dist && shasum -a 256 -c SHA256SUMS.txt)
apps="$HOME/Applications"
chrome="$HOME/Library/Application Support/Zap/Chrome"
desktop="Zap.app"
safari="Zap for Safari.app"
stage="$(mktemp -d "$PWD/.build/upgrade.XXXXXXXX")"
ditto -xk dist/Zap-macOS-arm64.zip "$stage"
ditto -xk dist/Zap-Safari.zip "$stage"
ditto -xk dist/Zap-chromium.zip "$stage/Chrome"
for name in "$desktop" "$safari"; do
    test ! -L "$apps/$name"
    test -d "$apps/$name"
    codesign --verify --deep --strict "$apps/$name"
    codesign --verify --deep --strict "$stage/$name"
    ident=personal.zap.desktop
    if [[ $name = "$safari" ]]; then ident=personal.zap.safari; fi
    for folder in "$apps" "$stage"; do
        test "$(plutil -extract CFBundleIdentifier raw "$folder/$name/Contents/Info.plist")" = "$ident"
    done
    test "$(plutil -extract CFBundleShortVersionString raw "$stage/$name/Contents/Info.plist")" = 0.8.3
done
# Never swap a certificate-signed installation for an ad hoc build.
if codesign -d -r- "$apps/$desktop" 2>&1 | grep -q 'certificate leaf'; then
    python3 -B tools/installer/sign-desktop.py "$apps/$desktop"
    python3 -B tools/installer/sign-desktop.py "$stage/$desktop"
fi
test ! -L "$chrome"
python3 - "$chrome" "$stage/Chrome" <<'PY'
from pathlib import Path
import json,sys
old,new=map(Path,sys.argv[1:])
raw=json.loads((old/'manifest.json').read_text())
assert raw['name']=='Zap' and raw['version'] in ('0.5.0','0.6.0','0.6.1','0.7.0','0.7.1','0.7.2','0.7.3','0.7.4','0.7.5','0.7.6','0.7.7','0.7.8','0.7.9','0.8.0','0.8.1','0.8.2','0.8.3')
path=new/'manifest.json'
m=json.loads(path.read_text())
assert m['name']=='Zap' and m['version']=='0.8.3' and 'nativeMessaging' in m['permissions']
# Existing unpacked Chrome has a path-based ID. Keep it, along with the
# profile's DNR rules and storage. New installs use the packaged public key.
if 'key' not in raw:
    del m['key']
    path.write_text(json.dumps(m,indent=2))
else:
    assert m['key']==raw['key']
PY
cp tools/MacUpdate.swift "$stage/main.swift"
xcrun swiftc -module-cache-path .build/mac-cache mac/{RouteProtocol,LoginAgent}.swift "$stage/main.swift" -o "$stage/quit"
if [[ "${1:---check}" != --install ]]; then echo "Preflight passed. Installed copies untouched."; exit 0; fi
mkdir "$stage/previous"
"$stage/quit"
rollback() {
    trap - ERR
    for name in "$desktop" "$safari" "Chrome"; do
        path="$apps/$name"
        if [[ "$name" == Chrome ]]; then path="$chrome"; fi
        if [[ -d "$stage/previous/$name" ]]; then
            if [[ -d "$path" ]]; then mv "$path" "$stage/failed-$name"; fi
            mv "$stage/previous/$name" "$path"
        fi
    done
    open -g "$apps/$desktop" --args --background
    exit 1
}
trap rollback ERR
for name in "$desktop" "$safari" "Chrome"; do
    path="$apps/$name"
    if [[ "$name" == Chrome ]]; then path="$chrome"; fi
    mv "$path" "$stage/previous/$name"
    mv "$stage/$name" "$path"
    if [[ "$name" != Chrome ]]; then codesign --verify --deep --strict "$path"; fi
done
open -g "$apps/$desktop" --args --background --update-complete
trap - ERR
echo "Previous versions saved under $stage/previous"
for name in ZapRules ZapYouTube; do
    /usr/bin/pluginkit -a "$apps/$safari/Contents/PlugIns/$name.appex" || echo "Open Zap for Safari to check registration."
done
open -g "$apps/$safari"
open -a "Firefox Developer Edition" "$PWD/dist/Zap-Firefox.xpi"
open -a "Google Chrome" 'chrome://extensions/' || true
echo 'Approve Zap in macOS and Firefox Developer Edition. Reload Zap in Chrome Extensions. Check both Safari switches and reopen existing tabs.'
