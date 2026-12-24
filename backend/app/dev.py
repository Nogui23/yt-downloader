"""Arranca web y worker juntos para desarrollo: python -m app.dev"""

from __future__ import annotations

import subprocess
import sys

from .core.config import BACKEND_DIR


def main() -> None:
    worker = subprocess.Popen([sys.executable, "-m", "app.worker.main"], cwd=BACKEND_DIR)
    try:
        subprocess.run([sys.executable, "-m", "app.main"], cwd=BACKEND_DIR)
    except KeyboardInterrupt:
        pass
    finally:
        worker.terminate()


if __name__ == "__main__":
    main()
