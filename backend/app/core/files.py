"""Nombres de archivo seguros y rutas que nunca salen de la carpeta de medios."""

from __future__ import annotations

import os
import re
import shutil
import time
import unicodedata
import uuid
from pathlib import Path
from typing import IO

from .config import get_config
from .errors import AppError

_FORBIDDEN = re.compile(r'[<>:"/\\|?*\x00-\x1f\x7f]')
_RESERVED = re.compile(r"^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$", re.I)
MAX_NAME_BYTES = 180  # Deja margen para sufijos y extensión bajo el límite habitual de 255.


def safe_name(name: str, fallback: str = "archivo") -> str:
    name = unicodedata.normalize("NFC", name)
    # Fuera caracteres de control y de formato invisibles (p. ej. cambios de dirección del texto).
    name = "".join(c for c in name if unicodedata.category(c) not in ("Cc", "Cf", "Cs") or c == "\u200d")
    name = _FORBIDDEN.sub(" ", name)
    name = re.sub(r"\s+", " ", name).strip(" .")
    name = name.encode("utf-8")[:MAX_NAME_BYTES].decode("utf-8", "ignore").strip(" .")
    if not name:
        return fallback
    return f"_{name}" if _RESERVED.match(name) else name


def media_path(relative: str) -> Path:
    """Convierte una ruta guardada en absoluta, comprobando que sigue dentro de la carpeta de medios."""
    root = get_config().media_dir.resolve()
    path = (root / relative).resolve()
    if path == root or not path.is_relative_to(root):
        raise AppError("Ruta no permitida.", 403)
    return path


def place_file(source: Path, stem: str, suffix: str, folder: str = "") -> str:
    """Mueve `source` a la carpeta de medios sin sobrescribir nada y devuelve la ruta relativa."""
    root = get_config().media_dir.resolve()
    target_dir = media_path(folder) if folder else root
    target_dir.mkdir(parents=True, exist_ok=True)
    stem = safe_name(stem)
    number = 1
    while True:
        name = f"{stem}{suffix}" if number == 1 else f"{stem} ({number}){suffix}"
        target = target_dir / name
        try:
            # Reserva el nombre de forma atómica: puede haber varios trabajos terminando a la vez.
            os.close(os.open(target, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o664))
            break
        except FileExistsError:
            number += 1
    partial = target_dir / f".{uuid.uuid4().hex}.partial"
    try:
        # Los medios pueden estar en otro disco (NAS): se copia aparte y se renombra al final.
        shutil.move(source, partial)
        os.replace(partial, target)
    except BaseException:
        partial.unlink(missing_ok=True)
        target.unlink(missing_ok=True)
        raise
    return target.relative_to(root).as_posix()


def ensure_free_space(needed: int, min_free: int) -> None:
    """`needed` son bytes finales; durante el proceso se necesita sitio para temporales y resultado."""
    config = get_config()
    tmp, media = config.tmp_dir, config.media_dir
    same_disk = tmp.stat().st_dev == media.stat().st_dev
    checks = [(tmp, needed * 2 if not same_disk else int(needed * 2.2)), (media, needed)]
    for folder, amount in checks:
        free = shutil.disk_usage(folder).free
        if free - amount < min_free:
            raise AppError(
                f"No hay espacio suficiente: quedan {free / 1e9:.1f} GB libres y hacen falta unos "
                f"{amount / 1e9:.1f} GB, además del margen de {min_free / 1e9:.1f} GB configurado en Ajustes.",
                507,
            )


def lock_file(path: Path) -> IO[str]:
    """Bloqueo entre procesos, que se libera solo al cerrarlo o al morir el proceso. Si ya está cogido, BlockingIOError."""
    handle = open(path, "a+")  # noqa: SIM115
    try:
        if os.name == "nt":
            import msvcrt

            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError as error:
        handle.close()
        raise BlockingIOError(str(path)) from error
    return handle


def write_private(path: Path, content: str) -> None:
    """Escribe un archivo legible solo por el usuario del servicio."""
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    partial = path.with_name(f".{path.name}.{uuid.uuid4().hex}")
    fd = os.open(partial, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(content)
    for attempt in range(20):
        try:
            os.replace(partial, path)
            return
        except PermissionError:
            # En Windows no se puede reemplazar un archivo justo mientras otro proceso lo lee.
            if os.name != "nt" or attempt == 19:
                partial.unlink(missing_ok=True)
                raise
            time.sleep(0.05)
