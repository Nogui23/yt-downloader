from __future__ import annotations

import asyncio
import json
import shutil
import time
from importlib import metadata
from pathlib import Path
from typing import Annotated, Any
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Request, Response, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field

from ..core import auth, db, settings, zipstream
from ..core.config import get_config
from ..core.errors import AppError
from ..core.files import media_path
from ..downloads import cookies, inspect, urls
from ..downloads.formats import DownloadOptions
from ..worker import groups, jobs

public = APIRouter(prefix="/api")
private = APIRouter(prefix="/api", dependencies=[Depends(auth.require_session)])

Password = Annotated[str, Field(max_length=256)]


# --- Acceso ---------------------------------------------------------------------------------


class SetupBody(BaseModel):
    code: str = Field(max_length=32)
    password: Password


class LoginBody(BaseModel):
    password: Password


class PasswordBody(BaseModel):
    current: Password
    new: Password


def _client(request: Request) -> str:
    return request.client.host if request.client else "?"


@public.get("/session")
def session(request: Request) -> dict[str, bool]:
    return {"configured": auth.is_configured(), "authenticated": auth.has_session(request)}


@public.post("/setup", status_code=204)
def setup(body: SetupBody, request: Request, response: Response) -> None:
    key = _client(request)
    auth.throttle.check(key)
    try:
        auth.setup(body.code, body.password)
    except AppError as error:
        if error.status == 403:
            auth.throttle.fail(key)
        raise
    auth.throttle.clear(key)
    auth.open_session(request, response)


@public.post("/login", status_code=204)
def login(body: LoginBody, request: Request, response: Response) -> None:
    key = _client(request)
    auth.throttle.check(key)
    if not auth.verify_password(body.password):
        auth.throttle.fail(key)
        raise AppError("La contraseña no es correcta.", 403)
    auth.throttle.clear(key)
    auth.open_session(request, response)


@public.post("/logout", status_code=204)
def logout(request: Request, response: Response) -> None:
    auth.close_session(request, response)


@private.post("/password", status_code=204)
def change_password(body: PasswordBody, request: Request, response: Response) -> None:
    key = _client(request)
    auth.throttle.check(key)
    if not auth.verify_password(body.current):
        auth.throttle.fail(key)
        raise AppError("La contraseña actual no es correcta.", 403)
    auth.set_password(body.new)
    auth.open_session(request, response)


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


@private.post("/inspect")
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


@private.post("/downloads", status_code=201)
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


@private.get("/jobs")
def list_jobs() -> list[dict[str, Any]]:
    return jobs.list_all()


@private.post("/jobs/{job_id}/cancel", status_code=204)
def cancel_job(job_id: str) -> None:
    jobs.request_cancel(job_id)


@private.post("/jobs/{job_id}/retry", status_code=204)
def retry_job(job_id: str) -> None:
    jobs.retry(job_id)


@private.delete("/jobs/finished", status_code=204)
def clear_jobs() -> None:
    jobs.clear_finished()


@private.delete("/jobs/{job_id}", status_code=204)
def delete_job(job_id: str) -> None:
    jobs.remove(job_id)


@private.post("/groups/{group_id}/cancel", status_code=204)
def cancel_group(group_id: str) -> None:
    groups.cancel(group_id)


@private.post("/groups/{group_id}/retry", status_code=204)
def retry_group(group_id: str) -> None:
    groups.retry(group_id)


@private.delete("/groups/{group_id}", status_code=204)
def delete_group(group_id: str) -> None:
    groups.remove(group_id)


@private.get("/groups/{group_id}/zip")
def save_group(group_id: str) -> StreamingResponse:
    folder = groups.get(group_id)["folder"]
    entries = zipstream.entries([(media_path(path), path) for path in groups.files(group_id)])
    if not entries:
        raise AppError("Todavía no hay ningún archivo de esta playlist en el disco.", 404)
    headers = {
        "Content-Disposition": f"attachment; filename*=utf-8''{quote(folder + '.zip', safe='')}",
        "Content-Length": str(zipstream.total_size(entries)),
    }
    return StreamingResponse(zipstream.stream(entries), media_type="application/zip", headers=headers)


async def job_events(request: Request):
    """Primero todos los trabajos; después, solo lo que cambia."""
    seen: dict[str, float] = {}
    first, idle = True, 0
    while True:
        changed, current = await run_in_threadpool(jobs.changed_since, seen)
        removed = [job_id for job_id in seen if job_id not in current]
        if first:
            yield f"event: snapshot\ndata: {json.dumps(changed)}\n\n"
        elif changed or removed:
            yield f"event: update\ndata: {json.dumps({'changed': changed, 'removed': removed})}\n\n"
        else:
            idle += 1
        if idle >= 25:
            idle = 0
            yield ": sigo aquí\n\n"
            if not await run_in_threadpool(auth.has_session, request):
                return
        seen, first = current, False
        await asyncio.sleep(0.6)


@private.get("/events")
async def events(request: Request) -> StreamingResponse:
    headers = {"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}
    return StreamingResponse(job_events(request), media_type="text/event-stream", headers=headers)


# --- Medios ---------------------------------------------------------------------------------


def _media(media_id: str) -> dict[str, Any]:
    with db.connect() as conn:
        row = conn.execute("SELECT * FROM media WHERE id = ?", (media_id,)).fetchone()
    if row is None:
        raise AppError("Ese archivo ya no está en la biblioteca.", 404)
    media = dict(row)
    media["sidecars"] = json.loads(media["sidecars"])
    return media


def _send(relative: str) -> FileResponse:
    path = media_path(relative)
    if not path.is_file():
        raise AppError("El archivo ya no está en el disco.", 404)
    # FileResponse responde a Range, así que se pueden reanudar descargas.
    return FileResponse(path, filename=path.name, media_type="application/octet-stream")


@private.get("/media/{media_id}")
def get_media(media_id: str) -> dict[str, Any]:
    media = _media(media_id)
    media["filename"] = Path(media.pop("path")).name
    media["sidecars"] = [Path(p).name for p in media["sidecars"]]
    return media


@private.get("/media/{media_id}/file")
def save_media(media_id: str) -> FileResponse:
    return _send(_media(media_id)["path"])


@private.get("/media/{media_id}/sidecars/{index}")
def save_sidecar(media_id: str, index: int) -> FileResponse:
    sidecars = _media(media_id)["sidecars"]
    if not 0 <= index < len(sidecars):
        raise AppError("Ese archivo no existe.", 404)
    return _send(sidecars[index])


@private.get("/media/{media_id}/thumbnail")
def media_thumbnail(media_id: str) -> FileResponse:
    path = get_config().thumbs_dir / f"{_media(media_id)['id']}.jpg"
    if not path.is_file():
        raise AppError("Sin miniatura.", 404)
    return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=3600"})


# --- Ajustes --------------------------------------------------------------------------------


@private.get("/settings")
def get_settings() -> settings.Settings:
    return settings.load()


@private.put("/settings")
def put_settings(body: settings.Settings) -> settings.Settings:
    settings.save(body)
    return body


@private.get("/settings/cookies")
def cookies_status() -> dict[str, bool]:
    return {"present": cookies.exists()}


@private.put("/settings/cookies", status_code=204)
async def upload_cookies(file: Annotated[UploadFile, File()]) -> None:
    raw = await file.read(cookies.MAX_BYTES + 1)
    await run_in_threadpool(cookies.save, raw)
    inspect.forget()


@private.delete("/settings/cookies", status_code=204)
def delete_cookies() -> None:
    cookies.delete()
    inspect.forget()


@private.get("/system")
def system() -> dict[str, Any]:
    disk = shutil.disk_usage(get_config().media_dir)
    with db.connect() as conn:
        used = conn.execute("SELECT COALESCE(SUM(size), 0) FROM media").fetchone()[0]
    return {
        "disk_total": disk.total,
        "disk_free": disk.free,
        "media_used": used,
        "media_dir": str(get_config().media_dir),
        "ytdlp_version": metadata.version("yt-dlp"),
    }
