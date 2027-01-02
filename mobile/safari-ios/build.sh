#!/bin/bash
set -eu -o pipefail
cd "$(dirname "$0")"
export LC_ALL=C
if [[ -z "${DEVELOPER_DIR:-}" && ! -x "$(xcode-select -p)/usr/bin/xcodebuild" && -d /Applications/Xcode16.2.app ]]; then
    export DEVELOPER_DIR=/Applications/Xcode16.2.app/Contents/Developer
fi
build="${ZAP_BUILD_DIR:-$PWD/build}"
derived="$build/DerivedData"
# The device SDK is sufficient. A simulator runtime is optional.
xcodebuild -project Zap.xcodeproj -target Zap -configuration Release -sdk iphoneos \
    SYMROOT="$derived/Build/Products" OBJROOT="$derived/Build/Intermediates.noindex" \
    SHARED_PRECOMPS_DIR="$derived/PCH" CLANG_MODULE_CACHE_PATH="$derived/ModuleCache.noindex" \
    DEPLOYMENT_POSTPROCESSING=YES STRIP_INSTALLED_PRODUCT=YES \
    CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO COMPILER_INDEX_STORE_ENABLE=NO build
app="$derived/Build/Products/Release-iphoneos/Zap.app"
/usr/bin/python3 -I -B verify.py "$app"
if [[ "${CHECK_RULES:-0}" == 1 ]]; then
    mkdir -p "$build/RuleStore"
    xcrun --sdk macosx clang -framework WebKit -framework Foundation -fobjc-arc \
        ../../safari/RuleCheck.m -o "$build/RuleCheck"
    "$build/RuleCheck" "$app/PlugIns/ZapRules.appex/blockerList.json" "$build/RuleStore"
    xcrun --sdk macosx clang -framework WebKit -framework Cocoa -fobjc-arc \
        Web/ContentCheck.m -o "$build/ContentCheck"
    "$build/ContentCheck" "$app/PlugIns/ZapWeb.appex"
fi
printf 'Unsigned build %s\n' "$app"
xcrun --sdk macosx swiftc -module-cache-path "$derived/HostModuleCache" Web/BrowserHandler.swift Web/FeedCheck.swift -o "$build/FeedCheck"
"$build/FeedCheck"
