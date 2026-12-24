from __future__ import annotations

import json
import logging
import subprocess
import sys
import threading
import time
from typing import Any

from ..core.config import BACKEND_DIR
from ..core.errors import AppError
from . import release
from .urls import Target

log = logging.getLogger("inspect")
_slots = threading.BoundedSemaphore(3)
_lock = threading.Lock()
_cache: dict[tuple[str, str], tuple[float, dict[str, Any]]] = {}
KEEP_SECONDS = 3600
FRESH_SECONDS = {"video": 600, "playlist": 60}  # Una playlist puede cambiar en cualquier momento.


def cached(kind: str, source_id: str, max_age: float = KEEP_SECONDS) -> dict[str, Any] | None:
    with _lock:
        entry = _cache.get((kind, source_id))
    return entry[1] if entry and time.monotonic() - entry[0] < max_age else None


def forget() -> None:
    """Con otras cookies, YouTube puede enseñar cosas distintas."""
    with _lock:
        _cache.clear()


def inspect(target: Target, max_age: float | None = None) -> dict[str, Any]:
    if hit := cached(target.kind, target.id, FRESH_SECONDS[target.kind] if max_age is None else max_age):
        return hit
    if not _slots.acquire(timeout=60):
        raise AppError("Hay demasiadas consultas a la vez. Prueba de nuevo en unos segundos.", 503)
    try:
        done = subprocess.run(
            [sys.executable, "-m", "app.downloads.inspect_cli"],
            input=json.dumps({"kind": target.kind, "url": target.url}),
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=90,
            cwd=BACKEND_DIR,
            env=release.child_env(),
        )
        result = json.loads(done.stdout)
    except subprocess.TimeoutExpired:
        raise AppError("YouTube ha tardado demasiado en responder. Inténtalo otra vez.", 504) from None
    except ValueError:
        log.error("La vista previa ha fallado: %s", done.stderr[-2000:])
        raise AppError("No se ha podido leer el enlace. Revisa los registros del servidor.", 500) from None
    finally:
        _slots.release()
    if error := result.get("error"):
        raise AppError(error, 422)
    with _lock:
        now = time.monotonic()
        for key in [k for k, (when, _) in _cache.items() if now - when > KEEP_SECONDS]:
            del _cache[key]
        _cache[(target.kind, target.id)] = (now, result["result"])
    return result["result"]
