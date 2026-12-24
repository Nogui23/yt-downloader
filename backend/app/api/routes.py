from __future__ import annotations

import asyncio
import json
import shutil
from importlib import metadata
from pathlib import Path
from typing import Annotated, Any

from fastapi import APIRouter, Depends, File, Request, Response, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field

from ..core import auth, db, settings
from ..core.config import get_config
from ..core.errors import AppError
from ..core.files import media_path
from ..downloads import cookies, inspect, urls
from ..downloads.formats import DownloadOptions
from ..worker import jobs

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


class DownloadBody(BaseModel):
    urls: list[Annotated[str, Field(max_length=2048)]] = Field(min_length=1, max_length=100)
    options: DownloadOptions


def _video_target(url: str) -> urls.Target:
    target = urls.parse(url)
    if target.kind == "playlist":
        raise AppError("Esta versión todavía no descarga playlists completas. Pega el enlace de un vídeo.")
    return target


@private.post("/inspect")
def inspect_url(body: InspectBody) -> dict[str, Any]:
    return inspect.inspect_video(_video_target(body.url))


@private.post("/downloads", status_code=201)
def download(body: DownloadBody) -> dict[str, list[str]]:
    targets = list(dict.fromkeys(_video_target(url).url for url in body.urls))
    ids = []
    for url in targets:
        video_id = url.rsplit("=", 1)[1]
        info = inspect.cached(video_id) or {
            "title": f"Vídeo {video_id}",
            "thumbnail": f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg",
        }
        ids.append(jobs.create("download", url, body.options.model_dump(), info))
    return {"ids": ids}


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


async def job_events(request: Request):
    """Primero todos los trabajos; después, solo lo que cambia."""
    seen: dict[str, float] = {}
    first, idle = True, 0
    while True:
        rows = await run_in_threadpool(jobs.list_all)
        current = {row["id"]: row["updated_at"] for row in rows}
        changed = [row for row in rows if seen.get(row["id"]) != row["updated_at"]]
        removed = [job_id for job_id in seen if job_id not in current]
        if first:
            yield f"event: snapshot\ndata: {json.dumps(rows)}\n\n"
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


@private.delete("/settings/cookies", status_code=204)
def delete_cookies() -> None:
    cookies.delete()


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
