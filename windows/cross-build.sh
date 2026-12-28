#!/bin/sh
set -eu
cd "$(dirname "$0")"
: "${MINGW_BIN:?Set MINGW_BIN to the bin directory of LLVM-MinGW}"
mkdir -p dist
mkdir -p build
if command -v shasum >/dev/null 2>&1; then
    hash=$(LC_ALL=C shasum -a 256 ../.build/dns/ZapDNS.exe)
else
    hash=$(sha256sum ../.build/dns/ZapDNS.exe)
fi
printf '%s\n' "${hash%% *}" > build/worker.sha256
"$MINGW_BIN/x86_64-w64-mingw32-windres" Zap.rc -O coff -o build/Zap.res
"$MINGW_BIN/x86_64-w64-mingw32-clang++" -std=c++17 -O2 -s -Wall -Wextra -Werror -municode -mwindows -static \
   Zap.cpp build/Zap.res -o dist/Zap.exe -lcomctl32 -lole32 -loleaut32 -ldwmapi -luuid -ladvapi32 -lshell32 -lgdi32 -lshcore -lbcrypt -ldnsapi
