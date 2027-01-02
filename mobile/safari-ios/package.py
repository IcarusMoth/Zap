"""Bundle the Xcode sources and only the filter-generator inputs, without signing data."""
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo
import re
import stat
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import web

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / ".build/ios81/Zap-Safari-Xcode.zip"


def package():
    # Explicit list. Never include developer profiles, user data, build state, or other apps.
    files = [
        "mobile/safari-ios/" + path for path in (
            ".gitignore", "README.md", "Settings.xcconfig", "App/Zap.swift", "App/Info.plist",
            "App/Icon60@2x.png", "App/Icon60@3x.png", "App/Icon76@2x.png", "App/Icon83.5@2x.png",
            "Web/BrowserHandler.swift", "Web/FeedCheck.swift", "Web/ContentCheck.m", "Web/Info.plist", "web.py", "package.py", "test.cjs",
            "Blocker/Handler.swift", "Blocker/Info.plist", "build.sh", "verify.py", "rules.py",
            "Zap.xcodeproj/project.pbxproj", "Zap.xcodeproj/xcshareddata/xcschemes/Zap.xcscheme")
    ]
    files.extend(["safari/generate.py", "safari/RuleCheck.m", "browser/build.py",
                  "browser/streaming.py", "browser/src/policy.js"])
    files.extend("shared/" + path for path in (
        "NOTICE.txt", "maximum.txt", "maximum.sha256", "expanded.txt", "expanded.sha256",
        "sources.sha256", "suffixes.txt", "easylist.txt.gz", "thirdparty.txt.gz"))
    files = sorted(set(files + web.INPUTS))
    OUT.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=OUT.parent) as folder:
        dest = Path(folder) / OUT.name
        with ZipFile(dest, "w") as out:
            for name in files:
                path = ROOT / name
                data = path.read_bytes()
                if not path.is_file() or path.is_symlink() or re.search(
                    rb"/Users/[a-zA-Z0-9_.-]+/|/private/var/folders/[a-z0-9-]+/|BEGIN [A-Z0-9 ]*PRIVATE KEY", data):
                    raise ValueError("Unexpected build input " + name)
                if path.suffix in {".pbxproj", ".xcconfig"} and re.search(
                    rb"(?i)(DevelopmentTeam|DEVELOPMENT_TEAM|PROVISIONING_PROFILE\S*)\s*=\s*[^;\s]", data):
                    raise ValueError("Remove local signing identifiers before packaging")
                record = ZipInfo("Zap-Safari/" + name, (1980, 1, 1, 0, 0, 0))
                record.create_system = 3
                record.external_attr = (stat.S_IFREG | (0o755 if name.endswith(".sh") else 0o644)) << 16
                out.writestr(record, data, compress_type=ZIP_DEFLATED, compresslevel=9)
        dest.replace(OUT)
    print("Built", OUT.relative_to(ROOT))


if __name__ == "__main__":
    package()
