"""Compare all files served over public HTTPS with the checked workflow output."""
from pathlib import Path
import subprocess
import sys
import time
import build
import publish


def verify(folder):
    for name in publish.ASSETS:
        expected = (folder / name).read_bytes()
        for attempt in range(4):
            response = subprocess.run(
                ["curl", "-q", "-fsSL", "--proto", "=https", "--proto-redir", "=https",
                 "--max-time", "30", "--max-filesize", "2000000", build.BASE + name],
                stdout=subprocess.PIPE, timeout=40)
            if response.returncode == 0 and response.stdout == expected:
                print("Verified public download", name)
                break
            if attempt == 3:
                raise RuntimeError("Public download failed validation: " + name)
            time.sleep(3 * (attempt + 1))


if __name__ == "__main__":
    verify(Path(sys.argv[1]))
