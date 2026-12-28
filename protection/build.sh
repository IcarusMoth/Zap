#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ -z "${DEVELOPER_DIR:-}" && -d /Applications/Xcode16.2.app ]]; then export DEVELOPER_DIR=/Applications/Xcode16.2.app/Contents/Developer; fi
app="${ZAP_OUTPUT:-$PWD/dist}/Zap Protection.app"
mkdir -p .build/mac-cache "$app/Contents/MacOS" "$app/Contents/Resources"
xcrun swiftc -swift-version 5 -module-cache-path .build/mac-cache -target arm64-apple-macos14.0 -O mac/HostRules.swift mac/Automatic.swift mac/ProtectionPanel.swift mac/LiveDNS.swift mac/RouteSetup.swift mac/RouteProtocol.swift protection/main.swift -o .build/ZapProtection
cp .build/ZapProtection "$app/Contents/MacOS/ZapProtection"
if [[ ! -x .build/dns/ZapDNS || dns/worker.go -nt .build/dns/ZapDNS || shared/maximum.txt -nt .build/dns/ZapDNS || shared/suffixes.txt -nt .build/dns/ZapDNS ]]; then dns/build.sh; fi
cp .build/dns/ZapDNS "$app/Contents/MacOS/ZapDNS"
codesign --force --sign - --identifier personal.zap.resolver "$app/Contents/MacOS/ZapDNS"
cp mac/Zap.icns .build/dns/NOTICE.txt shared/automatic.txt shared/expanded.txt shared/maximum.txt shared/suffixes.txt "$app/Contents/Resources"
maxhash=$(/usr/bin/openssl dgst -sha256 -r < shared/maximum.txt)
suffix=$(/usr/bin/openssl dgst -sha256 -r < shared/suffixes.txt)
digest=$(/usr/bin/openssl dgst -sha256 -r < shared/expanded.txt)
standard=$(/usr/bin/openssl dgst -sha256 -r < shared/automatic.txt)
plist="$app/Contents/Info.plist"
cp mac/Info.plist "$plist"
plutil -replace CFBundleIdentifier -string personal.zap.protection "$plist"
plutil -replace CFBundleName -string 'Zap Protection' "$plist"
plutil -replace CFBundleDisplayName -string 'Zap Protection' "$plist"
plutil -replace CFBundleExecutable -string ZapProtection "$plist"
plutil -replace CFBundleShortVersionString -string 0.3.0 "$plist"
plutil -replace CFBundleVersion -string 3 "$plist"
plutil -remove LSUIElement "$plist"
plutil -remove NSAccessibilityUsageDescription "$plist"
plutil -insert ZapMaximumSHA256 -string "${maxhash%% *}" "$plist"
plutil -insert ZapSuffixSHA256 -string "${suffix%% *}" "$plist"
plutil -insert ZapFilterSHA256 -string "${digest%% *}" "$plist"
plutil -insert ZapStandardSHA256 -string "${standard%% *}" "$plist"
codesign --force --sign - --identifier personal.zap.protection "$app"
codesign --verify --strict --deep "$app"
