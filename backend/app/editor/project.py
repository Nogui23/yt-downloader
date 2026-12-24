"""Un montaje: qué trozos se usan de cada archivo, en qué orden y con qué cambios. Nunca toca los originales."""

from __future__ import annotations

import json
import sqlite3
import time
from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field, model_validator

from ..core import db
from ..core.config import get_config
from ..core.errors import AppError
from ..core.files import media_path
from ..worker import cleanup
from . import ffmpeg

MIN_CLIP = 0.04
GIF_SECONDS = 60


class Clip(BaseModel):
    id: str = Field(max_length=40)
    media_id: str = Field(max_length=40)
    start: float = Field(ge=0, allow_inf_nan=False)
    end: float = Field(gt=0, allow_inf_nan=False)
    speed: float = Field(1, ge=0.25, le=4)
    volume: float = Field(1, ge=0, le=2)
    muted: bool = False
    fade_in: float = Field(0, ge=0, le=10)
    fade_out: float = Field(0, ge=0, le=10)

    @model_validator(mode="after")
    def ordered(self) -> Clip:
        if self.end - self.start < MIN_CLIP:
            raise ValueError("Trozo vacío")
        return self

    @property
    def duration(self) -> float:
        return (self.end - self.start) / self.speed

    @property
    def untouched(self) -> bool:
        return self.speed == 1 and self.volume == 1 and not self.muted and not self.fade_in and not self.fade_out


class Crop(BaseModel):
    """Fracciones de la imagen ya girada."""

    x: float = Field(ge=0, lt=1)
    y: float = Field(ge=0, lt=1)
    w: float = Field(gt=0.02, le=1)
    h: float = Field(gt=0.02, le=1)


class Text(BaseModel):
    id: str = Field(max_length=40)
    text: str = Field(max_length=500)
    start: float = Field(ge=0, allow_inf_nan=False)
    end: float = Field(gt=0, allow_inf_nan=False)
    x: float = Field(0.5, ge=0, le=1)
    y: float = Field(0.85, ge=0, le=1)
    size: float = Field(0.08, ge=0.02, le=0.4)
    color: str = Field("#ffffff", pattern=r"^#[0-9a-f]{6}$")
    background: bool = False


class Project(BaseModel):
    clips: list[Clip] = Field(min_length=1, max_length=200)
    texts: list[Text] = Field(default=[], max_length=20)
    rotate: Literal[0, 90, 180, 270] = 0
    flip_h: bool = False
    flip_v: bool = False
    crop: Crop | None = None

    @property
    def duration(self) -> float:
        return sum(clip.duration for clip in self.clips)

    @property
    def media_ids(self) -> list[str]:
        return list(dict.fromkeys(clip.media_id for clip in self.clips))


class ExportOptions(BaseModel):
    kind: Literal["video", "audio", "gif", "frame"] = "video"
    mode: Literal["fast", "precise"] = "precise"
    height: Literal[1080, 720, 480] | None = None  # Lado corto; None deja el del original.
    audio_format: Literal["mp3", "m4a", "opus", "flac", "wav"] = "mp3"
    gif_width: Literal[320, 480, 640] = 480
    gif_fps: Literal[10, 15, 20] = 15
    at: float = Field(0, ge=0, allow_inf_nan=False)  # Instante del fotograma.


class TextImage(BaseModel):
    """El texto ya dibujado por el navegador, del tamaño de la imagen final: se ve igual que en la vista previa."""

    start: float = Field(ge=0)
    end: float = Field(gt=0)
    png: Annotated[str, Field(max_length=6_000_000)]


def sources(conn: sqlite3.Connection, media_ids: list[str]) -> dict[str, sqlite3.Row]:
    rows = conn.execute(
        "SELECT * FROM media WHERE kind IN ('video', 'audio') AND id IN (SELECT value FROM json_each(?))",
        (json.dumps(media_ids),),
    )
    return {row["id"]: row for row in rows}


def describe(row: sqlite3.Row) -> dict[str, Any]:
    keys = ("id", "kind", "title", "duration", "width", "height", "vcodec", "acodec", "source_url")
    path = media_path(row["path"])
    fps = float(ffmpeg.details(path)["fps"]) if row["kind"] == "video" and path.exists() else 0
    proxy = (cleanup.cache_dir(row["id"]) / "proxy.mp4").exists()
    return {**{key: row[key] for key in keys}, "fps": fps, "proxy": proxy}


def load(media_id: str) -> dict[str, Any]:
    with db.connect() as conn:
        saved = conn.execute("SELECT data FROM projects WHERE media_id = ?", (media_id,)).fetchone()
        project = json.loads(saved["data"]) if saved else None
        ids = [media_id, *({clip["media_id"] for clip in project["clips"]} if project else ())]
        found = sources(conn, ids)
    if media_id not in found:
        raise AppError("Este archivo ya se ha borrado. Vuelve a descargarlo desde la cola.", 404)
    lost = False
    if project:
        kept = [clip for clip in project["clips"] if clip["media_id"] in found]
        lost = len(kept) < len(project["clips"])
        project = {**project, "clips": kept} if kept else None
    return {"media": [describe(row) for row in found.values()], "project": project, "lost": lost}


def check(conn: sqlite3.Connection, project: Project) -> dict[str, sqlite3.Row]:
    found = sources(conn, project.media_ids)
    if len(found) < len(project.media_ids):
        raise AppError("Uno de los archivos del montaje ya se ha borrado.", 409)
    if len({row["kind"] for row in found.values()}) > 1:
        raise AppError("No se pueden unir vídeos con archivos que solo tienen audio.")
    for clip in project.clips:
        length = found[clip.media_id]["duration"]
        if length and clip.end > length + 0.5:
            raise AppError("Un trozo termina después del final de su archivo.")
    return found


def save(media_id: str, project: Project) -> None:
    with db.transaction() as conn:
        check(conn, project)
        if not sources(conn, [media_id]):
            raise AppError("Este archivo ya se ha borrado.", 404)
        conn.execute(
            "INSERT INTO projects(media_id, data, updated_at) VALUES (?, ?, ?) "
            "ON CONFLICT(media_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at",
            (media_id, project.model_dump_json(), time.time()),
        )
    keep(media_id)


def keep(media_id: str) -> None:
    """Mientras se edita no caduca nada del montaje, ni en los minutos siguientes."""
    with db.connect() as conn:
        saved = conn.execute("SELECT data FROM projects WHERE media_id = ?", (media_id,)).fetchone()
    others = {clip["media_id"] for clip in json.loads(saved["data"])["clips"]} if saved else set()
    cleanup.hold([media_id, *others], max(get_config().keep_seconds, cleanup.HOLD_SECONDS), show=True)


def fast_problem(project: Project, found: dict[str, sqlite3.Row]) -> str | None:
    """Por qué no se puede cortar sin recodificar, si es que no se puede."""
    if project.texts or project.rotate or project.flip_h or project.flip_v or project.crop:
        return "Con texto, recorte de imagen o giro hay que usar el corte preciso."
    if not all(clip.untouched for clip in project.clips):
        return "Con cambios de velocidad, volumen o fundidos hay que usar el corte preciso."
    if len({tuple(row[k] for k in ("vcodec", "acodec", "width", "height", "container")) for row in found.values()}) > 1:
        return "Los vídeos unidos tienen formatos distintos: hay que usar el corte preciso."
    return None
