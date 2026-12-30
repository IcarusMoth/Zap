#!/bin/bash
# No launchd registration, private signing identity or installed app required.
set -euo pipefail
cd "$(dirname "$0")"
if [[ -z "${DEVELOPER_DIR:-}" && -d /Applications/Xcode16.2.app ]]; then
    export DEVELOPER_DIR=/Applications/Xcode16.2.app/Contents/Developer
fi
work=$(mktemp -d "${TMPDIR:-/tmp}/zap-xpc.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
xcrun swiftc -swift-version 5 -module-cache-path "$work/modules" main.swift -o "$work/probe"
codesign --force --sign - --options runtime --identifier personal.zap.desktop "$work/probe"
hash=$(codesign --display --verbose=4 "$work/probe" 2>&1 | sed -n 's/^CDHash=//p')
[[ "$hash" =~ ^[0-9a-f]{40}$ ]]
"$work/probe" "identifier \"personal.zap.desktop\" and cdhash H\"$hash\"" allow
"$work/probe" 'identifier "personal.zap.other"' deny
"$work/probe" 'identifier "personal.zap.desktop" and certificate leaf = H"0000000000000000000000000000000000000000"' deny
"$work/probe" 'identifier "personal.zap.desktop" and cdhash H"0000000000000000000000000000000000000000"' deny
