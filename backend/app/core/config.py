"""Configuración leída del entorno. Los valores por defecto sirven para desarrollo."""

from __future__ import annotations

import os
import shutil
import sys
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[2]
REPO_DIR = BACKEND_DIR.parent
_EXE = ".exe" if os.name == "nt" else ""


@dataclass(frozen=True)
class Config:
    data_dir: Path
    media_dir: Path
    static_dir: Path
    ffmpeg_dir: Path | None
    host: str
    port: int
    allowed_hosts: frozenset[str]
    keep_seconds: float

    @property
    def db_path(self) -> Path:
        return self.data_dir / "app.db"

    @property
    def tmp_dir(self) -> Path:
        return self.data_dir / "tmp"

    @property
    def thumbs_dir(self) -> Path:
        return self.data_dir / "thumbs"

    @property
    def cache_dir(self) -> Path:
        return self.data_dir / "cache"

    @property
    def cookies_path(self) -> Path:
        return self.data_dir / "secrets" / "cookies.txt"

    def tool(self, name: str) -> str:
        """Ruta de ffmpeg o ffprobe."""
        if self.ffmpeg_dir:
            return str(self.ffmpeg_dir / f"{name}{_EXE}")
        return shutil.which(name) or name

    @property
    def deno_path(self) -> str:
        # El paquete `deno` de PyPI deja el binario junto al intérprete del entorno virtual.
        local = Path(sys.executable).parent / f"deno{_EXE}"
        return str(local) if local.exists() else (shutil.which("deno") or "deno")

    def ensure_dirs(self) -> None:
        for path in (self.data_dir, self.media_dir, self.tmp_dir, self.thumbs_dir, self.cache_dir):
            path.mkdir(parents=True, exist_ok=True)
        self.cookies_path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)


@lru_cache
def get_config() -> Config:
    env = os.environ.get
    data = Path(env("DYT_DATA_DIR") or REPO_DIR / ".data").resolve()
    ffmpeg = env("DYT_FFMPEG_DIR")
    if not ffmpeg and (REPO_DIR / ".tools" / "ffmpeg" / "bin").is_dir():
        ffmpeg = str(REPO_DIR / ".tools" / "ffmpeg" / "bin")
    return Config(
        data_dir=data,
        media_dir=Path(env("DYT_MEDIA_DIR") or data / "media").resolve(),
        static_dir=Path(env("DYT_STATIC_DIR") or REPO_DIR / "frontend" / "dist").resolve(),
        ffmpeg_dir=Path(ffmpeg).resolve() if ffmpeg else None,
        host=env("DYT_HOST") or "127.0.0.1",
        port=int(env("DYT_PORT") or 8080),
        allowed_hosts=frozenset((env("DYT_ALLOWED_HOSTS") or "").lower().replace(",", " ").split()),
        keep_seconds=float(env("DYT_KEEP_MINUTES") or 15) * 60,
    )
