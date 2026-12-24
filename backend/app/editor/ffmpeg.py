"""Ejecución de ffmpeg con progreso. Siempre con listas de argumentos."""

from __future__ import annotations

import logging
import subprocess
import tempfile
from collections.abc import Callable
from fractions import Fraction
from functools import lru_cache
from pathlib import Path
from typing import Any

from ..core.config import get_config
from ..media.probe import probe_streams

log = logging.getLogger("ffmpeg")
# De HDR a color normal: sin esto, la imagen queda lavada.
TONEMAP = "zscale=t=linear:npl=100,tonemap=hable,zscale=p=bt709:t=bt709:m=bt709:r=tv"
RENDER_NODE = Path("/dev/dri/renderD128")


class FfmpegError(Exception):
    pass


def run(args: list[str], seconds: float = 0, progress: Callable[[float], None] | None = None) -> None:
    """`progress` recibe la parte hecha, de 0 a 1, según el tiempo ya escrito respecto a `seconds`."""
    command = [get_config().tool("ffmpeg"), "-hide_banner", "-v", "error", "-nostdin", "-y", "-progress", "pipe:1", *args]
    with tempfile.TemporaryFile() as errors:
        with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=errors, text=True) as process:
            assert process.stdout
            for line in process.stdout:
                key, _, value = line.strip().partition("=")
                if progress and seconds and key == "out_time_us" and value.lstrip("-").isdigit():
                    progress(min(max(int(value) / 1e6 / seconds, 0), 1))
        if process.returncode:
            errors.seek(0, 2)
            errors.seek(max(errors.tell() - 3000, 0))
            raise FfmpegError(errors.read().decode("utf-8", "replace").strip() or f"código {process.returncode}")


@lru_cache(maxsize=64)
def details(path: Path) -> dict[str, Any]:
    """Pistas que se usan y sus datos. La miniatura incrustada no cuenta como vídeo."""
    data = probe_streams(path)
    video, audio = data["video"], data["audio"]
    rate = Fraction(0)
    for key in ("avg_frame_rate", "r_frame_rate"):
        top, _, bottom = (video.get(key) or "0/1").partition("/")
        if int(bottom or 1) and (rate := Fraction(int(top), int(bottom or 1))):
            break
    if not 1 <= rate <= 60:
        rate = Fraction(60 if rate > 60 else 25)
    return {
        "video": video.get("index"),
        "audio": audio.get("index"),
        "width": video.get("width"),
        "height": video.get("height"),
        "fps": rate.limit_denominator(1001),
        "hdr": video.get("color_transfer") in ("smpte2084", "arib-std-b67"),
        "delay": int(video.get("has_b_frames") or 0),
        "pix_fmt": video.get("pix_fmt"),
        "vcodec": video.get("codec_name"),
        "acodec": audio.get("codec_name"),
    }


def has_gpu() -> bool:
    return RENDER_NODE.exists()


@lru_cache(maxsize=1)
def gpu_works() -> bool:
    if not has_gpu():
        return False
    try:
        run(["-vaapi_device", str(RENDER_NODE), "-f", "lavfi", "-i", "color=size=320x240:rate=25", "-frames:v", "5",
             "-vf", "format=nv12,hwupload", "-c:v", "h264_vaapi", "-f", "null", "-"])  # fmt: skip
        return True
    except (FfmpegError, OSError) as error:
        log.warning("La gráfica no se puede usar: %s", error)
        return False
