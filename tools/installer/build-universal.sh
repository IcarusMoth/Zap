#!/bin/bash
# Stage both Mac apps without touching either live apps or the thin release archives.
set -euo pipefail
cd "$(dirname "$0")/../.."
root=$PWD
export LC_ALL=C
if [[ -z "${DEVELOPER_DIR:-}" && -d /Applications/Xcode16.2.app ]]; then
    export DEVELOPER_DIR=/Applications/Xcode16.2.app/Contents/Developer
fi
source dns/env.sh
base="$root/.build/installer"
dest="$base/mac/Applications"
mkdir -p "$dest" "$base/swift-cache"
work=$(mktemp -d "$base/universal.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
app="$work/Zap.app"
safari="$work/safari/dist/Zap for Safari.app"
rules="$safari/Contents/PlugIns/ZapRules.appex"
youtube="$safari/Contents/PlugIns/ZapYouTube.appex"
mkdir -p "$work"/{dns/data,safari,arm64,x86_64} "$app/Contents"/{MacOS,Resources}

# Regenerate both rule packs from the same reviewed input. Redirect the Safari
# generator's scratch files away from the developer's existing Safari build.
cp dns/{go.mod,go.sum,*.go} "$work/dns/"
cp -R dns/webpolicy "$work/dns/"
cp shared/{maximum,suffixes,expanded}.txt "$work/dns/data/"
cp safari/{generate,bundle,verify}.py safari/articles-{safari,toggle}.js safari/sponsor.html safari/{web,privacy,status}-safari.js "$work/safari/"
ln -s "$root/shared" "$root/browser" "$work/"
(
    cd "$work/safari"
    python3 -B generate.py
    python3 -B bundle.py "$safari"
)
cp mac/Info.plist "$app/Contents/"
cp mac/Zap.icns shared/{automatic,expanded,maximum,suffixes}.txt "$app/Contents/Resources/"
python3 -B - "$app/Contents" <<'PY'
from pathlib import Path
import hashlib, plistlib, sys
contents = Path(sys.argv[1])
plist = contents / "Info.plist"
info = plistlib.loads(plist.read_bytes())
for name, label in (("maximum","Maximum"), ("suffixes","Suffix"),
                    ("expanded","Filter"), ("automatic","Standard")):
    data = (contents / "Resources" / (name + ".txt")).read_bytes()
    info["Zap" + label + "SHA256"] = hashlib.sha256(data).hexdigest()
plist.write_bytes(plistlib.dumps(info))
PY
cp mac/Zap.icns "$work/safari/.build/NOTICE.txt" "$safari/Contents/Resources/"
cp "$work/safari/.build/"{NOTICE.txt,blockerList.json} "$rules/Contents/Resources/"
mkdir -p "$youtube/Contents/Resources/icons"
cp browser/src/icons/{16,32,128}.png "$youtube/Contents/Resources/icons/"
cp browser/src/youtube-{response,player}.js browser/src/sponsor-{player,background,toggle}.js \
    browser/src/playback.js browser/src/playback-{session,background}.js \
    browser/src/popup.css browser/src/{policy,web-protection,preferences,media-player,protection-content,settings}.js safari/{web,privacy,status}-safari.js browser/src/articles.js safari/articles-{safari,toggle}.js safari/sponsor.html "$youtube/Contents/Resources/"

build_slice() {
    local arch=$1 goarch=$2 out="$work/$1"
    echo "Building Zap and Safari extensions for $arch"
    (
        cd "$work/dns"
        GOOS=darwin GOARCH="$goarch" CGO_ENABLED=0 go build -mod=readonly \
            -trimpath -buildvcs=false -ldflags='-s -w' -o "$out/ZapDNS" .
    )
    local swift=(xcrun swiftc -O -swift-version 5 -module-cache-path "$base/swift-cache/$arch" \
        -target "$arch-apple-macos14.0")
    "${swift[@]}" mac/RouteProtocol.swift mac/route/main.swift -o "$out/ZapRoute"
    "${swift[@]}" mac/*.swift -o "$out/Zap"
    local extension=(-parse-as-library -application-extension -Xlinker -e -Xlinker _NSExtensionMain -lextension)
    "${swift[@]}" "${extension[@]}" safari/{Rules,Handler}.swift -framework Cocoa -o "$out/ZapRules"
    "${swift[@]}" "${extension[@]}" safari/YouTubeHandler.swift -framework SafariServices -o "$out/ZapYouTube"
    "${swift[@]}" -parse-as-library safari/App.swift -o "$out/ZapSafari"
}
build_slice arm64 arm64 &
armjob=$!
build_slice x86_64 amd64 &
inteljob=$!
status=0
wait "$armjob" || status=$?
wait "$inteljob" || status=$?
if [[ $status -ne 0 ]]; then exit "$status"; fi

(
    cd "$work/dns"
    cat "$root/shared/NOTICE.txt"
    printf '\n\nGo\n'
    goroot=$(go env GOROOT)
    # Homebrew installs the license beside libexec.
    if [[ -f "$goroot/LICENSE" ]]; then cat "$goroot/LICENSE"
    else cat "$goroot/../LICENSE"; fi
    for mod in github.com/miekg/dns golang.org/x/net golang.org/x/sys; do
        printf '\n\n%s\n' "$mod"
        cat "$(go list -m -f '{{.Dir}}' "$mod")/LICENSE"
    done
) > "$app/Contents/Resources/NOTICE.txt"

combine() {
    local binary="$1/Contents/MacOS/$2"
    xcrun lipo -create "$work/arm64/$2" "$work/x86_64/$2" -output "$binary"
    xcrun lipo "$binary" -verify_arch arm64 x86_64
    test -x "$binary"
}
for name in ZapRoute ZapDNS Zap; do combine "$app" "$name"; done
combine "$rules" ZapRules
combine "$youtube" ZapYouTube
combine "$safari" ZapSafari

# Sign nested code only after combining. RouteSetup checks both size and ID.
route="$app/Contents/MacOS/ZapRoute"
codesign --force --options runtime --sign - --identifier personal.zap.routing "$route"
codesign --force --options runtime --sign - --identifier personal.zap.resolver "$app/Contents/MacOS/ZapDNS"
if [[ -n "${ZAP_MAC_SIGNING_DIR:-}" ]]; then
    python3 -B tools/installer/sign-desktop.py --sign "$app"
else
    codesign --force --options runtime --sign - --identifier personal.zap.desktop "$app"
fi
codesign --force --sign - --entitlements "$work/safari/.build/rules.plist" "$rules"
codesign --force --sign - --entitlements "$work/safari/.build/youtube.plist" "$youtube"
codesign --force --sign - --entitlements "$work/safari/.build/sandbox.plist" "$safari"
test "$(stat -f %z "$route")" -le 2000000
codesign --verify --all-architectures --strict -R='identifier "personal.zap.routing"' "$route"
for bundle in "$app" "$safari"; do
    codesign --verify --all-architectures --deep --strict --verbose=2 "$bundle"
done
ditto -ck --norsrc --keepParent "$safari" "$work/safari/dist/Zap-Safari.zip"
python3 -B "$work/safari/verify.py"
for bundle in "$app" "$safari"; do
    name=${bundle##*/}
    if [[ -e "$dest/$name" ]]; then mv "$dest/$name" "$work/old-$name"; fi
    mv "$bundle" "$dest/$name"
done
printf 'Universal Mac payload ready in %s\n' "$dest"
