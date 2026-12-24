import pytest

from app.core import auth, config, db
from app.downloads import inspect


@pytest.fixture(autouse=True)
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("DYT_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("DYT_MEDIA_DIR", str(tmp_path / "media"))
    monkeypatch.setenv("DYT_STATIC_DIR", str(tmp_path / "static"))
    config.get_config.cache_clear()
    auth.throttle._failures.clear()
    inspect._cache.clear()
    db.migrate()
    yield config.get_config()
    config.get_config.cache_clear()


@pytest.fixture
def client(env):
    from fastapi.testclient import TestClient

    from app.main import app

    with TestClient(app, headers={"X-Requested-With": "dyt"}) as test_client:
        yield test_client


@pytest.fixture
def logged(client):
    code = auth.ensure_setup_code()
    assert client.post("/api/setup", json={"code": code, "password": "clave-de-prueba"}).status_code == 204
    return client
