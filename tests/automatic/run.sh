#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ -z "${DEVELOPER_DIR:-}" && -d /Applications/Xcode16.2.app ]]; then export DEVELOPER_DIR=/Applications/Xcode16.2.app/Contents/Developer; fi
mkdir -p .build/mac-cache
xcrun swiftc -O -swift-version 5 -module-cache-path .build/mac-cache mac/HostRules.swift mac/Automatic.swift mac/Learning.swift mac/SharedRules.swift mac/SafariSync.swift tests/automatic/main.swift -o .build/test-automatic
.build/test-automatic
