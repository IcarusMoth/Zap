#!/bin/bash
# Offline assembly. Only the three public assets in the versioned output directory are for GitHub.
set -euo pipefail
cd "$(dirname "$0")/../.."
umask 077
: "${ZAP_ANDROID_KEYSTORE:?Android release keystore required}"
: "${ZAP_ANDROID_PASSWORD_FILE:?Android password file required}"
: "${ZAP_APP_SEED:?Private path of the offline app signing seed required}"
export GOCACHE="$PWD/.build/mobile/go-cache"
version=$(python3 -B mobile/android/tests/package.py --version)
code=$(python3 -c 'import xml.etree.ElementTree as t; print(t.parse("mobile/android/AndroidManifest.xml").getroot().get("{http://schemas.android.com/apk/res/android}versionCode"))')
out="dist/Mobile/android-$version-$code"
if [[ -e "$out" ]]; then echo "Release directory already exists. Check the Android version." >&2; exit 1; fi
bash mobile/android/tests/test-core.sh
bash mobile/android/tests/test-app-feed.sh
bash mobile/android/build.sh
stage=$(mktemp -d "$PWD/dist/Mobile/.android.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
cp dist/Mobile/Zap-Android.apk "$stage/"
go run mobile/android/tools/sign.go -apk "$stage/Zap-Android.apk" -version "$version" -code "$code" \
    -seed "$ZAP_APP_SEED" -out "$stage/Zap-android.json"
bash mobile/android/tests/test-app-feed.sh "$stage"
(cd "$stage" && python3 - <<'PY' > SHA256SUMS.txt
from pathlib import Path
from hashlib import sha256
for name in ['Zap-Android.apk','Zap-android.json']:
    print(sha256(Path(name).read_bytes()).hexdigest(), name, sep='  ')
PY
)
mv "$stage" "$out"
echo "Verified release in $out"
