"""Actualización de yt-dlp, con un pip de mentira: no descarga nada."""

import time

import pytest

from app.core.files import lock_file
from app.downloads import release

NEW = "2999.01.02"


@pytest.fixture
def pip(monkeypatch, env):
    """Crea la carpeta que crearía pip. `broken` simula una versión que no arranca."""
    state = {"broken": False, "installs": 0, "wanted": NEW}

    def run(command, env, timeout):
        if "pip" in command:
            state["installs"] += 1
            assert "--only-binary" in command
            folder = release.Path(command[command.index("--target") + 1])
            info = folder / f"yt_dlp-{state['wanted']}.dist-info"
            info.mkdir(parents=True)
            (info / "METADATA").write_text(f"Metadata-Version: 2.1\nName: yt-dlp\nVersion: {state['wanted']}\n")
            (folder / "bin").mkdir()
            release._deno_in(folder).write_text("")
        elif state["broken"]:
            raise RuntimeError("ImportError")
        return state["wanted"]

    monkeypatch.setattr(release, "_run", run)
    monkeypatch.setattr(release, "latest", lambda: state["wanted"])
    return state


def folders(env):
    return sorted(p.name.split("-")[0] for p in (env.data_dir / "ytdlp").iterdir() if p.is_dir())


def test_update_activates_the_new_version(client, env, pip):
    bundled = client.get("/api/system/ytdlp").json()
    assert bundled["state"] == "idle" and "PYTHONPATH" not in release.child_env()
    assert client.post("/api/system/ytdlp/update").status_code == 202
    deadline = time.monotonic() + 5
    while (now := client.get("/api/system/ytdlp").json())["state"] == "running" and time.monotonic() < deadline:
        time.sleep(0.02)
    assert (now["state"], now["version"]) == ("done", NEW) and bundled["version"] in now["message"]
    assert NEW in release.child_env()["PYTHONPATH"] and NEW in release.deno_path()
    assert release.update() and pip["installs"] == 1 and "última" in release.status()["message"]


def test_broken_version_is_not_activated(env, pip):
    before = release.version()
    pip["broken"] = True
    assert not release.update()
    assert release.version() == before and folders(env) == []
    assert release.status()["state"] == "failed" and before in release.status()["message"]


def test_keeps_only_the_previous_version(env, pip):
    for wanted in ("2999.01.02", "2999.01.03", "2999.02.01"):
        pip["wanted"] = wanted
        assert release.update()
    assert folders(env) == ["2999.01.03", "2999.02.01"] and release.version() == "2999.02.01"


def test_bundled_version_wins_when_newer(env, pip, monkeypatch):
    release.update()
    monkeypatch.setattr(release.metadata, "version", lambda _: "3000.1.1")
    assert release.active() is None and release.version() == "3000.1.1"


def test_offline(env, pip, monkeypatch):
    def fail():
        raise OSError("sin red")

    monkeypatch.setattr(release, "latest", fail)
    assert not release.update() and "consultar" in release.status()["message"]


def test_one_update_at_a_time(client, env, pip):
    (env.data_dir / "ytdlp").mkdir()
    with lock_file(env.data_dir / "ytdlp" / "lock"):
        assert release.update() and pip["installs"] == 0
    release._save("running")
    assert client.post("/api/system/ytdlp/update").status_code == 409
