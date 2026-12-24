from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from ..core.errors import AppError
from ..editor import assets, export, project
from ..worker import cleanup
from .routes import HeldFile, _media

router = APIRouter(prefix="/api")
# Un archivo no cambia nunca: lo que se saca de él, tampoco.
FOREVER = {"Cache-Control": "private, max-age=86400, immutable"}


class ExportBody(BaseModel):
    project: project.Project
    options: project.ExportOptions
    texts: list[project.TextImage] = Field(default=[], max_length=20)


@router.get("/edit/{media_id}")
def open_project(media_id: str) -> dict[str, Any]:
    result = project.load(media_id)
    project.keep(media_id)
    return result


@router.put("/edit/{media_id}", status_code=204)
def save_project(media_id: str, body: project.Project) -> None:
    project.save(media_id, body)


@router.post("/edit/{media_id}/hold", status_code=204)
def hold_project(media_id: str) -> None:
    _media(media_id)
    project.keep(media_id)


@router.post("/exports", status_code=201)
def create_export(body: ExportBody) -> dict[str, str]:
    return {"id": export.request(body.project, body.options, body.texts)}


@router.post("/exports/starts")
def fast_starts(body: project.Project) -> list[float]:
    return export.fast_starts(body)


@router.get("/media/{media_id}/frame")
def media_frame(media_id: str, t: float = Query(ge=0, le=1e6, allow_inf_nan=False), exact: bool = False) -> FileResponse:
    path = assets.frame(media_id, _media(media_id)["path"], t, exact)
    return FileResponse(path, media_type="image/jpeg", headers=FOREVER)


@router.get("/media/{media_id}/waveform")
def media_waveform(media_id: str) -> FileResponse:
    path = assets.waveform(media_id, _media(media_id)["path"])
    return FileResponse(path, media_type="application/octet-stream", headers=FOREVER)


@router.post("/media/{media_id}/proxy", status_code=202)
def create_proxy(media_id: str) -> None:
    assets.request_proxy(media_id)


@router.get("/media/{media_id}/proxy")
def play_proxy(media_id: str) -> FileResponse:
    _media(media_id)
    path = cleanup.cache_dir(media_id) / "proxy.mp4"
    if not path.is_file():
        raise AppError("La versión ligera todavía no está lista.", 404)
    cleanup.hold([media_id])
    response = HeldFile(path, media_type="video/mp4", content_disposition_type="inline")
    response.media_ids = [media_id]
    return response


@router.get("/media/{media_id}/describe")
def describe_media(media_id: str) -> dict[str, Any]:
    """Para añadir al montaje otro archivo ya descargado."""
    found = project.load(media_id)["media"]
    cleanup.hold([media_id])
    return next(media for media in found if media["id"] == media_id)
