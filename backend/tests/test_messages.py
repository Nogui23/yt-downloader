import pytest

from app.downloads.messages import translate


@pytest.mark.parametrize(("raw", "expected"), [
    ("ERROR: [youtube] jNQXAC9IVRw: Sign in to confirm you’re not a bot. Use --cookies", "robot"),
    ("ERROR: [youtube] jNQXAC9IVRw: Private video. Sign in if you've been granted access", "privado"),
    ("ERROR: [youtube] jNQXAC9IVRw: Video unavailable", "no está disponible"),
    ("ERROR: [youtube] aaaaaaaaaaa: This video is unavailable", "no está disponible"),
    ("ERROR: [youtube:tab] RDdQw4w9WgXcQ: YouTube said: This playlist type is unviewable.", "mezclas"),
    ("ERROR: unable to download video data: HTTP Error 403: Forbidden", "403"),
    ("\x1b[0;31mERROR:\x1b[0m Algo rarísimo", "ha fallado: Algo rarísimo"),
])  # fmt: skip
def test_translate(raw, expected):
    assert expected in translate(raw)
