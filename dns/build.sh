#!/bin/bash
set -eu
cd "$(dirname "$0")"
source env.sh
mkdir -p data ../.build/dns
cp ../shared/{maximum,suffixes,expanded}.txt data/
gofmt -w worker.go
export CGO_ENABLED=0
go build -trimpath -buildvcs=false -ldflags="-s -w" -o ../.build/dns/ZapDNS .
GOOS=windows GOARCH=amd64 go build -trimpath -buildvcs=false -ldflags="-s -w" -o ../.build/dns/ZapDNS.exe .
cat ../shared/NOTICE.txt > ../.build/dns/NOTICE.txt
for mod in github.com/miekg/dns golang.org/x/net golang.org/x/sys; do
    folder=$(go list -m -f '{{.Dir}}' "$mod")
    printf '\n\n%s\n' "$mod" >> ../.build/dns/NOTICE.txt
    cat "$folder/LICENSE" >> ../.build/dns/NOTICE.txt
done
