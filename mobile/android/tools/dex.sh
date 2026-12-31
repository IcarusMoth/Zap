#!/bin/bash
# Keep the app entry points and only the library code reachable from Ed25519 verification.
set -euo pipefail
bt=$1
jar=$2
work=$3
bc=$4
cat > "$work/shrink.pro" <<'RULES'
-keep class app.zap.mobile.** { *; }
-dontobfuscate
-dontoptimize
-dontwarn javax.naming.**
-dontwarn java.lang.management.**
RULES
java -Xmx1200m -cp "$bt/lib/d8.jar" com.android.tools.r8.R8 --release --lib "$jar" \
    --min-api 33 --pg-conf "$work/shrink.pro" --output "$work/dex" \
    "$work/classes/app/zap/mobile/"*.class "$bc"
test ! -f "$work/dex/classes2.dex"
