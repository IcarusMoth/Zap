#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ -z "${DEVELOPER_DIR:-}" && -d /Applications/Xcode16.2.app ]]; then export DEVELOPER_DIR=/Applications/Xcode16.2.app/Contents/Developer; fi
mkdir -p .build/mac-cache
src="${1:-mac}"
flags=()
shared=("$src/SharedRules.swift")
if [[ "$src" != mac ]]; then flags=(-DLEGACY); shared=(); fi
xcrun swiftc -swift-version 5 -O -module-cache-path .build/mac-cache ${flags[@]+"${flags[@]}"} \
    ${shared[@]+"${shared[@]}"} "$src"/{HostRules,Automatic,LiveDNS,RouteProtocol,RouteSetup,ProtectionPanel}.swift \
    tests/automatic/Performance.swift -o .build/test-performance
.build/test-performance "${2:-.build/combined/Zap.app/Contents/MacOS/ZapDNS}"
