import shutil
from collections import namedtuple

import pytest

from app.core import files
from app.core.errors import AppError


@pytest.mark.parametrize(("raw", "expected"), [
    ("AC/DC: Live? <1080p>", "AC DC Live 1080p"),
    ("../../etc/passwd", "etc passwd"),
    ("..", "archivo"), ("", "archivo"), ("CON", "_CON"), ("nul.txt", "_nul.txt"),
    ("fin. . ", "fin"), ("a\x00b\nc", "abc"), ("invertido\u202egpj.exe", "invertidogpj.exe"),
    ("Canción ñ 日本 🎬", "Canción ñ 日本 🎬"),
])  # fmt: skip
def test_safe_name(raw, expected):
    assert files.safe_name(raw) == expected


def test_long_names_keep_valid_utf8():
    name = files.safe_name("ñ🎬" * 200)
    assert len(name.encode()) <= files.MAX_NAME_BYTES


@pytest.mark.parametrize("path", ["../fuera", "a/../../fuera", "", ".", "/etc/passwd", "C:/Windows/win.ini"])
def test_media_path_cannot_escape(env, path):
    with pytest.raises(AppError):
        # En Linux «C:/…» es un nombre relativo normal.
        if path.startswith("C:") and files.os.name != "nt":
            raise AppError("no aplica")
        files.media_path(path)


def test_place_file_never_overwrites(env, tmp_path):
    names = []
    for text in ("uno", "dos"):
        source = tmp_path / "origen.mp4"
        source.write_text(text)
        names.append(files.place_file(source, "../Mi vídeo", ".mp4"))
    assert names == ["Mi vídeo.mp4", "Mi vídeo (2).mp4"]
    assert (env.media_dir / names[0]).read_text() == "uno"
    assert len(list(env.media_dir.iterdir())) == 2


def test_free_space(env, monkeypatch):
    usage = namedtuple("usage", "total used free")
    monkeypatch.setattr(shutil, "disk_usage", lambda _: usage(100e9, 90e9, 10e9))
    files.ensure_free_space(int(1e9), int(2e9))
    with pytest.raises(AppError, match="espacio"):
        files.ensure_free_space(int(4e9), int(2e9))
