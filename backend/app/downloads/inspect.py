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
from .urls import Target

log = logging.getLogger("inspect")
_slots = threading.BoundedSemaphore(3)
_lock = threading.Lock()
_cache: dict[str, tuple[float, dict[str, Any]]] = {}
CACHE_SECONDS = 600


def cached(video_id: str) -> dict[str, Any] | None:
    with _lock:
        entry = _cache.get(video_id)
    return entry[1] if entry and time.monotonic() - entry[0] < CACHE_SECONDS else None


def inspect_video(target: Target) -> dict[str, Any]:
    if hit := cached(target.id):
        return hit
    if not _slots.acquire(timeout=60):
        raise AppError("Hay demasiadas consultas a la vez. Prueba de nuevo en unos segundos.", 503)
    try:
        done = subprocess.run(
            [sys.executable, "-m", "app.downloads.inspect_cli"],
            input=json.dumps({"url": target.url}),
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=90,
            cwd=BACKEND_DIR,
        )
        result = json.loads(done.stdout)
    except subprocess.TimeoutExpired:
        raise AppError("YouTube ha tardado demasiado en responder. Inténtalo otra vez.", 504) from None
    except ValueError:
        log.error("La vista previa ha fallado: %s", done.stderr[-2000:])
        raise AppError("No se ha podido leer el vídeo. Revisa los registros del servidor.", 500) from None
    finally:
        _slots.release()
    if error := result.get("error"):
        raise AppError(error, 422)
    with _lock:
        now = time.monotonic()
        for key in [k for k, (when, _) in _cache.items() if now - when > CACHE_SECONDS]:
            del _cache[key]
        _cache[target.id] = (now, result["video"])
    return result["video"]
