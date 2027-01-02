#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
src=mobile/android/src/app/zap/mobile
mkdir -p .build
out="$(mktemp -d "$PWD/.build/zap-android-tests.XXXXXXXX")"
trap 'rm -rf "$out"' EXIT
javac --release 8 -Xlint:all,-options -Werror -encoding UTF-8 -d "$out" \
    "$src/DomainRules.java" "$src/CleanLink.java" "$src/DnsPacket.java" "$src/UpdatePolicy.java" mobile/android/tests/{CoreTest,UpdatePolicyTest}.java
java -Xmx16m -cp "$out" app.zap.mobile.CoreTest
java -Xmx16m -cp "$out" app.zap.mobile.UpdatePolicyTest
