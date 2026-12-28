#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ -z "${DEVELOPER_DIR:-}" && -d /Applications/Xcode16.2.app ]]; then export DEVELOPER_DIR=/Applications/Xcode16.2.app/Contents/Developer; fi
mkdir -p .build/mac-cache
swift=(xcrun swiftc -swift-version 5 -target arm64-apple-macos14.0 -module-cache-path .build/mac-cache)
"${swift[@]}" mac/Rules.swift mac/Picker.swift mac/Overlays.swift mac/Providers.swift tests/mac/Geometry.swift -o .build/test-geometry
.build/test-geometry
"${swift[@]}" mac/HostRules.swift tests/host/main.swift -o .build/test-host
.build/test-host
xcrun clang++ -std=c++17 -Wall -Wextra -Werror windows/policy_test.cpp -o .build/test-win-policy
.build/test-win-policy
printf 'PASS Windows portable policy tests\n'
