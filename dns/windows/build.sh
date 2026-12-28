#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
source env.sh
worker=../.build/dns/ZapDNS.exe
digest=$(shasum -a 256 "$worker" | awk '{print $1}')
[[ $digest =~ ^[[:xdigit:]]{64}$ ]]
CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -trimpath -buildvcs=false \
    -ldflags="-s -w -X main.workerSHA=$digest" -o ../.build/dns/ZapDNSManager.exe ./windows
