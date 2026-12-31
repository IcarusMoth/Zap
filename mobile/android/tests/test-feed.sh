#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
fixture="${1:-$work}"
if [[ -z "${1:-}" ]]; then
    for name in Zap-filters.json Zap-filters.zip; do
        curl -q -fLsS --proto '=https' --proto-redir '=https' --max-time 40 \
          "https://github.com/IcarusMoth/Zap/releases/download/zap-filters/$name" -o "$work/$name"
    done
fi
javac --release 8 -Xlint:all,-options -Werror -d "$work" mobile/android/src/app/zap/mobile/{DomainRules,FilterFeed,ReleaseDownload}.java mobile/android/tests/FeedTest.java
java -Xmx48m -cp "$work" app.zap.mobile.FeedTest "$fixture" "$work/installed" "${2:-}"
