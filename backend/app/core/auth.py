from __future__ import annotations

import hashlib
import secrets
import threading
import time

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from fastapi import Request, Response

from . import db
from .config import get_config
from .errors import AppError
from .files import write_private

COOKIE = "dyt_session"
SESSION_SECONDS = 30 * 24 * 3600
MIN_PASSWORD = 8
_hasher = PasswordHasher()


class Throttle:
    """Frena los intentos fallidos: tras 5, espera creciente hasta 5 minutos."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._failures: dict[str, tuple[int, float]] = {}

    def check(self, key: str) -> None:
        with self._lock:
            count, until = self._failures.get(key, (0, 0.0))
        wait = until - time.monotonic()
        if wait > 0:
            raise AppError(f"Demasiados intentos. Vuelve a probar en {int(wait) + 1} segundos.", 429)

    def fail(self, key: str) -> None:
        with self._lock:
            if len(self._failures) > 1000:
                self._failures.clear()
            count = self._failures.get(key, (0, 0.0))[0] + 1
            delay = min(300, 5 * 2 ** (count - 5)) if count >= 5 else 0
            self._failures[key] = (count, time.monotonic() + delay)

    def clear(self, key: str) -> None:
        with self._lock:
            self._failures.pop(key, None)


throttle = Throttle()


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def is_configured() -> bool:
    with db.connect() as conn:
        return conn.execute("SELECT 1 FROM auth").fetchone() is not None


def ensure_setup_code() -> str | None:
    """Código de un solo uso para que solo quien administra el servidor cree la contraseña."""
    path = get_config().setup_code_path
    if is_configured():
        path.unlink(missing_ok=True)
        return None
    if path.exists():
        return path.read_text("utf-8").strip()
    code = "-".join("".join(secrets.choice("ABCDEFGHJKMNPQRSTUVWXYZ23456789") for _ in range(4)) for _ in range(2))
    write_private(path, code)
    return code


def validate_password(password: str) -> None:
    if len(password) < MIN_PASSWORD:
        raise AppError(f"La contraseña debe tener al menos {MIN_PASSWORD} caracteres.")
    if len(password) > 256:
        raise AppError("La contraseña es demasiado larga.")


def setup(code: str, password: str) -> None:
    expected = ensure_setup_code()
    if expected is None:
        raise AppError("La contraseña ya está creada.", 409)
    if not secrets.compare_digest(code.strip().upper().encode(), expected.encode()):
        raise AppError("El código de instalación no es correcto.", 403)
    validate_password(password)
    with db.transaction() as conn:
        done = conn.execute(
            "INSERT OR IGNORE INTO auth(id, password_hash, updated_at) VALUES (1, ?, ?)",
            (_hasher.hash(password), time.time()),
        )
        if not done.rowcount:
            raise AppError("La contraseña ya está creada.", 409)
    get_config().setup_code_path.unlink(missing_ok=True)


def verify_password(password: str) -> bool:
    with db.connect() as conn:
        row = conn.execute("SELECT password_hash FROM auth").fetchone()
    if row is None:
        return False
    try:
        return _hasher.verify(row["password_hash"], password)
    except (VerificationError, InvalidHashError):
        return False


def set_password(password: str) -> None:
    """Cambia la contraseña y cierra todas las sesiones."""
    validate_password(password)
    with db.transaction() as conn:
        conn.execute(
            "INSERT INTO auth(id, password_hash, updated_at) VALUES (1, ?, ?) "
            "ON CONFLICT(id) DO UPDATE SET password_hash = excluded.password_hash, updated_at = excluded.updated_at",
            (_hasher.hash(password), time.time()),
        )
        conn.execute("DELETE FROM sessions")


def open_session(request: Request, response: Response) -> None:
    token = secrets.token_urlsafe(32)
    now = time.time()
    with db.transaction() as conn:
        conn.execute("DELETE FROM sessions WHERE expires_at < ?", (now,))
        conn.execute("INSERT INTO sessions VALUES (?, ?, ?)", (_token_hash(token), now, now + SESSION_SECONDS))
    response.set_cookie(
        COOKIE,
        token,
        max_age=SESSION_SECONDS,
        httponly=True,
        samesite="strict",
        secure=request.url.scheme == "https",
        path="/",
    )


def close_session(request: Request, response: Response) -> None:
    if token := request.cookies.get(COOKIE):
        with db.connect() as conn:
            conn.execute("DELETE FROM sessions WHERE token_hash = ?", (_token_hash(token),))
    response.delete_cookie(COOKIE, path="/")


def has_session(request: Request) -> bool:
    token = request.cookies.get(COOKIE)
    if not token:
        return False
    with db.connect() as conn:
        row = conn.execute(
            "SELECT 1 FROM sessions WHERE token_hash = ? AND expires_at > ?", (_token_hash(token), time.time())
        ).fetchone()
    return row is not None


def require_session(request: Request) -> None:
    if not has_session(request):
        raise AppError("Inicia sesión para continuar.", 401)
