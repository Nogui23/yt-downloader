import pytest

from app.core.errors import AppError
from app.downloads.urls import parse

ID = "jNQXAC9IVRw"
LIST = "PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf"


@pytest.mark.parametrize("url", [
    f"https://www.youtube.com/watch?v={ID}",
    f"http://youtube.com/watch?v={ID}&t=10s",
    f"https://m.youtube.com/watch?app=desktop&v={ID}",
    f"https://music.youtube.com/watch?v={ID}",
    f"https://YOUTU.BE/{ID}?si=abc",
    f"youtu.be/{ID}",
    f"  https://www.youtube.com/shorts/{ID}  ",
    f"https://www.youtube.com/live/{ID}",
    f"https://www.youtube-nocookie.com/embed/{ID}",
    f"https://www.youtube.com:443/watch?v={ID}",
])  # fmt: skip
def test_videos(url):
    target = parse(url)
    assert (target.kind, target.url) == ("video", f"https://www.youtube.com/watch?v={ID}")


def test_playlists():
    assert parse(f"https://www.youtube.com/playlist?list={LIST}").url == f"https://www.youtube.com/playlist?list={LIST}"
    mixed = parse(f"https://www.youtube.com/watch?v={ID}&list={LIST}&index=2")
    assert (mixed.kind, mixed.id, mixed.playlist_id) == ("video", ID, LIST)


@pytest.mark.parametrize("url", [
    "", "hola", "https://vimeo.com/123",
    f"https://youtube.com.malo.net/watch?v={ID}",
    f"https://malo.net/youtube.com/watch?v={ID}",
    f"https://notyoutube.com/watch?v={ID}",
    f"https://www.youtube.com@malo.net/watch?v={ID}",
    f"https://user:pass@www.youtube.com/watch?v={ID}",
    f"https://malo.net\\@www.youtube.com/watch?v={ID}",
    f"https://malo.net#www.youtube.com/watch?v={ID}",
    f"https://www.youtube.com:8080/watch?v={ID}",
    f"https://www.youtube.com:x/watch?v={ID}",
    f"https://www.youtube.com./watch?v={ID}",
    f"ftp://www.youtube.com/watch?v={ID}",
    "file:///etc/passwd", "http://127.0.0.1/watch?v=" + ID, "http://[::1/watch",
    "https://www.youtube.com/", "https://www.youtube.com/@canal", "https://www.youtube.com/watch?v=corto",
    f"https://www.youtube.com/watch?v={ID}/../x", "https://www.youtube.com/playlist?list=--exec",
    f"https://www.youtube.com/watch?v={ID}\nhttps://malo.net",
])  # fmt: skip
def test_rejected(url):
    with pytest.raises(AppError):
        parse(url)
