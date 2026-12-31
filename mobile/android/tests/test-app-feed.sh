#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
bc=$(bash mobile/android/tools/dependency.sh)
umask 077
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export GOCACHE="$work/cache"
mkdir "$work/production" "$work/fixture"
javac --release 8 -Xlint:all,-options -Werror -cp "$bc" -d "$work/production" mobile/android/src/app/zap/mobile/{AppFeed,ReleaseDownload,Publisher}.java
javac --release 17 -Xlint:all -Werror -cp "$work/production:$bc" -d "$work/production" mobile/android/tests/AppFeedTest.java
client=(java -Xmx48m -cp "$work/production:$bc" app.zap.mobile.AppFeedTest)
if [[ $# -gt 0 ]]; then
    "${client[@]}" "$1" "${2:-}" "$work/live.apk"
    exit
fi
"${client[@]}" "$work" --prepare
javac --release 8 -Xlint:all,-options -Werror -cp "$work/production:$bc" -d "$work/fixture" "$work/AppFeed.java"
go build -o "$work/original" mobile/android/tools/sign.go
go build -o "$work/signer" "$work/sign.go"
common=(-apk "$work/Zap-Android.apk" -seed "$work/test.seed" -out "$work/Zap-android.json")
reject() {
    if "$@" 2>/dev/null; then echo "Unexpected signing success" >&2; exit 1; fi
}
reject "$work/original" "${common[@]}" -code 123 -version 1.2.3
reject "$work/signer" "${common[@]}" -code 0 -version 1.2.3
reject "$work/signer" "${common[@]}" -code 123 -version 1.02.3
chmod 0640 "$work/test.seed"
reject "$work/signer" "${common[@]}" -code 123 -version 1.2.3
chmod 0600 "$work/test.seed"
"$work/signer" "${common[@]}" -code 123 -version 1.2.3
reject "$work/signer" "${common[@]}" -code 123 -version 1.2.3
"${client[@]}" "$work" --reject
java -Xmx48m -cp "$work/fixture:$work/production:$bc" app.zap.mobile.AppFeedTest "$work" --synthetic
