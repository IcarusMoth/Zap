#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
if [[ -z "${DEVELOPER_DIR:-}" && -d /Applications/Xcode16.2.app ]]; then export DEVELOPER_DIR=/Applications/Xcode16.2.app/Contents/Developer; fi
app="$PWD/dist/Zap for Safari.app"
ext="$app/Contents/PlugIns/ZapRules.appex"
web="$app/Contents/PlugIns/ZapYouTube.appex"
mkdir -p .build/cache .build/store
python3 -B generate.py
python3 -B bundle.py "$app"
cp ../mac/Zap.icns .build/NOTICE.txt "$app/Contents/Resources"
cp .build/blockerList.json .build/NOTICE.txt "$ext/Contents/Resources"
mkdir -p "$web/Contents/Resources/icons"
cp ../browser/src/icons/{16,32,128}.png "$web/Contents/Resources/icons"
cp ../browser/src/youtube-{response,player}.js "$web/Contents/Resources"
cp ../browser/src/playback.js ../browser/src/playback-{session,background}.js "$web/Contents/Resources"
cp ../browser/src/sponsor-{player,background,toggle}.js ../browser/src/popup.css sponsor.html "$web/Contents/Resources"
cp ../browser/src/{policy,web-protection,preferences,media-player,protection-content,settings}.js {web,privacy,status}-safari.js ../browser/src/articles.js articles-safari.js articles-toggle.js "$web/Contents/Resources"
swift=(xcrun swiftc -O -swift-version 5 -target arm64-apple-macos14.0 -module-cache-path .build/cache -parse-as-library)
"${swift[@]}" Rules.swift Handler.swift -application-extension -Xlinker -e -Xlinker _NSExtensionMain -lextension -framework Cocoa -o "$ext/Contents/MacOS/ZapRules"
"${swift[@]}" YouTubeHandler.swift -application-extension -Xlinker -e -Xlinker _NSExtensionMain -lextension -framework SafariServices -o "$web/Contents/MacOS/ZapYouTube"
"${swift[@]}" App.swift -o "$app/Contents/MacOS/ZapSafari"
codesign --force --sign - --entitlements .build/rules.plist "$ext"
codesign --force --sign - --entitlements .build/youtube.plist "$web"
codesign --force --sign - --entitlements .build/sandbox.plist "$app"
codesign --verify --deep --strict --verbose=2 "$app"
"${swift[@]}" Rules.swift RulesTest.swift -o .build/rulestest
.build/rulestest
"${swift[@]}" YouTubeHandler.swift YouTubeHandlerTest.swift -framework SafariServices -o .build/youtubetest
.build/youtubetest
if [[ "${CHECK_RULES:-1}" = 1 ]]; then
    xcrun clang -framework WebKit -framework Foundation -fobjc-arc RuleCheck.m -o .build/check
    .build/check "$PWD/.build/merged.json" "$PWD/.build/store"
fi
ditto -ck --norsrc --keepParent "$app" dist/Zap-Safari.zip
unzip -tq dist/Zap-Safari.zip
python3 -B verify.py
if [[ "${CHECK_PLAYER:-0}" = 1 ]]; then
    xcrun clang -framework WebKit -framework Cocoa -fobjc-arc PlayerCheck.m -o .build/player-check
    .build/player-check "$web/Contents/Resources"
    .build/player-check "$web/Contents/Resources" --streaming
    .build/player-check "$web/Contents/Resources" --article
    .build/player-check "$web/Contents/Resources" --article-off
    .build/player-check "$web/Contents/Resources" --article-toggle
    .build/player-check "$web/Contents/Resources" --reader
    .build/player-check "$web/Contents/Resources" --reader-headline
    .build/player-check "$web/Contents/Resources" --reader-manual
    .build/player-check "$web/Contents/Resources" --reader-off
fi
