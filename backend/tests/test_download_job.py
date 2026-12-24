"""Descarga completa sin YouTube: yt-dlp baja pistas de un servidor local y las procesa con ffmpeg."""

import functools
import http.server
import json
import subprocess
import threading

import mutagen
import pytest
import yt_dlp

from app.core import config, db
from app.core.config import get_config
from app.downloads import job as download
from app.media.probe import probe
from app.worker import groups, jobs

ID = "jNQXAC9IVRw"
SRT = "1\n00:00:00,000 --> 00:00:01,000\nHola\n"
VTT = "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHola\n"


@pytest.fixture(scope="module")
def site(tmp_path_factory):
    root = tmp_path_factory.mktemp("sitio")
    config.get_config.cache_clear()
    ffmpeg = config.get_config().tool("ffmpeg")
    video = ["-f", "lavfi", "-i", "testsrc=size=320x240:rate=10:duration=2"]
    audio = ["-f", "lavfi", "-i", "sine=duration=2"]
    for name, args in {
        "v.mp4": [*video, "-c:v", "libx264", "-pix_fmt", "yuv420p"],
        "v.webm": [*video, "-c:v", "libvpx-vp9", "-cpu-used", "8"],
        "a.m4a": [*audio, "-c:a", "aac"],
        "a.webm": [*audio, "-c:a", "libopus"],
        "t.webp": [*video, "-frames:v", "1"],
    }.items():
        subprocess.run([ffmpeg, "-v", "error", "-y", *args, str(root / name)], check=True, timeout=60)
    (root / "s.srt").write_text(SRT)
    (root / "s.vtt").write_text(VTT)

    class Handler(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *_):
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=root))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_port}", root
    server.shutdown()


@pytest.fixture
def run(site, monkeypatch):
    base, root = site

    def raw(**extra):
        def fmt(id, name, ext, vcodec, acodec):
            size = {"width": 320, "height": 240, "fps": 10} if vcodec != "none" else {"abr": 100}
            return dict(format_id=id, url=f"{base}/{name}", ext=ext, vcodec=vcodec, acodec=acodec, protocol="http",
                        filesize=(root / name).stat().st_size, **size)  # fmt: skip

        return {
            "id": ID, "title": "Prueba: vídeo/1", "channel": "Canal", "uploader": "Canal", "upload_date": "20240102",
            "extractor": "youtube", "extractor_key": "Youtube", "webpage_url": f"https://www.youtube.com/watch?v={ID}",
            "duration": 2, "thumbnails": [{"url": f"{base}/t.webp"}],
            "chapters": [{"start_time": 0, "end_time": 1, "title": "Uno"}, {"start_time": 1, "end_time": 2, "title": "Dos"}],
            "subtitles": {"es": [{"ext": "srt", "url": f"{base}/s.srt"}, {"ext": "vtt", "url": f"{base}/s.vtt"}]},
            "formats": [fmt("1", "v.mp4", "mp4", "avc1", "none"), fmt("2", "v.webm", "webm", "vp9", "none"),
                        fmt("3", "a.m4a", "m4a", "none", "mp4a.40.2"), fmt("4", "a.webm", "webm", "none", "opus")],
            **extra,
        }  # fmt: skip

    def start(options, group=None, **extra):
        monkeypatch.setattr(
            yt_dlp.YoutubeDL, "extract_info", lambda self, url, download: self.process_ie_result(raw(**extra), download=False)
        )
        url = f"https://www.youtube.com/watch?v={ID}"
        if group:
            with db.transaction() as conn:
                groups.create(conn, group, [{"id": ID, "url": url, "title": "?", "position": 7}], options)
            job_id = jobs.list_all()[0]["id"]
        else:
            job_id = jobs.create("download", url, options, {"title": "?"})
        download.run(jobs.claim())
        job = jobs.get(job_id)
        with db.connect() as conn:
            media = conn.execute("SELECT * FROM media").fetchone()
        assert not list(get_config().tmp_dir.iterdir())
        return job, media

    return start


def tags(path):
    ffprobe = get_config().tool("ffprobe")
    command = [ffprobe, "-v", "error", "-show_format", "-show_streams", "-show_chapters", "-of", "json", str(path)]
    return json.loads(subprocess.run(command, capture_output=True, text=True, encoding="utf-8", check=True).stdout)


@pytest.mark.parametrize(("container", "vcodec", "acodec"), [
    ("mp4", "h264", "aac"), ("mkv", "vp9", "opus"), ("webm", "vp9", "opus"),
])  # fmt: skip
def test_video(run, env, container, vcodec, acodec):
    job, media = run({"container": container, "subtitles": {"langs": ["es"], "mode": "embed"}})
    assert (job["status"], job["error"], job["warning"], job["progress"]) == ("done", None, None, 1)
    path = env.media_dir / media["path"]
    assert path.name == f"Prueba vídeo 1.{container}"
    details = probe(path)
    # Los mismos códecs que en origen: no se ha recodificado.
    assert (details["vcodec"], details["acodec"], details["height"]) == (vcodec, acodec, 240)
    data = tags(path)
    assert len(data["chapters"]) == 2
    assert any(s["codec_type"] == "subtitle" for s in data["streams"])
    assert {k.lower(): v for k, v in data["format"]["tags"].items()}["title"] == "Prueba: vídeo/1"
    assert (env.thumbs_dir / f"{media['id']}.jpg").exists()
    expected = ["Prueba vídeo 1.jpg"] if container == "webm" else []
    assert json.loads(media["sidecars"]) == expected
    embedded = any(s.get("disposition", {}).get("attached_pic") for s in data["streams"])
    attached = any("image" in s.get("tags", {}).get("mimetype", "") for s in data["streams"])
    assert (embedded or attached) == (container != "webm")


@pytest.mark.parametrize(("name", "codec"), [
    ("mp3", "mp3"), ("m4a", "aac"), ("opus", "opus"), ("flac", "flac"), ("wav", "pcm_s16le"),
])  # fmt: skip
def test_audio(run, env, name, codec):
    job, media = run({"kind": "audio", "audio_format": name, "bitrate": 320})
    assert (job["status"], job["error"]) == ("done", None)
    path = env.media_dir / media["path"]
    assert path.suffix == f".{name}" and media["acodec"] == codec
    if name == "wav":
        assert json.loads(media["sidecars"]) == ["Prueba vídeo 1.jpg"]
        return
    file = mutagen.File(path)
    text = str(dict(file.tags))
    assert "Prueba: vídeo/1" in text
    picture = getattr(file, "pictures", None) or any(k in text for k in ("APIC", "covr", "metadata_block_picture"))
    assert picture
    if name == "mp3":
        assert file.info.bitrate == 320000


def test_thumbnail_and_srt(run, env):
    job, media = run({"kind": "thumbnail"})
    assert job["status"] == "done" and media["path"] == "Prueba vídeo 1.jpg" and media["kind"] == "image"


def test_srt_sidecar(run, env):
    job, media = run({"kind": "audio", "audio_format": "mp3", "subtitles": {"langs": ["es", "fr"], "mode": "embed"}})
    assert json.loads(media["sidecars"]) == ["Prueba vídeo 1.es.srt"]
    assert "Hola" in (env.media_dir / "Prueba vídeo 1.es.srt").read_text()
    assert "fr" in job["warning"]
    listed = jobs.list_all()[0]["file"]
    assert listed == {"name": "Prueba vídeo 1.mp3", "size": media["size"], "sidecars": ["Prueba vídeo 1.es.srt"], "lasts": 900, "held": 0}


def test_playlist_goes_to_its_own_numbered_folder(run, env):
    playlist = {"id": "PL1234567890", "url": "u", "title": "Mi lista: ../1", "count": 120}
    job, media = run({"container": "webm"}, group=playlist)
    assert (job["status"], job["error"]) == ("done", None)
    assert media["path"] == "Mi lista .. 1/007 - Prueba vídeo 1.webm" and media["group_id"] == job["group_id"]
    assert json.loads(media["sidecars"]) == ["Mi lista .. 1/007 - Prueba vídeo 1.jpg"]
    assert groups.files(job["group_id"]) == [media["path"], *json.loads(media["sidecars"])]
    assert all((env.media_dir / path).is_file() for path in groups.files(job["group_id"]))


def test_failed_subtitles_do_not_lose_the_video(run, site):
    broken = {"es": [{"ext": "srt", "url": f"{site[0]}/no-existe.srt"}]}
    job, media = run({"subtitles": {"langs": ["es"], "mode": "embed"}}, subtitles=broken)
    assert job["status"] == "done" and "subtítulos" in job["warning"] and media


def test_failures_leave_nothing_behind(run, env, site, monkeypatch):
    job, media = run({}, live_status="is_live")
    assert job["status"] == "failed" and "directo" in job["error"] and media is None
    broken = [{"format_id": "1", "url": f"{site[0]}/nada.mp4", "ext": "mp4", "vcodec": "avc1", "acodec": "none", "height": 240, "protocol": "http"}]
    job, media = run({}, formats=broken)
    assert job["status"] == "failed" and media is None
    monkeypatch.setattr(download, "ensure_free_space", lambda *_: (_ for _ in ()).throw(download.AppError("No hay espacio suficiente")))
    job, media = run({})
    assert "espacio" in job["error"] and not list(env.media_dir.iterdir())
