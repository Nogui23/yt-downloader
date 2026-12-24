from __future__ import annotations

import asyncio
import json
import shutil
import time
from pathlib import Path
from typing import Annotated, Any
from urllib.parse import quote

from fastapi import APIRouter, File, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field

from ..core import db, settings, zipstream
from ..core.config import get_config
from ..core.errors import AppError
from ..core.files import media_path
from ..editor import ffmpeg
from ..downloads import cookies, inspect, release, urls
from ..downloads.formats import DownloadOptions
from ..worker import cleanup, groups, jobs

router = APIRouter(prefix="/api")


def _build() -> float | None:
    try:
        return (get_config().static_dir / "index.html").stat().st_mtime
    except OSError:
        return None


# La interfaz que había al arrancar. Si cambia, el servidor en marcha es más antiguo que la web que sirve.
_started_with = _build()


class _Hold:
    """Respuesta que impide que los archivos caduquen mientras se están enviando."""

    media_ids: list[str]

    async def __call__(self, scope, receive, send) -> None:
        async def keep() -> None:
            while True:
                await asyncio.sleep(cleanup.HOLD_SECONDS / 4)
                await run_in_threadpool(cleanup.hold, self.media_ids)

        task = asyncio.create_task(keep())
        try:
            await super().__call__(scope, receive, send)  # type: ignore[misc]
        finally:
            task.cancel()


class HeldFile(_Hold, FileResponse):
    pass


class HeldStream(_Hold, StreamingResponse):
    pass


# --- Descargas ------------------------------------------------------------------------------


class InspectBody(BaseModel):
    url: str = Field(max_length=2048)


class PlaylistVideo(BaseModel):
    position: int = Field(ge=1)
    id: str = Field(max_length=20)


class PlaylistBody(BaseModel):
    url: str = Field(max_length=2048)
    videos: list[PlaylistVideo] = Field(min_length=1, max_length=1000)


class DownloadBody(BaseModel):
    urls: list[Annotated[str, Field(max_length=2048)]] = Field(default=[], max_length=100)
    playlists: list[PlaylistBody] = Field(default=[], max_length=20)
    options: DownloadOptions


@router.post("/inspect")
def inspect_url(body: InspectBody) -> dict[str, Any]:
    target = urls.parse(body.url)
    result = {"type": target.kind, **inspect.inspect(target)}
    if target.kind == "video":
        # El vídeo se abrió desde una playlist: se ofrece, pero no se da por hecho que se quiera entera.
        # Las mezclas (RD…) se generan sobre la marcha y YouTube no deja listarlas.
        listable = target.playlist_id and not target.playlist_id.startswith("RD")
        result["playlist_url"] = urls.Target("playlist", target.playlist_id).url if listable else None
    return result


def _chosen(body: PlaylistBody) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    target = urls.parse(body.url)
    if target.kind != "playlist":
        raise AppError("Ese enlace no lleva a una playlist.")
    playlist = inspect.inspect(target, inspect.KEEP_SECONDS)
    known = {(v["position"], v["id"]): v for v in playlist["videos"] if not v["unavailable"]}
    wanted = {(v.position, v.id) for v in body.videos}
    if not wanted <= known.keys():
        raise AppError("La playlist ha cambiado desde que la abriste. Vuelve a pegar el enlace.", 409)
    return playlist, [known[key] for key in sorted(wanted)]


@router.post("/downloads", status_code=201)
def download(body: DownloadBody) -> dict[str, list[str]]:
    targets = list(dict.fromkeys(urls.parse(url) for url in body.urls))
    if any(target.kind == "playlist" for target in targets):
        raise AppError("Elige primero qué vídeos de la playlist quieres descargar.")
    # Se comprueba todo antes de crear nada: o entra el pedido entero o no entra.
    playlists = [_chosen(playlist) for playlist in body.playlists]
    if not targets and not playlists:
        raise AppError("No has elegido nada que descargar.")
    options = body.options.model_dump()
    videos = {target.id: target.url for target in targets}
    ids, group_ids, now = [], [], time.time()
    with db.transaction() as conn:
        for index, (video_id, url) in enumerate(videos.items()):
            info = inspect.cached("video", video_id) or {
                "title": f"Vídeo {video_id}",
                "thumbnail": f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg",
            }
            ids.append(jobs.insert(conn, "download", url, options, info, now + index * groups.STEP))
        for playlist, chosen in playlists:
            group_ids.append(groups.create(conn, playlist, chosen, options))
    return {"ids": ids, "groups": group_ids}


# --- Cola -----------------------------------------------------------------------------------


@router.get("/jobs")
def list_jobs() -> list[dict[str, Any]]:
    return jobs.list_all()


@router.post("/jobs/{job_id}/cancel", status_code=204)
def cancel_job(job_id: str) -> None:
    jobs.request_cancel(job_id)


@router.post("/jobs/{job_id}/retry", status_code=204)
def retry_job(job_id: str) -> None:
    jobs.retry(job_id)


@router.delete("/jobs/finished", status_code=204)
def clear_jobs() -> None:
    jobs.clear_finished()


@router.delete("/jobs/{job_id}", status_code=204)
def delete_job(job_id: str) -> None:
    jobs.remove(job_id)


@router.post("/groups/{group_id}/cancel", status_code=204)
def cancel_group(group_id: str) -> None:
    groups.cancel(group_id)


@router.post("/groups/{group_id}/retry", status_code=204)
def retry_group(group_id: str) -> None:
    groups.retry(group_id)


@router.delete("/groups/{group_id}", status_code=204)
def delete_group(group_id: str) -> None:
    groups.remove(group_id)


@router.get("/groups/{group_id}/zip")
def save_group(group_id: str) -> StreamingResponse:
    folder = groups.get(group_id)["folder"]
    media_ids = [row["id"] for row in groups.media(group_id)]
    cleanup.hold(media_ids)
    entries = zipstream.entries([(media_path(path), path) for path in groups.files(group_id)])
    if not entries:
        raise AppError("No hay ningún archivo de esta playlist en el servidor.", 404)
    headers = {
        "Content-Disposition": f"attachment; filename*=utf-8''{quote(folder + '.zip', safe='')}",
        "Content-Length": str(zipstream.total_size(entries)),
    }
    response = HeldStream(zipstream.stream(entries), media_type="application/zip", headers=headers)
    response.media_ids = media_ids
    return response


async def job_events():
    """Primero todos los trabajos; después, solo lo que cambia."""
    seen: dict[str, float] = {}
    first, idle = True, 0
    while True:
        changed, current = await run_in_threadpool(jobs.changed_since, seen)
        removed = [job_id for job_id in seen if job_id not in current]
        if first:
            yield f"event: snapshot\ndata: {json.dumps({'now': time.time(), 'keep': get_config().keep_seconds, 'outdated': _build() != _started_with, 'jobs': changed})}\n\n"
        elif changed or removed:
            yield f"event: update\ndata: {json.dumps({'changed': changed, 'removed': removed})}\n\n"
        else:
            idle += 1
        if idle >= 25:
            idle = 0
            yield ": sigo aquí\n\n"
        seen, first = current, False
        await asyncio.sleep(0.6)


@router.get("/events")
async def events() -> StreamingResponse:
    headers = {"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}
    return StreamingResponse(job_events(), media_type="text/event-stream", headers=headers)


# --- Medios ---------------------------------------------------------------------------------


def _media(media_id: str) -> dict[str, Any]:
    with db.connect() as conn:
        row = conn.execute("SELECT * FROM media WHERE id = ?", (media_id,)).fetchone()
    if row is None:
        raise AppError("Ese archivo ya se ha borrado. Vuelve a descargarlo desde la cola.", 404)
    media = dict(row)
    media["sidecars"] = json.loads(media["sidecars"])
    return media


PLAYABLE = {
    ".mp4": "video/mp4", ".mkv": "video/x-matroska", ".webm": "video/webm", ".mp3": "audio/mpeg", ".m4a": "audio/mp4",
    ".opus": "audio/ogg", ".flac": "audio/flac", ".wav": "audio/wav", ".jpg": "image/jpeg", ".png": "image/png",
    ".webp": "image/webp", ".gif": "image/gif",
}  # fmt: skip


def _send(media_id: str, relative: str, inline: bool = False) -> FileResponse:
    cleanup.hold([media_id])
    path = media_path(relative)
    if not path.is_file():
        raise AppError("El archivo ya no está en el disco.", 404)
    # FileResponse responde a Range, así que se pueden reanudar descargas.
    kind = PLAYABLE.get(path.suffix.lower(), "application/octet-stream") if inline else "application/octet-stream"
    response = HeldFile(path, filename=path.name, media_type=kind, content_disposition_type="inline" if inline else "attachment")
    response.media_ids = [media_id]
    return response


@router.get("/media/{media_id}")
def get_media(media_id: str) -> dict[str, Any]:
    media = _media(media_id)
    media["filename"] = Path(media.pop("path")).name
    media["sidecars"] = [Path(p).name for p in media["sidecars"]]
    return media


@router.get("/media/{media_id}/file")
def save_media(media_id: str) -> FileResponse:
    return _send(media_id, _media(media_id)["path"])


@router.get("/media/{media_id}/play")
def play_media(media_id: str) -> FileResponse:
    return _send(media_id, _media(media_id)["path"], inline=True)


@router.post("/media/{media_id}/hold", status_code=204)
def hold_media(media_id: str) -> None:
    """El reproductor lo pide cada minuto para que el archivo no caduque mientras se ve."""
    _media(media_id)
    cleanup.hold([media_id])


@router.get("/media/{media_id}/sidecars/{index}")
def save_sidecar(media_id: str, index: int) -> FileResponse:
    sidecars = _media(media_id)["sidecars"]
    if not 0 <= index < len(sidecars):
        raise AppError("Ese archivo no existe.", 404)
    return _send(media_id, sidecars[index])


@router.get("/media/{media_id}/thumbnail")
def media_thumbnail(media_id: str) -> FileResponse:
    path = get_config().thumbs_dir / f"{_media(media_id)['id']}.jpg"
    if not path.is_file():
        raise AppError("Sin miniatura.", 404)
    return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=3600"})


# --- Ajustes --------------------------------------------------------------------------------


@router.get("/settings")
def get_settings() -> settings.Settings:
    return settings.load()


@router.put("/settings")
def put_settings(body: settings.Settings) -> settings.Settings:
    settings.save(body)
    return body


@router.get("/settings/cookies")
def cookies_status() -> dict[str, bool]:
    return {"present": cookies.exists()}


@router.put("/settings/cookies", status_code=204)
async def upload_cookies(file: Annotated[UploadFile, File()]) -> None:
    raw = await file.read(cookies.MAX_BYTES + 1)
    await run_in_threadpool(cookies.save, raw)
    inspect.forget()


@router.delete("/settings/cookies", status_code=204)
def delete_cookies() -> None:
    cookies.delete()
    inspect.forget()


@router.get("/system")
def system() -> dict[str, Any]:
    disk = shutil.disk_usage(get_config().media_dir)
    with db.connect() as conn:
        used = conn.execute("SELECT COALESCE(SUM(size), 0) FROM media").fetchone()[0]
    return {
        "disk_total": disk.total,
        "disk_free": disk.free,
        "media_used": used,
        "keep_minutes": get_config().keep_seconds / 60,
        "media_dir": str(get_config().media_dir),
        "gpu": ffmpeg.has_gpu(),
    }


@router.get("/system/ytdlp")
def ytdlp_status() -> dict[str, Any]:
    return release.status()


@router.post("/system/ytdlp/update", status_code=202)
def ytdlp_update() -> dict[str, Any]:
    release.update_in_background()
    return release.status()
