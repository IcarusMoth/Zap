#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ -z "${DEVELOPER_DIR:-}" && -d /Applications/Xcode16.2.app ]]; then export DEVELOPER_DIR=/Applications/Xcode16.2.app/Contents/Developer; fi
mkdir -p .build/mac-cache
xcrun swiftc -swift-version 5 -target arm64-apple-macos14.0 -module-cache-path .build/mac-cache mac/[A-Z]*.swift tests/mac/Interface.swift -o .build/test-interface
.build/test-interface "$@"
