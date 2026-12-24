import io
import json
import zipfile

import pytest

from app.core import db, zipstream
from app.core.errors import AppError
from app.downloads import inspect
from app.downloads.inspect_cli import MAX_VIDEOS, summarize_playlist
from app.worker import groups, jobs

LIST = "PL1234567890"
URL = f"https://www.youtube.com/playlist?list={LIST}"


def entry(number, **extra):
    return {"id": f"video{number:06d}", "title": f"Vídeo {number}", "duration": 60, "channel": "C", **extra}


def listing(entries, **extra):
    return summarize_playlist({"_type": "playlist", "id": LIST, "title": "Mi lista", "entries": entries, **extra})


@pytest.fixture
def playlist():
    data = listing([entry(1), entry(2, title="[Private video]"), entry(3), entry(4)])
    inspect._cache[("playlist", LIST)] = (inspect.time.monotonic(), data)
    return data


def order(client, positions, url=URL, **extra):
    videos = [{"position": p, "id": f"video{p:06d}"} for p in positions]
    return client.post("/api/downloads", json={"playlists": [{"url": url, "videos": videos}], "options": {}, **extra})


def set_status(position, status):
    with db.connect() as conn:
        conn.execute("UPDATE jobs SET status = ? WHERE position = ?", (status, position))


def states():
    return {job["position"]: job["status"] for job in jobs.list_all()}


def test_summary_marks_what_cannot_be_downloaded():
    data = listing([
        entry(1), None, entry(3, title="[Deleted video]"), entry(4, live_status="is_live"), entry(5, live_status="was_live"),
    ], playlist_count=9)  # fmt: skip
    assert [(v["position"], v["unavailable"]) for v in data["videos"]] == [
        (1, None), (3, "Eliminado"), (4, "En directo"), (5, None),
    ]  # fmt: skip
    assert data["count"] == 9 and not data["truncated"]
    assert "[" not in data["videos"][1]["title"]


def test_summary_limits():
    data = listing([entry(n) for n in range(1, MAX_VIDEOS + 2)])
    assert len(data["videos"]) == MAX_VIDEOS and data["truncated"]
    with pytest.raises(AppError, match="vacía"):
        listing([])
    with pytest.raises(AppError, match="no lleva"):
        summarize_playlist({"_type": "video", "id": "x"})


def test_order_creates_group_in_playlist_order(client, playlist):
    assert client.post("/api/inspect", json={"url": URL}).json()["type"] == "playlist"
    done = order(client, [4, 1])
    assert done.status_code == 201 and len(done.json()["groups"]) == 1
    found = client.get("/api/jobs").json()
    assert {j["group"]["title"] for j in found} == {"Mi lista"}
    assert [jobs.claim()["position"], jobs.claim()["position"]] == [1, 4]


def test_order_is_all_or_nothing(client, playlist):
    assert order(client, [2]).status_code == 409  # Es privado.
    assert order(client, [1, 9]).status_code == 409
    assert order(client, [1], urls=["https://vimeo.com/1"]).status_code == 400
    assert order(client, [1], urls=[URL]).status_code == 400
    assert order(client, [1], url="https://youtu.be/jNQXAC9IVRw").status_code == 400
    assert client.post("/api/downloads", json={"options": {}}).status_code == 400
    assert client.get("/api/jobs").json() == []


def test_folder_belongs_to_one_playlist(env):
    (env.media_dir / "ocupada").mkdir()

    def folder(source_id, title):
        with db.transaction() as conn:
            group_id = groups.create(conn, {"id": source_id, "url": "u", "title": title, "count": 1}, [], {})
        return groups.get(group_id)["folder"]

    assert folder("A", "Lista") == "Lista"
    assert folder("B", "LISTA") == "LISTA (2)"
    assert folder("A", "Otro nombre") == "Lista"
    assert folder("C", "ocupada") == "ocupada (2)"
    assert "/" not in folder("D", "../../etc")


def test_numbers_have_enough_digits():
    assert groups.numbered({"count": 5}, 3, "T") == "03 - T"
    assert groups.numbered({"count": 1200}, 3, "T") == "0003 - T"


def test_group_actions(client, playlist):
    group = order(client, [1, 3, 4]).json()["groups"][0]
    single = jobs.create("download", "u", {}, {"title": "suelto"})
    set_status(1, "failed")
    assert client.delete(f"/api/groups/{group}").status_code == 409
    assert client.post(f"/api/groups/{group}/cancel").status_code == 204
    assert states() == {1: "failed", 3: "canceled", 4: "canceled", None: "queued"}
    set_status(4, "done")
    with db.connect() as conn:
        conn.execute("INSERT INTO media(id, kind, title, path, size, created_at) VALUES ('m', 'video', 'T', 'a.mp4', 1, 1)")
        conn.execute("UPDATE jobs SET media_id = 'm' WHERE position = 4")
    assert client.post(f"/api/groups/{group}/retry").status_code == 204
    assert states() == {1: "queued", 3: "queued", 4: "done", None: "queued"}
    assert [jobs.claim()["position"] for _ in range(3)] == [None, 1, 3]
    assert client.post(f"/api/groups/{group}/retry").status_code == 409
    client.post(f"/api/groups/{group}/cancel")
    assert set(jobs.cancel_requests()) == {j["id"] for j in jobs.list_all() if j["position"] in (1, 3)}
    for position in (1, 3):
        set_status(position, "canceled")
    assert client.delete(f"/api/groups/{group}").status_code == 204
    assert [j["id"] for j in jobs.list_all()] == [single]
    assert client.post("/api/groups/nada/cancel").status_code == 404


def test_events_only_reread_what_changes(client, playlist):
    order(client, [1, 3, 4])
    rows, seen = jobs.changed_since({})
    assert len(rows) == 3 and jobs.changed_since(seen) == ([], seen)
    jobs.request_cancel(rows[0]["id"])
    changed, _ = jobs.changed_since(seen)
    assert [(r["id"], r["status"]) for r in changed] == [(rows[0]["id"], "canceled")]


def test_zip_of_a_playlist(client, playlist, env):
    group = order(client, [1, 3]).json()["groups"][0]
    assert client.get(f"/api/groups/{group}/zip").status_code == 404
    folder = env.media_dir / "Mi lista"
    folder.mkdir()
    contents = {"Mi lista/01 - Año.mp4": b"x" * 3_000_000, "Mi lista/01 - Año.es.srt": b"hola", "Mi lista/03 - B.mp4": b""}
    for name, data in contents.items():
        (env.media_dir / name).write_bytes(data)
    with db.connect() as conn:
        for key, path, sidecars in (
            ("a", "Mi lista/01 - Año.mp4", ["Mi lista/01 - Año.es.srt"]),
            ("b", "Mi lista/03 - B.mp4", []),
            ("c", "Mi lista/borrado.mp4", []),
        ):
            conn.execute(
                "INSERT INTO media(id, kind, title, path, sidecars, size, created_at, group_id) VALUES (?, 'video', 'T', ?, ?, 1, 1, ?)",
                (key, path, json.dumps(sidecars), group),
            )
    done = client.get(f"/api/groups/{group}/zip")
    assert done.status_code == 200 and "Mi%20lista.zip" in done.headers["content-disposition"]
    assert int(done.headers["content-length"]) == len(done.content)
    with zipfile.ZipFile(io.BytesIO(done.content)) as archive:
        assert archive.testzip() is None
        assert {name: archive.read(name) for name in archive.namelist()} == contents


def test_zip_size_beyond_4_gb(tmp_path, monkeypatch):
    """El tamaño anunciado tiene que coincidir también cuando el formato pasa a ZIP64."""
    # Un límite pequeño fuerza las mismas cabeceras sin escribir gigabytes.
    monkeypatch.setattr(zipfile, "ZIP64_LIMIT", 1000)
    for name in "abc":
        (tmp_path / name).write_bytes(name.encode() * 900)
    (tmp_path / "d").write_bytes(b"d" * 5000)
    items = zipstream.entries([(tmp_path / name, f"carpeta/{name}") for name in "abcd"])
    data = b"".join(zipstream.stream(items))
    assert zipstream.total_size(items) == len(data)
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        assert archive.testzip() is None and archive.read("carpeta/d") == b"d" * 5000


def test_zip_streams_in_small_pieces(tmp_path):
    (tmp_path / "grande").write_bytes(bytes(5 * zipstream.CHUNK))
    items = zipstream.entries([(tmp_path / "grande", "grande"), (tmp_path / "no existe", "x")])
    pieces = [len(piece) for piece in zipstream.stream(items)]
    assert len(items) == 1 and len(pieces) > 5 and max(pieces) < zipstream.CHUNK + 1000
    (tmp_path / "grande").write_bytes(b"corto")
    with pytest.raises(OSError, match="ha cambiado"):
        list(zipstream.stream(items))


def test_existing_database_is_upgraded(tmp_path, monkeypatch):
    """Quien venga de la fase 1 conserva su cola."""
    from app.core import config

    monkeypatch.setenv("DYT_DATA_DIR", str(tmp_path / "vieja"))
    config.get_config.cache_clear()
    everything = db.MIGRATIONS
    monkeypatch.setattr(db, "MIGRATIONS", everything[:1])
    db.migrate()
    with db.connect() as conn:
        conn.execute("INSERT INTO media(id, kind, title, path, size, created_at) VALUES ('m', 'video', 'T', 'a.mp4', 1, 1)")
        conn.execute("INSERT INTO jobs(id, kind, status, options, title, created_at, updated_at) VALUES ('a', 'download', 'done', '{}', 'T', 1, 1)")
    monkeypatch.setattr(db, "MIGRATIONS", everything)
    db.migrate()
    db.migrate()
    with db.connect() as conn:
        assert conn.execute("SELECT temporary FROM media").fetchone()[0] == 0  # Lo anterior no caduca.
    job = jobs.list_all()[0]
    assert (job["id"], job["group"], job["position"]) == ("a", None, None)
