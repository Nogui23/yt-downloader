"""Descarga de un vídeo, de principio a fin. Se ejecuta en su propio proceso."""

from __future__ import annotations

import json
import logging
import shutil
import sqlite3
import threading
import time
import uuid
from pathlib import Path
from typing import Any

from ..core import db, settings
from ..core.config import get_config
from ..core.errors import AppError
from ..core.files import ensure_free_space, media_path, place_file
from ..media.probe import make_thumbnail, probe
from ..worker import groups, jobs
from . import messages
from .formats import DownloadOptions, estimate, pick
from .inspect_cli import check_live
from .ytdlp import EMBEDS_THUMBNAIL, Logger, base_options, download_options, embeds_subtitles, output_suffix

log = logging.getLogger("download")


# Pasos de ffmpeg que reescriben el archivo entero, y por tanto tardan.
HEAVY = {"Merger", "ExtractAudio", "EmbedSubtitle", "Metadata", "EmbedThumbnail"}


class Progress:
    """Une el progreso de las pistas de vídeo y audio en un solo porcentaje, y después el de ffmpeg."""

    def __init__(self, job_id: str, expected: list[int | None], workdir: Path | None = None, passes: int = 1, converted: int | None = None):
        self.job_id = job_id
        self.expected = expected
        self.finished = 0
        self.stream = 0
        self.last = 0.0
        self.speed: float | None = None
        self.workdir = workdir
        self.passes = max(passes, 1)  # Sin contar la conversión, que lleva su propio porcentaje.
        self.converted = converted  # Tamaño previsto del audio convertido.
        self.passed = 0
        self.stage = ""
        self.started = 0.0
        self.stop = threading.Event()
        self.watcher: threading.Thread | None = None

    def compute(self, event: dict[str, Any]) -> dict[str, Any]:
        done = event.get("downloaded_bytes") or 0
        current = event.get("total_bytes") or event.get("total_bytes_estimate")
        if not current and self.stream < len(self.expected):
            current = self.expected[self.stream]
        rest = self.expected[self.stream + 1 :]
        total = self.finished + current + sum(r or 0 for r in rest) if current else None
        downloaded = self.finished + done
        if speed := event.get("speed"):
            # La velocidad instantánea da saltos; suavizada, el tiempo restante no baila.
            self.speed = speed if self.speed is None else 0.8 * self.speed + 0.2 * speed
        return {
            "stage": "downloading",
            "downloaded": int(downloaded),
            "total": int(total) if total else None,
            "progress": min(downloaded / total, 1) if total else None,
            "speed": self.speed,
            "eta": max(total - downloaded, 0) / self.speed if total and self.speed else None,
        }

    def download_hook(self, event: dict[str, Any]) -> None:
        now = time.monotonic()
        ended = event["status"] == "finished"
        if event["status"] == "downloading" and now - self.last < 0.5:
            return
        self.last = now
        fields = self.compute(event)
        if ended:
            self.finished += event.get("total_bytes") or event.get("downloaded_bytes") or 0
            self.stream += 1
        jobs.update_running(self.job_id, **fields)

    def postprocessor_hook(self, event: dict[str, Any]) -> None:
        name = event["postprocessor"]
        if name not in HEAVY:
            return
        stage = "converting" if name == "ExtractAudio" else "processing"
        if event["status"] == "started":
            if stage != self.stage:
                self.stage, self.started = stage, time.monotonic()
                jobs.update_running(self.job_id, stage=stage, progress=0, speed=None, eta=None)
            if self.workdir and self.watcher is None:
                self.watcher = threading.Thread(target=self._watch, daemon=True)
                self.watcher.start()
        elif event["status"] == "finished" and stage == "processing":
            self.passed += 1

    def processed(self) -> float:
        """Parte hecha del paso actual, según lo que ya ha escrito ffmpeg."""
        assert self.workdir
        converting = self.stage == "converting"
        expected = self.converted if converting and self.converted else self.finished
        written = 0
        for path in self.workdir.glob("media*.*" if converting else "media.temp.*"):
            # Al convertir, la pista original también está en la carpeta: solo cuenta lo empezado después.
            if converting and path.suffix not in (".mp3", ".flac", ".wav") and ".temp." not in path.name:
                continue
            try:
                written = max(written, path.stat().st_size)
            except OSError:
                pass  # ffmpeg acaba de terminar y yt-dlp lo ha renombrado.
        part = min(written / expected, 1) if expected else 0
        return min(part if converting else (self.passed + part) / self.passes, 0.99)

    def _watch(self) -> None:
        shown, stage = 0.0, self.stage
        while not self.stop.wait(0.5):
            if stage != self.stage:
                shown, stage = 0.0, self.stage
            shown = max(shown, self.processed())  # Nunca hacia atrás.
            elapsed = time.monotonic() - self.started
            jobs.update_running(self.job_id, progress=shown, eta=elapsed / shown - elapsed if shown > 0.05 else None)

    def close(self) -> None:
        self.stop.set()
        if self.watcher:
            self.watcher.join()


def workdir_for(job_id: str) -> Path:
    return get_config().tmp_dir / f"job-{job_id}"


def find_thumbnail(workdir: Path) -> Path | None:
    images = [p for p in workdir.glob("media.*") if p.suffix in (".jpg", ".jpeg", ".png", ".webp")]
    return min(images, key=lambda p: p.suffix != ".jpg", default=None)


def fetch(job_id: str, url: str, options: DownloadOptions, workdir: Path) -> tuple[dict[str, Any], str | None]:
    """Descarga en la carpeta temporal. Devuelve los metadatos y un aviso opcional."""
    import yt_dlp

    logger = Logger()
    params = base_options(workdir, logger) | download_options(options, workdir)
    with yt_dlp.YoutubeDL(params) as ydl:
        info = ydl.extract_info(url, download=False)
        check_live(info)
        expected: list[int | None] = []
        wait = 0.0
        if options.kind != "thumbnail":
            formats, duration = info.get("formats") or [], info.get("duration")
            picked = pick(formats, options)
            if not picked:
                raise AppError("Este vídeo no está disponible en el formato elegido. Prueba con otro.")
            expected = [f.get("filesize") or f.get("filesize_approx") for f in picked]
            # YouTube obliga a dejar pasar unos segundos antes de empezar; yt-dlp los espera en silencio.
            wait = max(f.get("available_at") or 0 for f in picked) - time.time()
            size = max(sum(e or 0 for e in expected), estimate(formats, options, duration) or 0)
            ensure_free_space(size, int(settings.load().min_free_gb * 1e9))
        jobs.update_running(
            job_id,
            title=info.get("title") or info["id"],
            channel=info.get("channel") or info.get("uploader"),
            duration=info.get("duration"),
            stage="waiting" if wait > 1 else "downloading",
            eta=wait if wait > 1 else None,
            progress=0,
            downloaded=0,
            total=sum(e or 0 for e in expected) or None,
        )
        steps = {pp["key"].removeprefix("FFmpeg") for pp in params["postprocessors"]} & (HEAVY - {"ExtractAudio"})
        recoded = options.kind == "audio" and options.audio_format in ("mp3", "flac", "wav")
        progress = Progress(
            job_id,
            expected,
            workdir,
            passes=len(steps) + (len(expected) > 1),
            converted=estimate(info.get("formats") or [], options, info.get("duration")) if recoded else None,
        )
        ydl.add_progress_hook(progress.download_hook)
        ydl.add_postprocessor_hook(progress.postprocessor_hook)
        # Reutiliza los metadatos ya obtenidos para no consultar YouTube dos veces.
        try:
            info = ydl.process_ie_result(info, download=True)
        finally:
            progress.close()
        warning = None
        if options.subtitles:
            missing = [c for c in options.subtitles.langs if c not in (info.get("requested_subtitles") or {})]
            if missing:
                warning = f"Este vídeo no tiene subtítulos en: {', '.join(missing)}."
        return info, warning


def store(job: sqlite3.Row, options: DownloadOptions, info: dict[str, Any], workdir: Path, warning: str | None) -> None:
    config = get_config()
    suffix = f".{output_suffix(options)}"
    thumbnail = find_thumbnail(workdir)
    source = thumbnail if options.kind == "thumbnail" else workdir / f"media{suffix}"
    if source is None or not source.exists():
        raise AppError("La descarga ha terminado sin generar el archivo esperado.")

    if options.kind == "thumbnail":
        suffix = source.suffix
    details = probe(source)
    media_id = uuid.uuid4().hex
    has_thumbnail = bool(thumbnail and make_thumbnail(thumbnail, config.thumbs_dir / f"{media_id}.jpg"))

    if not jobs.update_running(job["id"], stage="saving", speed=None, eta=None):
        raise AppError("El trabajo se ha cancelado.")
    title = info.get("title") or info["id"]
    size = source.stat().st_size
    placed: list[str] = []
    try:
        name, folder = title, ""
        if job["group_id"]:
            group = groups.get(job["group_id"])
            name, folder = groups.numbered(group, job["position"], title), group["folder"]
        path = place_file(source, name, suffix, folder)
        placed.append(path)
        stem = Path(path).stem
        if options.kind != "thumbnail":
            if thumbnail and thumbnail.exists() and output_suffix(options) not in EMBEDS_THUMBNAIL:
                placed.append(place_file(thumbnail, stem, thumbnail.suffix, folder))
            if options.subtitles and not embeds_subtitles(options):
                for subtitle in sorted(workdir.glob("media.*.srt")):
                    placed.append(place_file(subtitle, stem, subtitle.name.removeprefix("media"), folder))
        now = time.time()
        with db.transaction() as conn:
            conn.execute(
                "INSERT INTO media(id, kind, title, channel, source_id, source_url, upload_date, path, sidecars, size,"
                " duration, width, height, vcodec, acodec, container, has_thumbnail, created_at, group_id,"
                " temporary) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)",
                (media_id, "image" if options.kind == "thumbnail" else options.kind, title,
                 info.get("channel") or info.get("uploader"), info["id"], job["url"], info.get("upload_date"), path,
                 json.dumps(placed[1:]), size, None if options.kind == "thumbnail" else details["duration"],
                 details["width"], details["height"], details["vcodec"], details["acodec"], suffix[1:],
                 int(has_thumbnail), now, job["group_id"]),
            )  # fmt: skip
            conn.execute(
                "UPDATE jobs SET status = 'done', stage = NULL, speed = NULL, eta = NULL, progress = 1, media_id = ?,"
                " warning = ?, finished_at = ?, updated_at = ? WHERE id = ?",
                (media_id, warning, now, now, job["id"]),
            )
    except BaseException:
        for relative in placed:
            media_path(relative).unlink(missing_ok=True)
        (config.thumbs_dir / f"{media_id}.jpg").unlink(missing_ok=True)
        raise


def run(job: sqlite3.Row) -> None:
    import yt_dlp

    options = DownloadOptions(**json.loads(job["options"]))
    workdir = workdir_for(job["id"])
    workdir.mkdir(parents=True, exist_ok=True)
    jobs.update_running(job["id"], stage="preparing")
    try:
        try:
            info, warning = fetch(job["id"], job["url"], options, workdir)
        except yt_dlp.utils.YoutubeDLError as error:
            if not options.subtitles or "subtitle" not in str(error).lower():
                raise
            # Los subtítulos se limitan mucho más que el vídeo: no merece la pena perder la descarga.
            log.warning("Reintento sin subtítulos: %s", error)
            options = options.model_copy(update={"subtitles": None})
            info, _ = fetch(job["id"], job["url"], options, workdir)
            warning = "YouTube no ha dejado descargar los subtítulos. El resto está completo."
        store(job, options, info, workdir, warning)
    except AppError as error:
        jobs.finish(job["id"], "failed", error.message)
    except yt_dlp.utils.YoutubeDLError as error:
        jobs.finish(job["id"], "failed", messages.translate(str(error)))
    except OSError as error:
        log.exception("Error de disco")
        full = getattr(error, "errno", None) == 28
        text = "El disco se ha llenado durante la descarga." if full else f"No se ha podido escribir el archivo: {error.strerror}."
        jobs.finish(job["id"], "failed", text)
    finally:
        shutil.rmtree(workdir, ignore_errors=True)
