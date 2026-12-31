#!/bin/bash
# Resolve from the repository root, with a pinned digest even for a cached copy.
set -euo pipefail
name=bcprov-jdk15to18-1.87.jar
jar="$PWD/.build/mobile/$name"
mkdir -p "$PWD/.build/mobile"
check() {
    python3 - "$1" <<'PY'
import hashlib,sys
from pathlib import Path
digest = hashlib.sha256(Path(sys.argv[1]).read_bytes()).hexdigest()
if digest != '0f1ae1e90adbdf1804f53c5bd3b5e43085ae367c0bd82f1035911a810d9e796d':
    raise SystemExit('Bad checksum for the signature verification library')
PY
}
if [[ ! -f "$jar" ]]; then
    stage=$(mktemp "$jar.XXXXXXXX")
    trap 'rm -f "$stage"' EXIT
    curl -q -fsSL --proto '=https' --proto-redir '=https' --retry 2 --max-time 90 \
        "https://repo.maven.apache.org/maven2/org/bouncycastle/bcprov-jdk15to18/1.87/$name" -o "$stage"
    check "$stage"
    mv "$stage" "$jar"
fi
check "$jar"
echo "$jar"
