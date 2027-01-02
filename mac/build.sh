#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ -z "${DEVELOPER_DIR:-}" && -d /Applications/Xcode16.2.app ]]; then
  export DEVELOPER_DIR=/Applications/Xcode16.2.app/Contents/Developer
fi
app="${ZAP_OUTPUT:-$PWD/.build/combined}/Zap.app"
mkdir -p .build/mac-cache "$app/Contents/MacOS" "$app/Contents/Resources"
if [[ "${REBUILD_ICON:-0}" == "1" ]]; then
    mkdir -p .build/Zap.iconset
    xcrun swiftc -module-cache-path .build/mac-cache tools/AppIcon.swift -o .build/icon
    .build/icon .build/Zap.iconset
    iconutil -c icns .build/Zap.iconset -o mac/Zap.icns
fi
if [[ ! -x .build/dns/ZapDNS || -n "$(find dns dns/webpolicy -maxdepth 1 -name '*.go' -newer .build/dns/ZapDNS -print -quit 2>/dev/null)" || shared/maximum.txt -nt .build/dns/ZapDNS || shared/suffixes.txt -nt .build/dns/ZapDNS ]]; then dns/build.sh; fi
xcrun swiftc -swift-version 5 -module-cache-path .build/mac-cache -target arm64-apple-macos14.0 -O mac/RouteProtocol.swift mac/route/main.swift -o .build/ZapRoute
cp .build/ZapRoute "$app/Contents/MacOS/ZapRoute"
codesign --force --options runtime --sign - --identifier personal.zap.routing "$app/Contents/MacOS/ZapRoute"
cp .build/dns/ZapDNS "$app/Contents/MacOS/ZapDNS"
codesign --force --options runtime --sign - --identifier personal.zap.resolver "$app/Contents/MacOS/ZapDNS"
cp mac/Zap.icns shared/automatic.txt shared/expanded.txt shared/maximum.txt shared/suffixes.txt .build/dns/NOTICE.txt "$app/Contents/Resources/"
xcrun swiftc -swift-version 5 -module-cache-path .build/mac-cache -target arm64-apple-macos14.0 -O mac/*.swift -o .build/Zap
cp mac/Info.plist "$app/Contents/Info.plist"
maxhash=$(/usr/bin/openssl dgst -sha256 -r < shared/maximum.txt)
suffix=$(/usr/bin/openssl dgst -sha256 -r < shared/suffixes.txt)
digest=$(/usr/bin/openssl dgst -sha256 -r < shared/expanded.txt)
standard=$(/usr/bin/openssl dgst -sha256 -r < shared/automatic.txt)
plutil -insert ZapMaximumSHA256 -string "${maxhash%% *}" "$app/Contents/Info.plist"
plutil -insert ZapSuffixSHA256 -string "${suffix%% *}" "$app/Contents/Info.plist"
plutil -insert ZapFilterSHA256 -string "${digest%% *}" "$app/Contents/Info.plist"
plutil -insert ZapStandardSHA256 -string "${standard%% *}" "$app/Contents/Info.plist"
cp .build/Zap "$app/Contents/MacOS/Zap"
if [[ -n "${ZAP_MAC_SIGNING_DIR:-}" ]]; then
    python3 -B tools/installer/sign-desktop.py --sign "$app"
else
    codesign --force --options runtime --sign - --identifier personal.zap.desktop "$app"
fi
codesign --verify --strict "$app"
printf 'Built %s\n' "$app"
