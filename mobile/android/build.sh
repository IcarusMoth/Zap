#!/bin/bash
# Android SDK command-line build. No Gradle, app store, or online build service.
set -euo pipefail
cd "$(dirname "$0")/../.."
bc=$(bash mobile/android/tools/dependency.sh)
root="$PWD"
sourceDir="$root/mobile/android"
sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$root/.build/mobile/sdk}}"
bt="${ANDROID_BUILD_TOOLS:-$sdk/build-tools/36.0.0}"
if [[ ! -d "$bt" && -d "$sdk/build-tools/android-16" ]]; then bt="$sdk/build-tools/android-16"; fi
jar="$sdk/platforms/android-36/android.jar"
if [[ ! -f "$jar" || ! -f "$bt/core-lambda-stubs.jar" || ! -x "$bt/aapt2" ||
      ! -x "$bt/d8" || ! -x "$bt/zipalign" || ! -x "$bt/apksigner" ]]; then
    echo "Set ANDROID_HOME to an SDK with platform and build tools 36." >&2
    exit 1
fi
base="$root/.build/mobile"
out="$root/dist/Mobile"
umask 077
mkdir -p "$base" "$out"
work=$(mktemp -d "$base/apk.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
check=(python3 -B "$sourceDir/tests/package.py")
version=$("${check[@]}" --version)

# Never fall back to a development signer on an incomplete release invocation.
if [[ -n "${ZAP_ANDROID_KEYSTORE+x}${ZAP_ANDROID_PASSWORD_FILE+x}${ZAP_KEY_PASS+x}" ]]; then
    if [[ -z "${ZAP_ANDROID_KEYSTORE:-}" || -z "${ZAP_ANDROID_PASSWORD_FILE:-}" ]]; then
        echo "Set both ZAP_ANDROID_KEYSTORE and ZAP_ANDROID_PASSWORD_FILE to sign a release." >&2
        exit 1
    fi
    key="$ZAP_ANDROID_KEYSTORE"
    password="file:$ZAP_ANDROID_PASSWORD_FILE"
    "${check[@]}" --check-key
    apk="Zap-Android.apk"
else
    key="$base/preview.jks"
    password="pass:android"
    if [[ ! -e "$key" ]]; then
        keytool -genkeypair -noprompt -keystore "$key" -storepass android -keypass android \
            -alias zap -keyalg RSA -keysize 3072 -validity 3650 -dname 'CN=Zap Mobile Preview'
    fi
    apk="Zap-Android-$version-preview.apk"
fi

mkdir -p "$work"/{assets,classes,gen,dex}
cp shared/{maximum,suffixes,NOTICE}.txt "$work/assets/"
java -cp "$bc" org.bouncycastle.LICENSE >> "$work/assets/NOTICE.txt"
"$bt/aapt2" compile --dir "$sourceDir/res" -o "$work/res.zip"
"$bt/aapt2" link -o "$work/base.apk" -I "$jar" --manifest "$sourceDir/AndroidManifest.xml" \
    --java "$work/gen" -A "$work/assets" "$work/res.zip"
javac -cp "$bc" -encoding UTF-8 -g:none -source 8 -target 8 -Xlint:-options \
    -bootclasspath "$jar:$bt/core-lambda-stubs.jar" -d "$work/classes" \
    "$sourceDir"/src/app/zap/mobile/*.java "$work/gen/app/zap/mobile/R.java"
bash mobile/android/tools/dex.sh "$bt" "$jar" "$work" "$bc"
(cd "$work/dex" && zip -Xq "$work/base.apk" classes.dex)
"$bt/zipalign" -f 4 "$work/base.apk" "$work/aligned.apk"
"$bt/apksigner" sign --ks "$key" --ks-pass "$password" --ks-key-alias zap \
    --v4-signing-enabled false --out "$work/$apk" "$work/aligned.apk" < /dev/null
"$bt/apksigner" verify --verbose --print-certs "$work/$apk" > "$work/signers.txt"
"$bt/zipalign" -c 4 "$work/$apk"
"$bt/aapt2" dump badging "$work/$apk" > "$work/badging.txt"
"${check[@]}" "$work/$apk" "$work/badging.txt" "$work/signers.txt"
mv "$work/$apk" "$out/$apk"
echo "Built dist/Mobile/$apk"
