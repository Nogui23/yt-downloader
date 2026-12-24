"""Prepara el paquete para el servidor: código, web ya compilada y scripts. Funciona en Windows y en Linux.

    python deploy/package.py        Crea descargador.tar.gz en la carpeta del proyecto.
"""

import io
import shutil
import subprocess
import sys
import tarfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FOLDER = "descargador"


def git(*args: str) -> str:
    return subprocess.run(["git", *args], cwd=ROOT, check=True, capture_output=True, encoding="utf-8").stdout


def main() -> None:
    npm = shutil.which("npm")
    if not npm:
        sys.exit("Hace falta Node 22 o posterior para compilar la web.")
    if not (ROOT / "frontend" / "node_modules").is_dir():
        subprocess.run([npm, "ci"], cwd=ROOT / "frontend", check=True)
    subprocess.run([npm, "run", "build"], cwd=ROOT / "frontend", check=True)

    # Solo lo que git conoce: nunca descargas, cookies ni la base de datos.
    files = [ROOT / name for name in git("ls-files", "-z", "--cached", "--others", "--exclude-standard", "backend", "deploy", "README.md").split("\0") if name]
    files += [path for path in (ROOT / "frontend" / "dist").rglob("*") if path.is_file()]
    version = time.strftime("%Y%m%d-%H%M%S-") + git("rev-parse", "--short", "HEAD").strip()

    target = ROOT / "descargador.tar.gz"
    with tarfile.open(target, "w:gz") as tar:

        def add(name: str, data: bytes, mode: int) -> None:
            info = tarfile.TarInfo(f"{FOLDER}/{name}")
            info.size, info.mode, info.mtime = len(data), mode, int(time.time())
            tar.addfile(info, io.BytesIO(data))

        add("VERSION", f"{version}\n".encode(), 0o644)
        for path in sorted(files):
            name = path.relative_to(ROOT).as_posix()
            if not path.is_file() or name.startswith("backend/tests/"):
                continue
            data = path.read_bytes()
            if path.suffix in (".sh", ".service", ".timer", ".conf", ".py", ".txt"):
                data = data.replace(b"\r\n", b"\n")
            add(name, data, 0o755 if path.suffix == ".sh" else 0o644)
    print(f"\n{target.name}: versión {version}, {target.stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
