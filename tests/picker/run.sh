#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
out="$(mktemp -d "${TMPDIR:-/tmp}/zap-picker.XXXXXXXX")"
trap 'rm -rf -- "$out"' EXIT
if [[ -z "${DEVELOPER_DIR:-}" && -d /Applications/Xcode16.2.app ]]; then
    export DEVELOPER_DIR=/Applications/Xcode16.2.app/Contents/Developer
fi
swiftc="$(xcrun --find swiftc)"
common=(-sdk "$(xcrun --show-sdk-path)" -swift-version 5 -parse-as-library -module-cache-path "$out/modules")
fixture="$out/PickerFixture.app/Contents"
mkdir -p "$fixture/MacOS"
cat > "$fixture/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>PickerFixture</string>
<key>CFBundleIdentifier</key><string>personal.zap.testfixture</string>
<key>CFBundleName</key><string>PickerFixture</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSUIElement</key><true/>
</dict></plist>
PLIST
"$swiftc" "${common[@]}" tests/picker/Fixture.swift -o "$fixture/MacOS/PickerFixture"
"$swiftc" "${common[@]}" mac/Picker.swift tests/picker/Runner.swift -o "$out/Runner"
"$out/Runner" "$fixture/MacOS/PickerFixture"
