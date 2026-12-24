import asyncio
import json
import time

import pytest

from app.api import routes
from app.core import db
from app.worker import cleanup, groups, jobs

KEEP = 15 * 60


def media(env, name, age, *, temporary=1, group=None, sidecars=()):
    for path in (name, *sidecars):
        (env.media_dir / path).parent.mkdir(exist_ok=True)
        (env.media_dir / path).write_bytes(b"x")
    (env.thumbs_dir / f"{name.replace('/', '_')}.jpg").write_bytes(b"x")
    with db.connect() as conn:
        conn.execute(
            "INSERT INTO media(id, kind, title, path, sidecars, size, created_at, temporary, group_id)"
            " VALUES (?, 'video', 'T', ?, ?, 1, ?, ?, ?)",
            (name.replace("/", "_"), name, json.dumps(list(sidecars)), time.time() - age, temporary, group),
        )


def left(env):
    return sorted(p.relative_to(env.media_dir).as_posix() for p in env.media_dir.rglob("*"))


def job(status, age=0, media_id=None, group=None):
    with db.transaction() as conn:
        job_id = jobs.insert(conn, "download", "https://www.youtube.com/watch?v=x", {}, {"title": "T"}, 1, group, 1 if group else None)
        conn.execute("UPDATE jobs SET status = ?, finished_at = ?, media_id = ? WHERE id = ?", (status, time.time() - age, media_id, job_id))
    return job_id


def new_group():
    with db.transaction() as conn:
        return groups.create(conn, {"id": "PL", "url": "u", "title": "Lista", "count": 2}, [], {})


def test_expires_after_15_minutes(env):
    media(env, "viejo.mp4", KEEP + 1, sidecars=["viejo.es.srt"])
    media(env, "reciente.mp4", KEEP - 30)
    media(env, "de antes.mp4", 10 * KEEP, temporary=0)
    done = job("done", KEEP + 1, "viejo.mp4")
    seen = jobs.changed_since({})[1]
    cleanup.run()
    assert left(env) == ["de antes.mp4", "reciente.mp4"]
    assert not (env.thumbs_dir / "viejo.mp4.jpg").exists()
    # La cola se entera, y desde ahí se puede volver a descargar.
    changed, _ = jobs.changed_since(seen)
    assert [(j["id"], j["file"]) for j in changed] == [(done, None)]
    jobs.retry(done)
    assert jobs.get(done)["status"] == "queued"


def test_files_with_a_live_copy_cannot_be_repeated(env):
    media(env, "a.mp4", 0)
    with pytest.raises(jobs.AppError):
        jobs.retry(job("done", 0, "a.mp4"))


def test_playlist_waits_for_its_last_video(env):
    group = new_group()
    media(env, "Lista/01.mp4", 5 * KEEP, group=group)
    job("done", 5 * KEEP, "Lista_01.mp4", group)
    pending = job("queued", group=group)
    cleanup.run()
    assert "Lista/01.mp4" in left(env)
    with db.connect() as conn:
        conn.execute("UPDATE jobs SET status = 'failed', finished_at = ? WHERE id = ?", (time.time() - KEEP + 60, pending))
    cleanup.run()
    assert "Lista/01.mp4" in left(env)
    with db.connect() as conn:
        conn.execute("UPDATE jobs SET finished_at = ? WHERE id = ?", (time.time() - KEEP - 1, pending))
    cleanup.run()
    assert left(env) == []  # También desaparece la carpeta vacía.


def test_files_being_saved_are_kept(env, monkeypatch):
    media(env, "a.mp4", 10 * KEEP)
    cleanup.hold(["a.mp4"])
    cleanup.run()
    assert left(env) == ["a.mp4"]
    monkeypatch.setattr(cleanup, "HOLD_SECONDS", -1)
    cleanup.hold(["a.mp4"])
    cleanup.run()
    assert left(env) == []


def test_saving_holds_the_file(client, env):
    group = new_group()
    media(env, "Lista/01.mp4", 10 * KEEP, group=group)
    for url in ("/api/media/Lista_01.mp4/file", f"/api/groups/{group}/zip"):
        with db.connect() as conn:
            conn.execute("UPDATE media SET in_use_until = 0")
        assert client.get(url).status_code == 200
        cleanup.run()
        assert "Lista/01.mp4" in left(env)


@pytest.mark.anyio
async def test_long_transfers_keep_renewing(env, monkeypatch):
    """Una descarga lenta puede durar más que la reserva inicial."""
    calls = []
    monkeypatch.setattr(cleanup, "HOLD_SECONDS", 0.04)
    monkeypatch.setattr(cleanup, "hold", calls.append)

    async def slow():
        for _ in range(6):
            await asyncio.sleep(0.05)
            yield b"x"

    async def receive():
        await asyncio.sleep(60)

    async def send(_):
        pass

    response = routes.HeldStream(slow())
    response.media_ids = ["a"]
    await response({"type": "http", "asgi": {"spec_version": "2.4"}}, receive, send)
    assert len(calls) >= 3 and calls[0] == ["a"]
    count = len(calls)
    await asyncio.sleep(0.1)
    assert len(calls) == count


def test_locked_file_is_retried(env, monkeypatch):
    media(env, "a.mp4", 2 * KEEP)
    media(env, "b.mp4", 2 * KEEP)
    real = type(env.media_dir).unlink

    def unlink(self, *args, **kwargs):
        if self.name == "a.mp4":
            raise PermissionError(13, "en uso")
        real(self, *args, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(type(env.media_dir), "unlink", unlink)
        cleanup.run()
    assert left(env) == ["a.mp4"]
    cleanup.run()
    assert left(env) == []


def test_finished_jobs_are_forgotten_next_day(env):
    media(env, "antiguo.mp4", 0, temporary=0)
    job("done", 25 * 3600)
    job("failed", 25 * 3600)
    keep = {job("failed", 23 * 3600), job("done", 25 * 3600, "antiguo.mp4"), job("queued")}
    cleanup.run()
    assert {j["id"] for j in jobs.list_all()} == keep


@pytest.fixture
def anyio_backend():
    return "asyncio"
