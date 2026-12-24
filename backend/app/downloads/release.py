"""Versiones de yt-dlp. YouTube cambia a menudo y hay que actualizarlo sin tocar el resto de la aplicación.

Cada versión se instala en su propia carpeta de datos, se comprueba y solo entonces se activa cambiando
un puntero: una actualización fallida o cortada a medias deja todo como estaba. Los subprocesos usan la
versión activa; las descargas en marcha terminan con la que empezaron.

    python -m app.downloads.release      Busca e instala la última versión.
"""

from __future__ import annotations

import json
import logging
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.request
import uuid
from importlib import metadata
from pathlib import Path
from typing import Any

from ..core.config import BACKEND_DIR, get_config
from ..core.errors import AppError
from ..core.files import lock_file, write_private

log = logging.getLogger("yt-dlp")
INDEX = "https://pypi.org/pypi/yt-dlp/json"
STALE_SECONDS = 900
_CHECK = "import yt_dlp, yt_dlp_ejs, sys; yt_dlp.YoutubeDL({'quiet': True}); sys.stdout.write(yt_dlp.version.__version__)"


def _root() -> Path:
    return get_config().data_dir / "ytdlp"


def _key(version: str) -> tuple[int, ...]:
    return tuple(int(n) for n in re.findall(r"\d+", version))


def _version_in(folder: Path) -> str:
    return next((d.version for d in metadata.distributions(name="yt-dlp", path=[str(folder)])), "0")


def _pointed() -> Path | None:
    try:
        folder = _root() / (_root() / "current").read_text("utf-8").strip()
    except OSError:
        return None
    return folder if folder.is_dir() and folder.parent == _root() else None


def active() -> Path | None:
    """Carpeta de la versión actualizada, o None si la que trae la aplicación es igual o más nueva."""
    folder = _pointed()
    return folder if folder and _key(_version_in(folder)) > _key(metadata.version("yt-dlp")) else None


def version() -> str:
    folder = active()
    return _version_in(folder) if folder else metadata.version("yt-dlp")


def _env(folder: Path | None) -> dict[str, str]:
    env = dict(os.environ)
    if folder:
        env["PYTHONPATH"] = os.pathsep.join(filter(None, [str(folder), env.get("PYTHONPATH")]))
    return env


def child_env() -> dict[str, str]:
    """Entorno de los subprocesos que usan yt-dlp."""
    return _env(active())


def _deno_in(folder: Path) -> Path:
    return folder / "bin" / ("deno.exe" if os.name == "nt" else "deno")


def deno_path() -> str:
    folder = active()
    return str(_deno_in(folder)) if folder and _deno_in(folder).exists() else get_config().deno_path


def _run(command: list[str], env: dict[str, str], timeout: float) -> str:
    done = subprocess.run(
        command, env=env, cwd=BACKEND_DIR, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout
    )
    if done.returncode:
        raise RuntimeError(done.stderr[-2000:])
    return done.stdout.strip()


def latest() -> str:
    with urllib.request.urlopen(INDEX, timeout=20) as answer:
        found = json.load(answer)["info"]["version"]
    if not re.fullmatch(r"\d+(\.\d+)+", found):
        raise ValueError(f"Versión inesperada: {found!r}")
    return found


def install(wanted: str) -> None:
    root = _root()
    root.mkdir(parents=True, exist_ok=True)
    folder = root / f"{wanted}-{uuid.uuid4().hex[:6]}"
    try:
        # Solo paquetes ya compilados: instalar no ejecuta código ajeno.
        _run([sys.executable, "-m", "pip", "install", "--quiet", "--disable-pip-version-check", "--no-cache-dir",
              "--only-binary", ":all:", "--target", str(folder), f"yt-dlp[default,deno]=={wanted}"], dict(os.environ), 600)  # fmt: skip
        if (got := _run([sys.executable, "-c", _CHECK], _env(folder), 60)) != _version_in(folder):
            raise RuntimeError(f"La comprobación ha cargado la versión {got}")
        _run([str(_deno_in(folder)), "--version"], dict(os.environ), 60)
    except BaseException:
        shutil.rmtree(folder, ignore_errors=True)
        raise
    previous = _pointed()
    write_private(root / "current", folder.name)
    for other in root.iterdir():
        # La anterior se conserva: puede haber descargas en marcha que la estén usando.
        if other.is_dir() and other not in (folder, previous):
            shutil.rmtree(other, ignore_errors=True)


def _save(state: str, message: str = "") -> None:
    write_private(_root() / "status.json", json.dumps({"state": state, "message": message, "at": time.time()}))


def status() -> dict[str, Any]:
    try:
        saved = json.loads((_root() / "status.json").read_text("utf-8"))
    except (OSError, ValueError):
        saved = {"state": "idle", "message": "", "at": None}
    if saved["state"] == "running" and time.time() - saved["at"] > STALE_SECONDS:
        saved |= {"state": "failed", "message": "La actualización se interrumpió. Prueba otra vez."}
    return {"version": version(), **saved}


def update() -> bool:
    """Devuelve False si algo ha fallado; en ese caso sigue activa la versión de antes."""
    _root().mkdir(parents=True, exist_ok=True)
    try:
        lock = lock_file(_root() / "lock")
    except BlockingIOError:
        log.info("Ya hay otra actualización en marcha")
        return True
    with lock:
        _save("running")
        before = version()
        try:
            wanted = latest()
            if _key(wanted) <= _key(before):
                _save("done", "Ya tenías la última versión.")
                return True
            install(wanted)
        except Exception as error:
            log.error("No se ha podido actualizar yt-dlp: %s", error)
            offline = isinstance(error, OSError)
            reason = "No se ha podido consultar la última versión." if offline else "La versión nueva no se ha podido instalar."
            _save("failed", f"{reason} Sigue funcionando la {before}.")
            return False
        log.info("yt-dlp actualizado de %s a %s", before, wanted)
        _save("done", f"Actualizado de la {before} a la {wanted}.")
        return True


def update_in_background() -> None:
    if status()["state"] == "running":
        raise AppError("Ya se está actualizando.", 409)
    _save("running")
    threading.Thread(target=update, daemon=True).start()


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    sys.exit(0 if update() else 1)
