"""Lo que el editor necesita para dibujar: fotogramas, forma de onda y, si hace falta, una versión ligera."""

from __future__ import annotations

import array
import json
import logging
import os
import sqlite3
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path

from ..core import db, settings
from ..core.config import get_config
from ..core.errors import AppError
from ..core.files import ensure_free_space, media_path
from ..worker import cleanup, jobs
from . import ffmpeg

log = logging.getLogger("assets")
PEAKS_PER_SECOND = 50
_RATE = 8000
_slots = threading.Semaphore(3)
_locks: dict[str, threading.Lock] = {}
_locks_guard = threading.Lock()


def _lock(key: str) -> threading.Lock:
    with _locks_guard:
        if len(_locks) > 500:
            _locks.clear()
        return _locks.setdefault(key, threading.Lock())


def _cache(media_id: str) -> Path:
    folder = cleanup.cache_dir(media_id)
    folder.mkdir(parents=True, exist_ok=True)
    return folder


def frame(media_id: str, relative: str, at: float, exact: bool) -> Path:
    """Fotograma pequeño. Sin `exact` da el fotograma clave anterior, que es mucho más rápido."""
    target = _cache(media_id) / f"f{int(at * 1000)}{'x' if exact else ''}.jpg"
    if target.exists():
        return target
    partial = target.with_name(f"{uuid.uuid4().hex}.jpg")
    source = media_path(relative)
    index = ffmpeg.details(source)["video"]
    if index is None:
        raise AppError("Este archivo no tiene imagen.", 404)
    speed = [] if exact else ["-noaccurate_seek", "-skip_frame", "nokey"]
    with _slots:
        try:
            ffmpeg.run([*speed, "-ss", f"{at:.3f}", "-i", str(source), "-map", f"0:{index}", "-frames:v", "1",
                        "-vf", "scale=-2:120", "-q:v", "5", str(partial)])  # fmt: skip
            if not partial.exists():
                raise AppError("Sin fotograma en ese punto.", 404)
            os.replace(partial, target)
        except ffmpeg.FfmpegError as error:
            log.warning("Sin fotograma: %s", error)
            raise AppError("No se ha podido leer el fotograma.", 404) from error
        except PermissionError:
            if not target.exists():  # En Windows, otra petición puede estar enviando el mismo.
                raise
        finally:
            partial.unlink(missing_ok=True)
    return target


def _peaks(source: Path, index: int) -> bytes:
    """Volumen máximo de cada tramo, de 0 a 255."""
    command = [get_config().tool("ffmpeg"), "-v", "error", "-nostdin", "-i", str(source), "-map", f"0:{index}",
               "-af", f"aresample={_RATE}:async=1:first_pts=0", "-ac", "1", "-f", "s16le", "-"]  # fmt: skip
    size = _RATE // PEAKS_PER_SECOND * 2
    result = bytearray()
    with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, bufsize=size * 256) as process:
        assert process.stdout
        while chunk := process.stdout.read(size):
            samples = array.array("h", chunk[: len(chunk) // 2 * 2])
            if sys.byteorder == "big":
                samples.byteswap()
            if samples:
                result.append(min(max(max(samples), -min(samples)) >> 7, 255))
    if process.returncode:
        raise AppError("No se ha podido leer el sonido.", 404)
    return bytes(result)


def waveform(media_id: str, relative: str) -> Path:
    target = _cache(media_id) / "wave"
    with _lock(media_id):
        if not target.exists():
            source = media_path(relative)
            index = ffmpeg.details(source)["audio"]
            partial = target.with_suffix(".partial")
            partial.write_bytes(_peaks(source, index) if index is not None else b"")
            os.replace(partial, target)
    return target


# --- Versión ligera ---------------------------------------------------------------------------


def request_proxy(media_id: str) -> None:
    """Pide una copia que cualquier navegador pueda reproducir. Solo para verla: se exporta desde el original."""
    if (cleanup.cache_dir(media_id) / "proxy.mp4").exists():
        return
    with db.transaction() as conn:
        media = conn.execute("SELECT * FROM media WHERE id = ? AND kind IN ('video', 'audio')", (media_id,)).fetchone()
        if media is None:
            raise AppError("Este archivo ya se ha borrado.", 404)
        old = conn.execute(
            "SELECT jobs.id, status FROM jobs JOIN job_sources ON job_id = jobs.id WHERE kind = 'proxy' AND job_sources.media_id = ?",
            (media_id,),
        ).fetchone()
        if old and old["status"] in jobs.ACTIVE:
            return
        if old:
            conn.execute("DELETE FROM jobs WHERE id = ?", (old["id"],))
        info = {"title": media["title"], "channel": media["channel"], "duration": media["duration"]}
        # Alguien la está esperando con el editor abierto: va antes que las descargas pendientes.
        first = conn.execute("SELECT MIN(created_at) FROM jobs WHERE status = 'queued'").fetchone()[0]
        when = min(time.time(), first - 0.001) if first else time.time()
        options = {"kind": media["kind"], "media_id": media_id}
        job_id = jobs.insert(conn, "proxy", media["source_url"] or "", options, info, when)
        conn.execute("INSERT INTO job_sources(job_id, media_id) VALUES (?, ?)", (job_id, media_id))


def run_proxy(job: sqlite3.Row) -> None:
    media_id = json.loads(job["options"])["media_id"]
    with db.connect() as conn:
        media = conn.execute("SELECT * FROM media WHERE id = ?", (media_id,)).fetchone()
    if media is None:
        jobs.finish(job["id"], "failed", "El archivo original ya se ha borrado.")
        return
    partial = _cache(media_id) / "proxy.partial.mp4"
    try:
        ensure_free_space(int((media["duration"] or 0) * 250_000), int(settings.load().min_free_gb * 1e9))
        source = media_path(media["path"])
        info = ffmpeg.details(source)
        args = ["-i", str(source)]
        if info["video"] is not None:
            args += ["-map", f"0:{info['video']}"]
            if info["vcodec"] == "h264" and info["pix_fmt"] == "yuv420p" and min(info["width"], info["height"]) <= 1080:
                args += ["-c:v", "copy"]
            else:
                tone = f"{ffmpeg.TONEMAP}," if info["hdr"] else ""
                args += ["-vf", tone + "scale='if(gt(iw,ih),-2,min(720,iw))':'if(gt(iw,ih),min(720,ih),-2)',format=yuv420p",
                         "-c:v", "libx264", "-preset", "veryfast", "-crf", "24", "-g", "60"]  # fmt: skip
        if info["audio"] is not None:
            args += ["-map", f"0:{info['audio']}", "-c:a", "aac", "-b:a", "160k", "-ac", "2"]
        progress = jobs.Reporter(job["id"], "exporting")
        ffmpeg.run([*args, "-movflags", "+faststart", str(partial)], media["duration"] or 0, progress)
        os.replace(partial, partial.with_name("proxy.mp4"))
        # Es algo interno: al terminar no deja rastro en la cola.
        with db.connect() as conn:
            conn.execute("DELETE FROM jobs WHERE id = ?", (job["id"],))
    except AppError as error:
        jobs.finish(job["id"], "failed", error.message)
    except ffmpeg.FfmpegError as error:
        log.error("ffmpeg: %s", error)
        jobs.finish(job["id"], "failed", "No se ha podido preparar la versión ligera de este archivo.")
    finally:
        partial.unlink(missing_ok=True)
