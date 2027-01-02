"""Generate the Safari pack in an isolated staging tree during the iOS build."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]


def build(output):
    if not __debug__:
        raise RuntimeError("Rule generation requires assertions.")
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="zap-ios-") as temporary:
        stage = Path(temporary)
        for name in ("browser", "shared"):
            (stage / name).symlink_to(ROOT / name, target_is_directory=True)
        generator = stage / "safari" / "generate.py"
        generator.parent.mkdir()
        shutil.copyfile(ROOT / "safari" / "generate.py", generator)
        subprocess.run([sys.executable, "-I", "-B", generator], check=True)
        pack = generator.parent / ".build"
        source = pack / "blockerList.json"
        count = len(json.loads(source.read_bytes()))
        shutil.copyfile(source, output / source.name)
        (output / "rule-count.txt").write_text(str(count), encoding="ascii")
        notice = (pack / "NOTICE.txt").read_text(encoding="utf-8")
        (output / "NOTICE.txt").write_text(notice, encoding="utf-8")


if __name__ == "__main__":
    build(Path(sys.argv[1]))
