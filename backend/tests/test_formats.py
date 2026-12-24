import pytest
from pydantic import ValidationError

from app.downloads.formats import DownloadOptions, estimate, pick, pick_audio, selector, summarize, tier


def v(id, w, h, codec, ext="mp4", size=1000, fps=30, protocol="https", acodec="none", **extra):
    return dict(format_id=id, width=w, height=h, vcodec=codec, acodec=acodec, ext=ext, filesize=size, fps=fps,
                protocol=protocol, tbr=(size or 0) / 10, **extra)  # fmt: skip


def a(id, codec, abr, ext="m4a", **extra):
    return dict(format_id=id, vcodec="none", acodec=codec, abr=abr, ext=ext, filesize=int(abr * 10), protocol="https", **extra)


# Calcado de la respuesta real de YouTube para un vídeo 4K.
FORMATS = [
    dict(format_id="sb0", ext="mhtml", protocol="mhtml", vcodec="none", acodec="none", width=320, height=180),
    a("251-drc", "opus", 129.4, "webm"), a("140", "mp4a.40.2", 129.5), a("251", "opus", 128.7, "webm"),
    a("258", "mp4a.40.2", 387.8, audio_channels=6), a("380", "ac-3", 384.1, audio_channels=6),
    dict(format_id="773", ext="m4a", vcodec=None, acodec=None, protocol="https", filesize=5),
    v("18", 640, 360, "avc1.42001E", size=None, acodec="mp4a.40.2"),
    v("134", 640, 360, "avc1.4D401E"), v("243", 640, 360, "vp9", "webm"),
    v("312", 1920, 1080, "avc1.64002A", fps=60, protocol="m3u8_native", size=None),
    v("299", 1920, 1080, "avc1.64002A", fps=60, size=2800), v("137", 1920, 1080, "avc1.640028", size=2000),
    v("303", 1920, 1080, "vp9", "webm", fps=60, size=2600), v("399", 1920, 1080, "av01.0.09M.08", fps=60, size=1300),
    v("315", 3840, 2160, "vp9", "webm", fps=60, size=14000), v("401", 3840, 2160, "av01.0.13M.08", fps=60, size=7000),
    v("337", 3840, 2160, "vp09.02.51.10", "webm", fps=60, size=16000, dynamic_range="HDR10"),
]  # fmt: skip


def ids(**options):
    return [f["format_id"] for f in pick(FORMATS, DownloadOptions(**options))]


@pytest.mark.parametrize(("options", "expected"), [
    ({"container": "mp4", "quality": 1080}, ["299", "140"]),
    ({"container": "mp4", "quality": "max"}, ["401", "140"]),
    ({"container": "mkv", "quality": "max"}, ["401", "251"]),
    ({"container": "webm", "quality": "max"}, ["315", "251"]),
    ({"container": "webm", "quality": 1080}, ["303", "251"]),
    ({"container": "mp4", "quality": 1440}, ["299", "140"]),
    ({"container": "mp4", "quality": 144}, ["134", "140"]),
    ({"kind": "audio", "audio_format": "mp3"}, ["251"]),
    ({"kind": "audio", "audio_format": "m4a"}, ["140"]),
    ({"kind": "audio", "audio_format": "opus"}, ["251"]),
])  # fmt: skip
def test_pick(options, expected):
    assert ids(**options) == expected


def test_original_language_wins():
    dubbed = [a("251-1", "opus", 160, "webm", language_preference=-1), a("251-0", "opus", 120, "webm", language_preference=10)]
    assert pick_audio(dubbed, ("opus",))["format_id"] == "251-0"


def test_tier_vertical_and_ultrawide():
    assert tier({"width": 1080, "height": 1920}) == 1080
    assert tier({"width": 1920, "height": 804}) == 1080
    assert tier({"width": 1440, "height": 1080}) == 1080
    assert tier({"height": 720}) == 720


def test_muxed_only_and_drm():
    muxed = [v("18", 640, 360, "avc1", acodec="mp4a.40.2", abr=96)]
    assert [f["format_id"] for f in pick(muxed, DownloadOptions(container="mkv"))] == ["18"]
    assert [f["format_id"] for f in pick(muxed, DownloadOptions(kind="audio"))] == ["18"]
    assert pick(muxed, DownloadOptions(container="webm")) is None
    assert pick([v("1", 640, 360, "avc1", has_drm=True)], DownloadOptions()) is None


def test_silent_video():
    assert len(pick([v("134", 640, 360, "avc1")], DownloadOptions())) == 1


def test_summary_and_sizes():
    data = summarize(FORMATS, 100)
    assert [r["quality"] for r in data["video"]["mp4"]] == [2160, 1080, 360]
    assert data["video"]["mp4"][1] | {"size": 0} == {
        "quality": 1080, "width": 1920, "height": 1080, "fps": 60, "codec": "h264", "size": 0}  # fmt: skip
    assert data["video"]["mp4"][1]["size"] == 2800 + 1295
    assert data["audio"]["mp3-320"] == 320 * 125 * 100
    assert estimate(FORMATS, DownloadOptions(kind="audio", audio_format="mp3"), None) is None
    assert summarize([], 10) == {"video": {"mp4": [], "mkv": [], "webm": []}, "audio": {}}


def test_selector_merges():
    merged = list(selector(DownloadOptions(quality=1080))({"formats": FORMATS}))
    assert merged[0]["format_id"] == "299+140" and merged[0]["ext"] == "mp4"
    assert list(selector(DownloadOptions())({"formats": []})) == []


@pytest.mark.parametrize("bad", [
    {"container": "avi"}, {"quality": "1080p"}, {"quality": 99999}, {"bitrate": 64},
    {"subtitles": {"langs": ["--exec"], "mode": "srt"}} | {"kind": "x"},
    {"subtitles": {"langs": ["es.*"]}}, {"subtitles": {"langs": []}},
])  # fmt: skip
def test_invalid_options(bad):
    with pytest.raises(ValidationError):
        DownloadOptions(**bad)
