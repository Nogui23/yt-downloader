"""Opciones de yt-dlp. Este módulo solo se usa dentro de subprocesos, de modo que una
actualización de yt-dlp se aplica al siguiente trabajo sin reiniciar nada."""

from __future__ import annotations

import logging
import shutil
from pathlib import Path
from typing import Any

from ..core.config import get_config
from . import release
from .formats import DownloadOptions, selector

log = logging.getLogger("ytdlp")

EMBEDS_THUMBNAIL = {"mp4", "mkv", "mp3", "m4a", "opus", "flac"}
EMBEDS_SUBTITLES = {"mp4", "mkv", "webm"}


class Logger:
    def __init__(self) -> None:
        self.warnings: list[str] = []

    def debug(self, message: str) -> None:
        pass

    def info(self, message: str) -> None:
        pass

    def warning(self, message: str) -> None:
        self.warnings.append(message)
        log.warning("%s", message)

    def error(self, message: str) -> None:
        log.error("%s", message)


def base_options(workdir: Path, logger: Logger) -> dict[str, Any]:
    config = get_config()
    options: dict[str, Any] = {
        "logger": logger,
        "quiet": True,
        "noprogress": True,
        "noplaylist": True,
        "js_runtimes": {"deno": {"path": release.deno_path()}},
        "ffmpeg_location": str(config.ffmpeg_dir) if config.ffmpeg_dir else None,
        "cachedir": str(config.data_dir / "cache"),
        "socket_timeout": 20,
        "retries": 5,
        "fragment_retries": 10,
        "extractor_retries": 2,
    }
    if config.cookies_path.exists():
        # yt-dlp reescribe el archivo: cada trabajo usa su copia para no estropear el original.
        copy = workdir / "cookies.txt"
        copy.touch(mode=0o600)
        shutil.copyfile(config.cookies_path, copy)
        options["cookiefile"] = str(copy)
    return options


def output_suffix(options: DownloadOptions) -> str:
    return {"video": options.container, "audio": options.audio_format, "thumbnail": "jpg"}[options.kind]


def embeds_subtitles(options: DownloadOptions) -> bool:
    return bool(options.subtitles and options.subtitles.mode == "embed" and output_suffix(options) in EMBEDS_SUBTITLES)


def download_options(options: DownloadOptions, workdir: Path) -> dict[str, Any]:
    """Opciones propias de cada tipo de descarga (sin red ni efectos: se comprueba en los tests)."""
    result: dict[str, Any] = {
        "outtmpl": {"default": str(workdir / "media.%(ext)s")},
        "writethumbnail": True,
        "overwrites": False,
        "continuedl": True,
        "concurrent_fragment_downloads": 4,
    }
    pps: list[dict[str, Any]] = [{"key": "FFmpegThumbnailsConvertor", "format": "jpg", "when": "before_dl"}]
    if options.kind == "thumbnail":
        return result | {"skip_download": True, "postprocessors": pps, "ignore_no_formats_error": True}

    result["format"] = selector(options)
    if options.kind == "audio":
        pps.append({
            "key": "FFmpegExtractAudio",
            "preferredcodec": options.audio_format,
            "preferredquality": str(options.bitrate) if options.audio_format == "mp3" else None,
        })  # fmt: skip
    else:
        result["merge_output_format"] = options.container
        # Solo actúa si la pista única venía en otro contenedor; copia sin recodificar.
        pps.append({"key": "FFmpegVideoRemuxer", "preferedformat": options.container})

    if options.subtitles:
        embed = embeds_subtitles(options)
        result |= {
            "writesubtitles": True,
            "writeautomaticsub": True,
            "subtitleslangs": options.subtitles.langs,
            "subtitlesformat": "vtt" if embed and options.container == "webm" else "srt/vtt/best",
        }
        if embed:
            pps.append({"key": "FFmpegEmbedSubtitle", "already_have_subtitle": False})
        else:
            pps.append({"key": "FFmpegSubtitlesConvertor", "format": "srt", "when": "before_dl"})

    pps.append({"key": "FFmpegMetadata", "add_metadata": True, "add_chapters": True})
    if output_suffix(options) in EMBEDS_THUMBNAIL:
        # Con True conserva el archivo, que después se usa como miniatura en la aplicación.
        pps.append({"key": "EmbedThumbnail", "already_have_thumbnail": True})
    return result | {"postprocessors": pps}
