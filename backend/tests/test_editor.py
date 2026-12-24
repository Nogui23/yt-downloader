import base64
import json
import struct
import subprocess
import time
import zlib

import pytest

from app.core import db
from app.editor import assets, export, ffmpeg
from app.editor.project import Project
from app.media.probe import probe
from app.worker import cleanup, jobs, run_job

COLORS = ["red", "lime", "blue", "yellow", "magenta", "cyan"]
RGB = {"red": (254, 0, 0), "lime": (0, 255, 0), "blue": (0, 0, 254), "yellow": (255, 255, 0), "magenta": (255, 0, 255),
       "cyan": (0, 255, 255), "black": (0, 0, 0), "white": (255, 255, 255)}  # fmt: skip


def tool(env, name, *args):
    return subprocess.run([env.tool(name), "-v", "error", *map(str, args)], check=True, capture_output=True, timeout=60).stdout


@pytest.fixture(scope="module")
def originals(tmp_path_factory):
    """Seis segundos, uno por color, con un fotograma clave cada segundo y un tono que solo suena en los impares."""
    from app.core.config import get_config

    folder, env = tmp_path_factory.mktemp("originales"), get_config()
    get_config.cache_clear()
    parts = [x for c in COLORS for x in ("-f", "lavfi", "-i", f"color={c}:size=320x180:rate=30:duration=1")]
    graph = "".join(f"[{i}]" for i in range(6)) + "concat=n=6[v];sine=f=440:d=6:r=48000,volume='mod(floor(t),2)*4':eval=frame[a]"
    tool(env, "ffmpeg", *parts, "-filter_complex", graph, "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-g", "30",
         "-pix_fmt", "yuv420p", "-c:a", "aac", folder / "a.mp4")  # fmt: skip
    # Vertical, a otra velocidad, sin sonido y con otro códec.
    tool(env, "ffmpeg", "-f", "lavfi", "-i", "color=white:size=180x320:rate=25:duration=2", "-c:v", "libvpx-vp9", folder / "b.webm")
    tool(env, "ffmpeg", "-i", folder / "a.mp4", "-vn", folder / "c.mp3")
    return folder


@pytest.fixture
def add(env, originals):
    def add(name, age=0):
        path = env.media_dir / name
        path.write_bytes((originals / name).read_bytes())
        info = probe(path)
        kind = "video" if info["vcodec"] else "audio"
        with db.connect() as conn:
            conn.execute(
                "INSERT INTO media(id, kind, title, source_url, path, size, duration, width, height, vcodec, acodec, container,"
                " created_at, temporary) VALUES (?, ?, 'Vídeo: «prueba»', 'https://www.youtube.com/watch?v=x', ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)",
                (name[0], kind, name, path.stat().st_size, info["duration"], info["width"], info["height"], info["vcodec"],
                 info["acodec"], path.suffix[1:], time.time() - age),
            )  # fmt: skip
        return name[0]

    return add


def clip(start, end, media="a", **extra):
    return {"id": f"{media}{start}", "media_id": media, "start": start, "end": end, **extra}


def run(client, env, clips, options=None, texts=(), **project):
    body = {"project": {"clips": clips, **project}, "options": options or {}, "texts": list(texts)}
    response = client.post("/api/exports", json=body)
    assert response.status_code == 201, response.json()
    assert jobs.claim()["id"] == response.json()["id"]
    run_job.main(response.json()["id"])
    job = next(j for j in jobs.list_all() if j["id"] == response.json()["id"])
    assert job["status"] == "done", job["error"]
    assert not list(env.tmp_dir.iterdir())
    return env.media_dir / job["file"]["name"]


def color(env, path, at=None, where="iw/2:ih/2"):
    seek = [] if at is None else ["-ss", at]
    raw = tool(env, "ffmpeg", *seek, "-i", path, "-frames:v", 1, "-vf", f"crop=2:2:{where},format=rgb24", "-f", "rawvideo", "-")
    return min(RGB, key=lambda name: sum(abs(a - b) for a, b in zip(RGB[name], raw[:3], strict=True)))


def loudness(env, path, start, seconds):
    raw = tool(env, "ffmpeg", "-ss", start, "-t", seconds, "-i", path, "-vn", "-ac", 1, "-ar", 8000, "-f", "s16le", "-")
    return max(abs(v) for (v,) in struct.iter_unpack("<h", raw))


def png(width, height, rgba):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    rows = b"".join(b"\0" + bytes(rgba) * width for _ in range(height))
    raw = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0))
    return base64.b64encode(raw + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")).decode()


def test_cut_middle_and_reorder(client, env, add):
    add("a.mp4")
    before = (env.media_dir / "a.mp4").read_bytes()
    result = run(client, env, [clip(4.5, 5.5), clip(0.5, 2), clip(3, 3.5)])
    assert result.name == "Vídeo «prueba» (editado).mp4"
    assert probe(result)["duration"] == pytest.approx(3, abs=0.06)
    seen = [color(env, result, t) for t in (0.2, 0.8, 1.2, 1.8, 2.3, 2.7)]
    assert seen == ["magenta", "cyan", "red", "lime", "lime", "yellow"]
    # El sonido va con su imagen: calla en rojo y suena en verde.
    assert loudness(env, result, 1.1, 0.3) < 200 and loudness(env, result, 1.7, 0.5) > 5000
    assert (env.media_dir / "a.mp4").read_bytes() == before


def test_many_cuts_keep_sync(client, env, add):
    add("a.mp4")
    result = run(client, env, [clip(1.01 + i * 0.017, 1.348 + i * 0.017) for i in range(12)])
    streams = json.loads(tool(env, "ffprobe", "-show_streams", "-of", "json", result))["streams"]
    assert abs(float(streams[0]["duration"]) - float(streams[1]["duration"])) < 0.03
    stamps = [float(x.strip(b",")) for x in tool(env, "ffprobe", "-select_streams", "v", "-show_entries", "frame=pts_time", "-of", "csv=p=0", result).split()]
    assert stamps[0] == 0 and all(b - a == pytest.approx(1 / 30, abs=0.002) for a, b in zip(stamps, stamps[1:], strict=False))


def test_speed_volume_mute_and_fades(client, env, add):
    add("a.mp4")
    result = run(client, env, [clip(0, 2, speed=2), clip(1, 2, speed=0.25, volume=0.1), clip(3, 4, muted=True, fade_in=0.5, fade_out=0.5)])
    assert probe(result)["duration"] == pytest.approx(6, abs=0.1)
    assert [color(env, result, t) for t in (0.2, 0.8, 3, 5.5)] == ["red", "lime", "lime", "yellow"]
    assert color(env, result, 5.0) == color(env, result, 5.96) == "black"
    loud, quiet = loudness(env, result, 0.6, 0.3), loudness(env, result, 2, 1)
    assert loud > 5000 and quiet < loud / 5 and loudness(env, result, 5.1, 0.8) < 50


def test_join_different_videos(client, env, add):
    add("a.mp4"), add("b.webm")
    result = run(client, env, [clip(0, 1), clip(0, 1, "b"), clip(1, 2)])
    info = probe(result)
    assert (info["width"], info["height"]) == (320, 180) and info["duration"] == pytest.approx(3, abs=0.06)
    assert color(env, result, 1.5) == "white" and color(env, result, 1.5, "10:90") == "black"
    assert loudness(env, result, 1.2, 0.6) < 50 and loudness(env, result, 2.3, 0.5) > 5000


def test_crop_rotate_and_flip(client, env, add):
    """Izquierda blanca y derecha roja: tras girar a la derecha, el blanco queda arriba; al voltear, abajo."""
    add("a.mp4")
    path = env.media_dir / "a.mp4"
    tool(env, "ffmpeg", "-y", "-f", "lavfi", "-i", "color=red:size=320x180:rate=30:duration=1,drawbox=w=160:h=180:color=white:t=fill", path)
    ffmpeg.details.cache_clear()
    result = run(client, env, [clip(0, 1)], rotate=90)
    info = probe(result)
    assert (info["width"], info["height"]) == (180, 320)
    assert color(env, result, 0, "90:20") == "white" and color(env, result, 0, "90:300") == "red"
    result = run(client, env, [clip(0, 1)], rotate=90, flip_v=True)
    assert color(env, result, 0, "90:20") == "red"
    result = run(client, env, [clip(0, 1)], rotate=90, flip_v=True, crop={"x": 0, "y": 0, "w": 1, "h": 0.4})
    info = probe(result)
    assert (info["width"], info["height"]) == (180, 128) and color(env, result, 0, "90:120") == "red"


def test_text_is_shown_on_time_across_clips(client, env, add):
    add("a.mp4")
    text = {"start": 0.5, "end": 1.5, "png": png(320, 180, (255, 255, 255, 255))}
    result = run(client, env, [clip(0, 1), clip(2, 3)], texts=[text])
    assert [color(env, result, t) for t in (0.3, 0.6, 1.2, 1.7)] == ["red", "white", "white", "blue"]
    bad = {"project": {"clips": [clip(0, 1)]}, "options": {}, "texts": [{"start": 0, "end": 1, "png": "aG9sYQ=="}]}
    assert client.post("/api/exports", json=bad).status_code == 400


def test_fast_cut_starts_at_keyframe(client, env, add):
    add("a.mp4")
    # Un apóstrofo en el nombre no debe confundir a la lista de ffmpeg.
    (env.media_dir / "a.mp4").rename(env.media_dir / "it's a 'test'.mp4")
    with db.connect() as conn:
        conn.execute("UPDATE media SET path = ?", ("it's a 'test'.mp4",))
    clips = [clip(1.5, 2.9), clip(4.4, 5.5)]
    assert client.post("/api/exports/starts", json={"clips": clips}).json() == pytest.approx([1, 4], abs=0.01)
    result = run(client, env, clips, {"mode": "fast"})
    assert probe(result)["duration"] == pytest.approx(1.9 + 1.5, abs=0.15)
    assert [color(env, result, t) for t in (0.1, 1.5, 2.2, 3.1)] == ["lime", "blue", "magenta", "cyan"]
    assert loudness(env, result, 0.2, 0.6) > 5000 and loudness(env, result, 1.2, 0.6) < 200
    single = run(client, env, clips[:1], {"mode": "fast"})
    assert color(env, single, 0) == "lime" and probe(single)["duration"] == pytest.approx(1.9, abs=0.1)
    body = {"project": {"clips": clips, "rotate": 90}, "options": {"mode": "fast"}}
    assert "corte preciso" in client.post("/api/exports", json=body).json()["detail"]


@pytest.mark.parametrize("extension", ["mp3", "m4a", "opus", "flac", "wav"])
def test_extract_audio(client, env, add, extension):
    add("a.mp4")
    result = run(client, env, [clip(0.5, 2), clip(2, 2.5)], {"kind": "audio", "audio_format": extension})
    assert result.suffix == f".{extension}" and probe(result)["vcodec"] is None
    assert probe(result)["duration"] == pytest.approx(2, abs=0.1)
    assert loudness(env, result, 0.1, 0.3) < 200 < loudness(env, result, 0.7, 0.5)


def test_audio_files_can_be_edited(client, env, add):
    add("c.mp3"), add("a.mp4")
    result = run(client, env, [clip(1, 2, "c", fade_in=0.5)], {"kind": "audio"})
    assert probe(result)["duration"] == pytest.approx(1, abs=0.1)
    for clips, options in (([clip(0, 1, "c")], {}), ([clip(0, 1, "c"), clip(0, 1)], {"kind": "audio"})):
        assert client.post("/api/exports", json={"project": {"clips": clips}, "options": options}).status_code == 400


def test_gif_and_frame(client, env, add):
    add("a.mp4")
    gif = run(client, env, [clip(0.5, 1.5)], {"kind": "gif", "gif_width": 320, "gif_fps": 10})
    assert gif.name == "Vídeo «prueba» (GIF).gif" and color(env, gif, 0.8) == "lime"
    frame = run(client, env, [clip(0, 1), clip(2, 3, speed=2)], {"kind": "frame", "at": 1.2})
    assert frame.suffix == ".png" and color(env, frame) == "blue"
    last = run(client, env, [clip(5, 6)], {"kind": "frame", "at": 99})
    assert color(env, last) == "cyan"


def test_project_is_saved_and_dies_with_its_file(client, env, add):
    add("a.mp4", 3600), add("b.webm", 3600)
    assert client.get("/api/edit/a").json()["project"] is None
    project = {"clips": [clip(0, 1), clip(0, 1, "b")], "rotate": 180}
    assert client.put("/api/edit/a", json=project).status_code == 204
    cleanup.run()  # Los dos ya habrían caducado, pero se están editando.
    opened = client.get("/api/edit/a").json()
    assert opened["project"]["rotate"] == 180 and {m["id"] for m in opened["media"]} == {"a", "b"} and not opened["lost"]
    with db.transaction() as conn:
        cleanup.delete_media(conn, "b")
    opened = client.get("/api/edit/a").json()
    assert opened["lost"] and len(opened["project"]["clips"]) == 1
    assert client.put("/api/edit/a", json=project).status_code == 409
    client.get("/api/media/a/frame?t=1")
    assert cleanup.cache_dir("a").exists()
    with db.transaction() as conn:
        cleanup.delete_media(conn, "a")
        assert conn.execute("SELECT COUNT(*) FROM projects").fetchone()[0] == 0
    assert not cleanup.cache_dir("a").exists() and client.get("/api/edit/a").status_code == 404


def test_bad_projects_are_rejected(client, add):
    add("a.mp4")
    for clips in ([], [clip(2, 1)], [clip(0, 1, speed=9)], [clip(-1, 1)]):
        assert client.put("/api/edit/a", json={"clips": clips}).status_code == 422
    assert client.put("/api/edit/a", json={"clips": [clip(0, 60)]}).status_code == 400


def test_originals_wait_for_the_export(client, env, add):
    add("a.mp4", 3600)
    job = client.post("/api/exports", json={"project": {"clips": [clip(0, 1)]}, "options": {}}).json()["id"]
    cleanup.run()
    assert (env.media_dir / "a.mp4").exists()
    with db.transaction() as conn:
        done = jobs.insert(conn, "download", "u", {}, {"title": "T"}, 1)
        conn.execute("UPDATE jobs SET status = 'done', finished_at = 1, media_id = 'a' WHERE id = ?", (done,))
    assert "exportación" in client.delete(f"/api/jobs/{done}").json()["detail"]
    client.post(f"/api/jobs/{job}/cancel")
    assert client.delete(f"/api/jobs/{done}").status_code == 204
    # Sin su original, reintentar explica qué pasa.
    client.post(f"/api/jobs/{job}/retry")
    jobs.claim()
    run_job.main(job)
    assert "ya se ha borrado" in jobs.get(job)["error"]


def test_frames_and_waveform(client, env, add):
    add("a.mp4"), add("b.webm"), add("c.mp3")
    for query, expected in (("t=1.5&exact=1", "lime"), ("t=3.9", "yellow")):
        response = client.get(f"/api/media/a/frame?{query}")
        assert response.headers["content-type"] == "image/jpeg"
        (env.tmp_dir / "f.jpg").write_bytes(response.content)
        assert color(env, env.tmp_dir / "f.jpg") == expected
    assert client.get("/api/media/c/frame?t=0").status_code == 404
    wave = client.get("/api/media/a/waveform").content
    assert len(wave) == pytest.approx(6 * assets.PEAKS_PER_SECOND, abs=3)
    assert max(wave[5:45]) < 5 and min(wave[60:90]) > 40
    assert client.get("/api/media/b/waveform").content == b""


def test_light_version(client, env, add):
    add("b.webm")
    for _ in range(2):
        assert client.post("/api/media/b/proxy").status_code == 202
    waiting = jobs.list_all()
    assert len(waiting) == 1 and client.get("/api/media/b/proxy").status_code == 404
    run_job.main(jobs.claim()["id"])
    assert jobs.list_all() == [] and client.get("/api/media/b/proxy", headers={"Range": "bytes=0-9"}).status_code == 206
    assert probe(cleanup.cache_dir("b") / "proxy.mp4")["vcodec"] == "h264"
    assert client.get("/api/edit/b").json()["media"][0]["proxy"] is True


def test_gpu_failure_falls_back(client, env, add, monkeypatch):
    add("a.mp4")
    monkeypatch.setattr(ffmpeg, "gpu_works", lambda: True)
    run(client, env, [clip(0, 1)])
    assert "procesador" in jobs.list_all()[0]["warning"]


def test_sizes():
    project = Project(clips=[clip(0, 1)], rotate=90, crop={"x": 0.1, "y": 0.1, "w": 0.9, "h": 0.9})
    frame = export.frame_for(project, 1920, 1080, short=720)
    assert frame.crop == (972, 1728, 108, 192) and frame.out == (720, 1280)
    assert export.frame_for(Project(clips=[clip(0, 1)]), 853, 480, short=1080).out == (852, 480)
