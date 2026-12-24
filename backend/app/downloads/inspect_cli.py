"""Subproceso de la vista previa: lee {"kind": …, "url": …} por la entrada y escribe un JSON por la salida."""

from __future__ import annotations

import json
import shutil
import sys
import tempfile
from pathlib import Path
from typing import Any

from ..core.config import get_config
from ..core.errors import AppError
from . import formats, messages
from .ytdlp import Logger, base_options


def check_live(info: dict[str, Any]) -> None:
    status = info.get("live_status")
    if status == "is_live":
        raise AppError("Es un directo en curso. Podrás descargarlo cuando termine.")
    if status == "is_upcoming":
        raise AppError("El vídeo todavía no se ha estrenado.")


def list_subtitles(info: dict[str, Any]) -> list[dict[str, Any]]:
    manual, auto = info.get("subtitles") or {}, info.get("automatic_captions") or {}
    result = []
    for source, is_auto in ((manual, False), (auto, True)):
        for code, tracks in source.items():
            if code == "live_chat" or not tracks or (is_auto and code in manual):
                continue
            name = formats.clean_lang_name(tracks[0].get("name"), code)
            result.append({"code": code, "name": name, "auto": is_auto})
    return result


def summarize(info: dict[str, Any]) -> dict[str, Any]:
    check_live(info)
    available = formats.summarize(info.get("formats") or [], info.get("duration"))
    if not any(available["video"].values()) and not available["audio"]:
        if any(f.get("has_drm") for f in info.get("formats") or []):
            raise AppError("El vídeo está protegido con DRM y no se puede descargar.")
        raise AppError("YouTube no ofrece ningún formato descargable para este vídeo.")
    return {
        "id": info["id"],
        "url": f"https://www.youtube.com/watch?v={info['id']}",
        "title": info.get("title") or info["id"],
        "channel": info.get("channel") or info.get("uploader"),
        "duration": info.get("duration"),
        "thumbnail": f"https://i.ytimg.com/vi/{info['id']}/hqdefault.jpg",
        "chapters": len(info.get("chapters") or []),
        "subtitles": list_subtitles(info),
        **available,
    }


# Más allá, ni la lista ni la cola son manejables; las mezclas de YouTube no tienen final.
MAX_VIDEOS = 1000
_HIDDEN = {"[Private video]": "Privado", "[Deleted video]": "Eliminado"}
_LIVE = {"is_live": "En directo", "is_upcoming": "Sin estrenar"}


def summarize_playlist(info: dict[str, Any]) -> dict[str, Any]:
    if info.get("_type") != "playlist":
        raise AppError("Ese enlace no lleva a una playlist.")
    videos = []
    for position, entry in enumerate(info.get("entries") or [], start=1):
        if not entry or not entry.get("id"):
            continue  # Se salta, pero conserva su número.
        title = entry.get("title")
        videos.append({
            "id": entry["id"],
            "position": position,
            "url": f"https://www.youtube.com/watch?v={entry['id']}",
            "title": title if title and title not in _HIDDEN else f"Vídeo {entry['id']}",
            "channel": entry.get("channel") or entry.get("uploader"),
            "duration": entry.get("duration"),
            "thumbnail": f"https://i.ytimg.com/vi/{entry['id']}/hqdefault.jpg",
            "unavailable": _HIDDEN.get(title) or _LIVE.get(entry.get("live_status")),
        })  # fmt: skip
    if not videos:
        raise AppError("La playlist está vacía.")
    return {
        "id": info["id"],
        "url": f"https://www.youtube.com/playlist?list={info['id']}",
        "title": info.get("title") or "Playlist",
        "channel": info.get("channel") or info.get("uploader"),
        "count": max(info.get("playlist_count") or 0, videos[-1]["position"]),
        "videos": videos[:MAX_VIDEOS],
        "truncated": len(videos) > MAX_VIDEOS,
    }


def run(kind: str, url: str) -> dict[str, Any]:
    import yt_dlp

    config = get_config()
    config.ensure_dirs()
    workdir = Path(tempfile.mkdtemp(prefix="inspect-", dir=config.tmp_dir))
    try:
        options = base_options(workdir, Logger()) | {"skip_download": True, "ignore_no_formats_error": True}
        if kind == "playlist":
            # Solo la lista: consultar cada vídeo tardaría minutos.
            options |= {"noplaylist": False, "extract_flat": "in_playlist", "playlistend": MAX_VIDEOS + 1}
        with yt_dlp.YoutubeDL(options) as ydl:
            info = ydl.extract_info(url, download=False)
            return {"result": summarize_playlist(info) if kind == "playlist" else summarize(info)}
    except AppError as error:
        return {"error": error.message}
    except yt_dlp.utils.YoutubeDLError as error:
        return {"error": messages.translate(str(error))}
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


if __name__ == "__main__":
    print(json.dumps(run(**json.load(sys.stdin))))
