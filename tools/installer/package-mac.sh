#!/bin/bash
# Build a per-user product archive. No install-time scripts or browser changes.
set -euo pipefail
cd "$(dirname "$0")/../.."
export LC_ALL=C
if [[ -z "${DEVELOPER_DIR:-}" && -d /Applications/Xcode16.2.app ]]; then
    export DEVELOPER_DIR=/Applications/Xcode16.2.app/Contents/Developer
fi
case "${1:-}" in
    '') tools/installer/build-universal.sh ;;
    --staged) ;;
    *) echo "Usage: $0 [--staged]" >&2; exit 2 ;;
esac
mkdir -p dist/Installers
source_dir="$PWD/.build/installer/mac/Applications"
work=$(mktemp -d "$PWD/.build/installer/package.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
product=Zap-0.7.5-macOS-Universal.pkg
apps="$work/Applications"
setup="$apps/Zap Setup"
mkdir -p "$setup/Add-ons/Chromium"
(cd dist && shasum -a 256 -c SHA256SUMS.txt)
cmp dist/Zap-Firefox.xpi dist/Zap-firefox.zip
cmp dist/Zap-chromium.zip browser/dist/Zap-chromium.zip
cmp dist/Zap-firefox.zip browser/dist/Zap-firefox.zip
python3 -B browser/tests/package.py
for bundle in Zap.app "Zap for Safari.app"; do
    codesign --verify --strict --all-architectures --deep "$source_dir/$bundle"
    ditto --norsrc --noextattr --noacl "$source_dir/$bundle" "$apps/$bundle"
done
if [[ "${ZAP_DEVELOPMENT_PACKAGE:-0}" != 1 ]]; then
    python3 -B tools/installer/sign-desktop.py "$apps/Zap.app"
fi
cp tools/installer/Browser-Setup.html "$setup/"
cp dist/Zap-Firefox.xpi "$setup/Add-ons/"
unzip -q dist/Zap-chromium.zip -d "$setup/Add-ons/Chromium"
# Disable relocation so Installer cannot target other copies of the app.
pkgbuild --analyze --root "$apps" "$work/bundles.plist"
python3 -B - "$work/bundles.plist" <<'PY'
import sys, plistlib
from pathlib import Path
path = Path(sys.argv[1])
bundles = plistlib.loads(path.read_bytes())
if {b["RootRelativeBundlePath"] for b in bundles} != {"Zap.app", "Zap for Safari.app"}:
    raise SystemExit("Unexpected package contents")
for b in bundles:
    b.update(BundleIsRelocatable=False, BundleIsVersionChecked=True,
             BundleHasStrictIdentifier=True, BundleOverwriteAction="upgrade")
path.write_bytes(plistlib.dumps(bundles))
PY
pkgbuild --root "$apps" --install-location /Applications --ownership recommended \
    --component-plist "$work/bundles.plist" --identifier personal.zap.suite \
    --version 0.7.5 "$work/Zap.pkg"
productbuild --distribution tools/installer/Distribution.xml --resources tools/installer/resources \
    --package-path "$work" "$work/$product"
python3 -B tools/installer/verify-mac.py "$work/$product"
mv "$work/$product" "dist/Installers/$product"
echo "Verified dist/Installers/$product"
