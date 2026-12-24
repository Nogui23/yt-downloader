import json
import os
import stat

import pytest

from app.core import auth, db
from app.core.files import place_file
from app.downloads import cookies, inspect
from app.worker import jobs

ID = "jNQXAC9IVRw"
URL = f"https://youtu.be/{ID}"
NETSCAPE = "# Netscape HTTP Cookie File\n#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t1\tSID\tsecreto-1\n.banco.es\tTRUE\t/\tTRUE\t1\tx\tsecreto-2\n"


def test_setup_login_logout(client, env):
    assert client.get("/api/session").json() == {"configured": False, "authenticated": False}
    code = env.setup_code_path.read_text()
    assert client.post("/api/setup", json={"code": "MALO", "password": "larguisima"}).status_code == 403
    assert client.post("/api/setup", json={"code": code, "password": "corta"}).status_code == 400
    done = client.post("/api/setup", json={"code": code.lower(), "password": "larguisima"})
    assert done.status_code == 204
    cookie = done.headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=strict" in cookie and "secure" not in cookie
    assert not env.setup_code_path.exists()
    assert client.post("/api/setup", json={"code": code, "password": "otra-larga"}).status_code == 409
    client.post("/api/logout")
    assert client.get("/api/jobs").status_code == 401
    assert client.post("/api/login", json={"password": "mala"}).status_code == 403
    assert client.post("/api/login", json={"password": "larguisima"}).status_code == 204
    assert client.get("/api/jobs").status_code == 200
    with db.connect() as conn:
        assert conn.execute("SELECT password_hash FROM auth").fetchone()[0].startswith("$argon2id$")


def test_https_cookie_is_secure(client):
    code = auth.ensure_setup_code()
    done = client.post("https://testserver/api/setup", json={"code": code, "password": "larguisima"})
    assert "secure" in done.headers["set-cookie"].lower()


def test_throttle(logged):
    for _ in range(5):
        assert logged.post("/api/login", json={"password": "mala"}).status_code == 403
    assert logged.post("/api/login", json={"password": "clave-de-prueba"}).status_code == 429


def test_change_password_closes_other_sessions(logged):
    old = logged.cookies[auth.COOKIE]
    assert logged.post("/api/password", json={"current": "x", "new": "nueva-clave"}).status_code == 403
    assert logged.post("/api/password", json={"current": "clave-de-prueba", "new": "nueva-clave"}).status_code == 204
    assert logged.get("/api/jobs").status_code == 200
    logged.cookies.clear()
    assert logged.get("/api/jobs", headers={"Cookie": f"{auth.COOKIE}={old}"}).status_code == 401


def test_every_private_route_needs_session(client):
    from app.api.routes import private

    for route in private.routes:
        for method in route.methods:
            path = route.path.replace("{index}", "0").replace("{job_id}", "x").replace("{media_id}", "x").replace("{group_id}", "x")
            assert client.request(method, path).status_code == 401, path


def test_foreign_requests_blocked(client):
    assert client.post("/api/login", json={"password": "x"}, headers={"X-Requested-With": "otra"}).status_code == 403


def test_download_queue(logged):
    bad = {"urls": ["https://vimeo.com/1"], "options": {}}
    assert logged.post("/api/downloads", json=bad).status_code == 400
    body = {"urls": [URL, f"https://www.youtube.com/shorts/{ID}"], "options": {"kind": "audio", "audio_format": "opus"}}
    ids = logged.post("/api/downloads", json=body).json()["ids"]
    assert len(ids) == 1
    job = logged.get("/api/jobs").json()[0]
    assert job["status"] == "queued" and job["url"].endswith(ID) and job["options"]["audio_format"] == "opus"
    assert logged.delete(f"/api/jobs/{ids[0]}").status_code == 409
    assert logged.post(f"/api/jobs/{ids[0]}/cancel").status_code == 204
    assert logged.post(f"/api/jobs/{ids[0]}/retry").status_code == 204
    assert jobs.get(ids[0])["status"] == "queued"
    logged.post(f"/api/jobs/{ids[0]}/cancel")
    assert logged.delete("/api/jobs/finished").status_code == 204
    assert logged.get("/api/jobs").json() == []


def test_inspect_uses_cache_and_reports_errors(logged, monkeypatch):
    outputs = [json.dumps({"error": "El vídeo es privado."}), json.dumps({"result": {"id": ID, "title": "Zoo"}}), "roto"]
    calls = []

    class Done:
        stderr = ""

        def __init__(self, stdout):
            self.stdout = stdout

    def fake(command, **kwargs):
        calls.append(kwargs["input"])
        return Done(outputs[len(calls) - 1])

    monkeypatch.setattr(inspect.subprocess, "run", fake)
    assert logged.post("/api/inspect", json={"url": URL}).json() == {"detail": "El vídeo es privado."}
    assert logged.post("/api/inspect", json={"url": URL}).json()["title"] == "Zoo"
    again = logged.post("/api/inspect", json={"url": f"{URL}?list=PL1234567890"}).json()
    assert again["type"] == "video" and again["playlist_url"].endswith("list=PL1234567890")
    assert logged.post("/api/inspect", json={"url": f"{URL}?list=RD{ID}"}).json()["playlist_url"] is None
    assert len(calls) == 2 and json.loads(calls[0])["url"] == f"https://www.youtube.com/watch?v={ID}"
    assert logged.post("/api/inspect", json={"url": "https://youtu.be/aaaaaaaaaaa"}).status_code == 500


def test_file_with_range(logged, env, tmp_path):
    source = tmp_path / "x"
    source.write_bytes(b"0123456789")
    path = place_file(source, "Canción «ñ»", ".mp3")
    with db.connect() as conn:
        conn.execute("INSERT INTO media(id, kind, title, path, size, created_at) VALUES ('m', 'audio', 't', ?, 10, 0)", (path,))
        conn.execute("INSERT INTO media(id, kind, title, path, size, created_at) VALUES ('n', 'audio', 't', '../data/app.db', 1, 0)")
    whole = logged.get("/api/media/m/file")
    assert whole.content == b"0123456789" and "filename*=utf-8''Canci%C3%B3n" in whole.headers["content-disposition"]
    part = logged.get("/api/media/m/file", headers={"Range": "bytes=2-5"})
    assert part.status_code == 206 and part.content == b"2345" and part.headers["content-range"] == "bytes 2-5/10"
    assert logged.get("/api/media/n/file").status_code == 403
    assert logged.get("/api/media/m/sidecars/0").status_code == 404


def test_cookies_are_private(logged, env, caplog):
    def send(content):
        return logged.put("/api/settings/cookies", files={"file": ("cookies.txt", content)})

    assert send("esto no es").status_code == 400
    assert send(".banco.es\tTRUE\t/\tTRUE\t1\tx\ty").status_code == 400
    assert send("x" * (cookies.MAX_BYTES + 5)).status_code == 413
    assert send(NETSCAPE).status_code == 204
    saved = env.cookies_path.read_text()
    assert "secreto-1" in saved and "secreto-2" not in saved
    if os.name != "nt":
        assert stat.S_IMODE(env.cookies_path.stat().st_mode) == 0o600
    answer = logged.get("/api/settings/cookies")
    assert answer.json() == {"present": True} and "secreto" not in caplog.text
    assert logged.delete("/api/settings/cookies").status_code == 204
    assert not env.cookies_path.exists()


def test_settings(logged):
    assert logged.get("/api/settings").json()["max_concurrent"] == 2
    assert logged.put("/api/settings", json={"max_concurrent": 99}).status_code == 422
    logged.put("/api/settings", json={"max_concurrent": 4, "min_free_gb": 5})
    assert logged.get("/api/settings").json() == {"max_concurrent": 4, "min_free_gb": 5}
    assert logged.get("/api/system").json()["ytdlp_version"]


def test_frontend_cannot_leak_files(client, env):
    env.static_dir.mkdir()
    (env.static_dir / "index.html").write_text("app")
    assert client.get("/cola").text == "app"
    assert client.get("/..%2fdata%2fapp.db").text == "app"
    assert client.get("/api/nada").status_code == 404


@pytest.mark.anyio
async def test_events(env, monkeypatch):
    from app.api import routes

    async def no_wait(_):
        pass

    monkeypatch.setattr(routes.asyncio, "sleep", no_wait)
    job_id = jobs.create("download", URL, {}, {"title": "T"})
    stream = routes.job_events(None)
    first = await anext(stream)
    assert first.startswith("event: snapshot") and job_id in first
    jobs.request_cancel(job_id)
    assert '"canceled"' in await anext(stream)
    jobs.remove(job_id)
    assert json.loads((await anext(stream)).split("data: ")[1]) == {"changed": [], "removed": [job_id]}


@pytest.fixture
def anyio_backend():
    return "asyncio"
