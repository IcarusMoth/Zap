#!/bin/bash
set -eu
cd "$(dirname "$0")/../.."
if [[ -z "${DEVELOPER_DIR:-}" && -d /Applications/Xcode16.2.app ]]; then export DEVELOPER_DIR=/Applications/Xcode16.2.app/Contents/Developer; fi
xcrun swiftc -module-cache-path .build/mac-cache mac/{HostRules,RouteProtocol,RouteSetup}.swift tests/startup/main.swift -o .build/test-startup
codesign --force --sign - --options runtime --identifier personal.zap.desktop .build/test-startup
.build/test-startup
