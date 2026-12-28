#!/bin/bash
set -eu
cd "$(dirname "$0")/../.."
if [[ -z "${DEVELOPER_DIR:-}" && -d /Applications/Xcode16.2.app ]]; then export DEVELOPER_DIR=/Applications/Xcode16.2.app/Contents/Developer; fi
xcrun swiftc -module-cache-path .build/mac-cache mac/{HostRules,Automatic,SharedRules,LiveDNS,RouteProtocol,RouteSetup,ProtectionPanel}.swift tests/automatic/DNSCheck.swift -o .build/dns-check
.build/dns-check "${1:-.build/combined/Zap.app}"
