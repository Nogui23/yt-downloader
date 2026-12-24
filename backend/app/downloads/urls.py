"""Validación de enlaces. Nunca se pasa a yt-dlp lo que escribe el usuario: se extrae el
identificador y se construye una URL propia."""

from __future__ import annotations

import re
from dataclasses import dataclass
from urllib.parse import parse_qs, urlsplit

from ..core.errors import AppError

HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"}
EMBED_HOSTS = {"youtube-nocookie.com", "www.youtube-nocookie.com"}
SHORT_HOSTS = {"youtu.be", "www.youtu.be"}
_VIDEO_ID = re.compile(r"[A-Za-z0-9_-]{11}")
_PLAYLIST_ID = re.compile(r"[A-Za-z0-9_-]{10,64}")
NOT_YOUTUBE = "Ese enlace no es de YouTube. Solo se aceptan vídeos, Shorts y playlists de YouTube."


@dataclass(frozen=True)
class Target:
    kind: str  # "video" o "playlist"
    id: str
    playlist_id: str | None = None  # Playlist desde la que se abrió un vídeo suelto.

    @property
    def url(self) -> str:
        if self.kind == "playlist":
            return f"https://www.youtube.com/playlist?list={self.id}"
        return f"https://www.youtube.com/watch?v={self.id}"


def parse(text: str) -> Target:
    text = text.strip()
    if not text or len(text) > 2048 or re.search(r"[\s\x00-\x1f\\]", text):
        raise AppError("El enlace no es válido.")
    if "://" not in text:
        text = f"https://{text}"
    try:
        parts = urlsplit(text)
        port = parts.port
    except ValueError:
        raise AppError("El enlace no es válido.") from None
    host = (parts.hostname or "").lower()
    if (
        parts.scheme not in ("http", "https")
        or "@" in parts.netloc
        or port not in (None, 80, 443)
        or host not in HOSTS | EMBED_HOSTS | SHORT_HOSTS
    ):
        raise AppError(NOT_YOUTUBE)

    query = parse_qs(parts.query)
    segments = [s for s in parts.path.split("/") if s]
    playlist = query.get("list", [""])[0]
    playlist = playlist if _PLAYLIST_ID.fullmatch(playlist) else None

    video = ""
    if host in SHORT_HOSTS:
        video = segments[0] if len(segments) == 1 else ""
    elif segments == ["watch"] and host in HOSTS:
        video = query.get("v", [""])[0]
    elif len(segments) == 2 and segments[0] in ("shorts", "live", "embed", "v"):
        video = segments[1]
    elif segments == ["playlist"] and host in HOSTS and playlist:
        return Target("playlist", playlist)

    if not _VIDEO_ID.fullmatch(video):
        raise AppError("Ese enlace de YouTube no lleva a un vídeo, un Short o una playlist.")
    return Target("video", video, playlist)
