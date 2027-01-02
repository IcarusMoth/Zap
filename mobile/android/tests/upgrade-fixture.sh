#!/bin/bash
# Build a disposable older version of the app, with signed test data in place of the network.
set -euo pipefail
cd "$(dirname "$0")/../../.."
bc=$(bash mobile/android/tools/dependency.sh)
umask 077
: "${1:?Supply a directory with the signed filters}"
src=mobile/android
sdk="${ANDROID_HOME:-$PWD/.build/mobile/sdk}"
bt="${ANDROID_BUILD_TOOLS:-$sdk/build-tools/36.0.0}"
if [[ ! -d "$bt" && -d "$sdk/build-tools/android-16" ]]; then bt="$sdk/build-tools/android-16"; fi
jar="$sdk/platforms/android-36/android.jar"
unset ZAP_ANDROID_KEYSTORE ZAP_ANDROID_PASSWORD_FILE ZAP_KEY_PASS
bash "$src/build.sh"
work=$(mktemp -d "$PWD/.build/mobile/upgrade.XXXXXXXX")
export GOCACHE="$PWD/.build/mobile/go-cache"
trap 'rm -rf "$work"' EXIT
mkdir "$work"/{classes,gen,dex,assets,src}
cp "$src"/src/app/zap/mobile/*.java "$work/src/"
cp "$src/tests/ReleaseDownload.java" "$work/src/"
cp shared/{maximum,suffixes,NOTICE}.txt "$1"/Zap-filters.{json,zip} "$1/Zap-web.json" "$work/assets/"
javac --release 17 -cp "$bc" -d "$work" "$work/src/Publisher.java" "$work/src/AppFeed.java" "$src/src/app/zap/mobile/ReleaseDownload.java" "$src/tests/AppFeedTest.java"
java -cp "$work:$bc" app.zap.mobile.AppFeedTest "$work" --prepare
mv "$work/AppFeed.java" "$work/src/AppFeed.java"
version=$(python3 -B "$src/tests/package.py" --version)
code=$(python3 -c 'import xml.etree.ElementTree as t;print(t.parse("mobile/android/AndroidManifest.xml").getroot().get("{http://schemas.android.com/apk/res/android}versionCode"))')
cp "dist/Mobile/Zap-Android-$version-preview.apk" "$work/assets/Zap-Android.apk"
go run "$work/sign.go" -apk "$work/assets/Zap-Android.apk" -code "$code" -version "$version" \
    -out "$work/assets/Zap-android.json" -seed "$work/test.seed"
sed -e 's/android:versionCode="[^"]*"/android:versionCode="1"/' \
    -e 's/android:versionName="[^"]*"/android:versionName="0.0.1"/' \
    "$src/AndroidManifest.xml" > "$work/AndroidManifest.xml"
# The fixture logs the verified filter result before the self-update terminates its process.
python3 - "$work/src" <<'PY'
from pathlib import Path
import sys
p = Path(sys.argv[1])
main = p / 'MainActivity.java'
main.write_text(main.read_text().replace('super.onCreate(saved);',
    'super.onCreate(saved); ReleaseDownload.assets = getAssets();'))
job = p / 'UpdateJob.java'
job.write_text(job.read_text().replace('store.load(true);', '''
    FilterFeed.Pack verified = store.load(true);
    if (verified.version <= 0 || !verified.rules.blocks("ads.pubmatic.com")) throw new AssertionError();
    android.util.Log.i("ZapTest","Verified filter update");''').replace('store.refreshWeb();', '''
    store.refreshWeb();
    if (!store.load(false).rules.threatsActive(RulesStore.now())) throw new AssertionError();
    store.edit("ads.pubmatic.com",RulesStore.ALLOW);
    store.saveBackup();
    store.edit("ads.pubmatic.com",RulesStore.BLOCK);
    store.prefs.edit().putBoolean(RulesStore.THREATS,false).putBoolean(RulesStore.FINGERPRINT,true).apply();
    if (store.load(false).rules.threatsActive(RulesStore.now()) || !store.restoreBackup()) throw new AssertionError();
    DomainRules restored = store.load(false).rules;
    if (store.prefs.getBoolean(RulesStore.FINGERPRINT,false) || !restored.threatsActive(RulesStore.now()) || restored.blocks("ads.pubmatic.com")) throw new AssertionError();
    store.edit("ads.pubmatic.com","");
    store.removeBackup();
    if (store.restoreBackup()) throw new AssertionError();
    android.util.Log.i("ZapTest","Verified threat rules and local backup");''').replace('} catch (Exception failure) {',
    '} catch (Exception failure) { android.util.Log.e("ZapTest","Check failed",failure);'))
PY
"$bt/aapt2" compile --dir "$src/res" -o "$work/res.zip"
"$bt/aapt2" link -o "$work/base.apk" -I "$jar" --manifest "$work/AndroidManifest.xml" \
    --java "$work/gen" -A "$work/assets" "$work/res.zip"
javac -cp "$bc" -encoding UTF-8 -g:none -source 8 -target 8 -Xlint:-options -bootclasspath "$jar:$bt/core-lambda-stubs.jar" \
    -d "$work/classes" "$work/src/"*.java "$work/gen/app/zap/mobile/R.java"
bash mobile/android/tools/dex.sh "$bt" "$jar" "$work" "$bc"
(cd "$work/dex" && zip -Xq "$work/base.apk" classes.dex)
"$bt/zipalign" -f 4 "$work/base.apk" "$work/aligned.apk"
"$bt/apksigner" sign --ks .build/mobile/preview.jks --ks-pass pass:android --ks-key-alias zap \
    --v4-signing-enabled false --out .build/mobile/test-upgrade.apk "$work/aligned.apk"
"$bt/apksigner" verify .build/mobile/test-upgrade.apk
echo "Created test-upgrade.apk for an empty emulator. Expected version code $code."
