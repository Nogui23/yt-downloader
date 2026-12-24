from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any

from ..core.config import get_config


def probe_streams(path: Path) -> dict[str, Any]:
    command = [get_config().tool("ffprobe"), "-v", "error", "-show_format", "-show_streams", "-of", "json", str(path)]
    done = subprocess.run(command, capture_output=True, text=True, encoding="utf-8", timeout=60, check=True)
    data = json.loads(done.stdout)
    streams = data.get("streams", [])
    # La miniatura incrustada también figura como pista de vídeo.
    video = next(
        (s for s in streams if s["codec_type"] == "video" and not s.get("disposition", {}).get("attached_pic")), {}
    )
    audio = next((s for s in streams if s["codec_type"] == "audio"), {})
    return {"video": video, "audio": audio, "format": data.get("format", {})}


def probe(path: Path) -> dict[str, Any]:
    data = probe_streams(path)
    video, audio, duration = data["video"], data["audio"], data["format"].get("duration")
    return {
        "duration": float(duration) if duration else None,
        "width": video.get("width"),
        "height": video.get("height"),
        "vcodec": video.get("codec_name"),
        "acodec": audio.get("codec_name"),
    }


def thumbnail_command(source: Path, target: Path) -> list[str]:
    return [
        get_config().tool("ffmpeg"), "-v", "error", "-nostdin", "-y", "-i", str(source),
        "-frames:v", "1", "-vf", "scale='min(640,iw)':-2", "-q:v", "4", str(target),
    ]  # fmt: skip


def make_thumbnail(source: Path, target: Path) -> bool:
    done = subprocess.run(thumbnail_command(source, target), capture_output=True, timeout=60)
    return done.returncode == 0 and target.exists()
