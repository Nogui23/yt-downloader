"""Elección de pistas. La misma función sirve para estimar tamaños en la vista previa y para
descargar, así que lo que se anuncia es lo que se baja."""

from __future__ import annotations

import re
from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field, StringConstraints

Format = dict[str, Any]
TIERS = [144, 240, 360, 480, 720, 1080, 1440, 2160, 4320]
VIDEO_CONTAINERS = ("mp4", "mkv", "webm")
AUDIO_FORMATS = ("mp3", "m4a", "opus", "flac", "wav")
MP3_BITRATES = (128, 192, 320)


class Subtitles(BaseModel):
    langs: list[Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9-]{1,24}$")]] = Field(min_length=1, max_length=10)
    mode: Literal["embed", "srt"] = "embed"


class DownloadOptions(BaseModel):
    kind: Literal["video", "audio", "thumbnail"] = "video"
    container: Literal["mp4", "mkv", "webm"] = "mp4"
    quality: Literal["max"] | Annotated[int, Field(ge=144, le=4320)] = "max"
    audio_format: Literal["mp3", "m4a", "opus", "flac", "wav"] = "mp3"
    bitrate: Literal[128, 192, 320] = 192
    subtitles: Subtitles | None = None


def codec_family(codec: str | None) -> str:
    codec = (codec or "none").lower()
    for prefix, family in (
        ("avc", "h264"), ("h264", "h264"), ("hev", "h265"), ("hvc", "h265"), ("av01", "av1"), ("av1", "av1"),
        ("vp9", "vp9"), ("vp09", "vp9"), ("vp8", "vp8"), ("mp4a", "aac"), ("aac", "aac"), ("opus", "opus"),
        ("vorbis", "vorbis"), ("ac-3", "ac3"), ("ec-3", "eac3"),
    ):  # fmt: skip
        if codec.startswith(prefix):
            return family
    return "none" if codec == "none" else codec


def tier(fmt: Format) -> int:
    """Calidad nominal (1080, 720…) también en vertical y en formatos más anchos que 16:9."""
    width, height = fmt.get("width") or 0, fmt.get("height") or 0
    short, long = sorted((width, height)) if width and height else (height or 0, 0)
    size = max(short, long * 9 / 16)
    return min(TIERS, key=lambda t: abs(t - size))


def _usable(fmt: Format) -> bool:
    return not fmt.get("has_drm") and fmt.get("ext") != "mhtml" and fmt.get("protocol") != "mhtml"


def _has_video(fmt: Format) -> bool:
    return _usable(fmt) and codec_family(fmt.get("vcodec")) != "none" and bool(fmt.get("height"))


def _audio_only(fmt: Format) -> bool:
    return (
        _usable(fmt)
        and codec_family(fmt.get("vcodec")) == "none"
        and fmt.get("acodec") not in (None, "none")
        and not str(fmt.get("format_id", "")).endswith("-drc")
    )


def _direct(fmt: Format) -> int:
    return 0 if "m3u8" in str(fmt.get("protocol")) else 1


def pick_audio(formats: list[Format], prefer: tuple[str, ...], only: bool = False) -> Format | None:
    """Mejor pista de audio: idioma original, códec preferido, estéreo y mayor tasa de bits."""
    candidates = [f for f in formats if _audio_only(f)]
    if only:
        candidates = [f for f in candidates if codec_family(f["acodec"]) in prefer]

    def score(fmt: Format) -> tuple:
        family = codec_family(fmt["acodec"])
        return (
            fmt.get("language_preference") if fmt.get("language_preference") is not None else -1,
            len(prefer) - prefer.index(family) if family in prefer else 0,
            (fmt.get("audio_channels") or 2) <= 2,
            _direct(fmt),
            fmt.get("abr") or fmt.get("tbr") or 0,
        )

    return max(candidates, key=score, default=None)


# Por contenedor: códecs de vídeo por orden, códecs de audio por orden y si es una lista cerrada.
_RULES = {
    "mp4": (("h264", "av1", "vp9", "h265"), ("aac", "opus"), False),
    "mkv": (("av1", "vp9", "h264"), ("opus", "aac"), False),
    "webm": (("vp9", "av1", "vp8"), ("opus", "vorbis"), True),
}


def pick_video(formats: list[Format], container: str, quality: str | int) -> list[Format] | None:
    """Devuelve [vídeo, audio] o una única pista. Nunca obliga a recodificar."""
    codecs, audio_codecs, strict = _RULES[container]
    audio = pick_audio(formats, audio_codecs, only=strict)

    def allowed(fmt: Format) -> bool:
        if codec_family(fmt["vcodec"]) not in codecs:
            return False
        muxed = codec_family(fmt.get("acodec"))
        return muxed == "none" or not strict or muxed in audio_codecs

    candidates = [f for f in formats if _has_video(f) and allowed(f)]
    if not candidates:
        return None
    tiers = {tier(f) for f in candidates}
    if quality != "max":
        tiers = {t for t in tiers if t <= int(quality)} or {min(tiers)}
    target = max(tiers)

    def score(fmt: Format) -> tuple:
        separate = codec_family(fmt.get("acodec")) == "none"
        return (
            separate if audio else not separate,
            fmt.get("dynamic_range") in (None, "SDR"),
            round((fmt.get("fps") or 0) / 10),
            -codecs.index(codec_family(fmt["vcodec"])),
            _direct(fmt),
            fmt.get("tbr") or fmt.get("vbr") or 0,
        )

    video = max((f for f in candidates if tier(f) == target), key=score)
    needs_audio = codec_family(video.get("acodec")) == "none"
    return [video, audio] if needs_audio and audio else [video]


def pick_for_audio(formats: list[Format], audio_format: str) -> list[Format] | None:
    prefer = ("aac",) if audio_format == "m4a" else ("opus", "aac")
    if audio := pick_audio(formats, prefer):
        return [audio]
    # Vídeos muy antiguos: solo hay pistas con vídeo y audio juntos.
    muxed = [f for f in formats if _has_video(f) and codec_family(f.get("acodec")) != "none"]
    return [max(muxed, key=lambda f: f.get("abr") or f.get("tbr") or 0)] if muxed else None


def pick(formats: list[Format], options: DownloadOptions) -> list[Format] | None:
    if options.kind == "audio":
        return pick_for_audio(formats, options.audio_format)
    return pick_video(formats, options.container, options.quality)


def size_of(fmt: Format, duration: float | None) -> int | None:
    if size := fmt.get("filesize") or fmt.get("filesize_approx"):
        return int(size)
    if duration and (rate := fmt.get("tbr") or fmt.get("abr") or fmt.get("vbr")):
        return int(rate * 1000 / 8 * duration)
    return None


def estimate(formats: list[Format], options: DownloadOptions, duration: float | None) -> int | None:
    if options.kind == "audio" and options.audio_format in ("mp3", "flac", "wav"):
        # FLAC depende del contenido; 900 kbps es una media prudente para música en estéreo.
        kbps = {"mp3": options.bitrate, "wav": 1536, "flac": 900}[options.audio_format]
        return int(kbps * 125 * duration) if duration else None
    sizes = [size_of(f, duration) for f in pick(formats, options) or []]
    return sum(sizes) if sizes and all(sizes) else None  # type: ignore[arg-type]


def summarize(formats: list[Format], duration: float | None) -> dict[str, Any]:
    """Calidades realmente disponibles por contenedor, con tamaño estimado."""
    video: dict[str, list[dict[str, Any]]] = {}
    for container in VIDEO_CONTAINERS:
        rows = []
        for size in sorted({tier(f) for f in formats if _has_video(f)}, reverse=True):
            options = DownloadOptions(container=container, quality=size)
            picked = pick(formats, options)
            if not picked or tier(picked[0]) != size:
                continue
            rows.append({
                "quality": size,
                "width": picked[0].get("width"),
                "height": picked[0].get("height"),
                "fps": round(picked[0].get("fps") or 0) or None,
                "codec": codec_family(picked[0]["vcodec"]),
                "size": estimate(formats, options, duration),
            })  # fmt: skip
        video[container] = rows
    audio: dict[str, int | None] = {}
    if pick_for_audio(formats, "mp3"):
        for name in AUDIO_FORMATS:
            for rate in MP3_BITRATES if name == "mp3" else (192,):
                key = f"mp3-{rate}" if name == "mp3" else name
                audio[key] = estimate(formats, DownloadOptions(kind="audio", audio_format=name, bitrate=rate), duration)
    return {"video": video, "audio": audio}


def selector(options: DownloadOptions):
    """Adaptador para el parámetro `format` de yt-dlp, que admite una función."""

    def choose(ctx: dict[str, Any]):
        picked = pick(ctx["formats"], options)
        if not picked:
            return
        if len(picked) == 1:
            yield picked[0]
            return
        video, audio = picked
        yield {
            "format_id": f"{video['format_id']}+{audio['format_id']}",
            "format": f"{video['format_id']}+{audio['format_id']}",
            "ext": options.container,
            "requested_formats": [video, audio],
            "protocol": f"{video['protocol']}+{audio['protocol']}",
            "width": video.get("width"),
            "height": video.get("height"),
            "vcodec": video["vcodec"],
            "acodec": audio["acodec"],
        }

    return choose


def clean_lang_name(name: str | None, code: str) -> str:
    return re.sub(r"\s*\(auto-generated\)$", "", name or code)
