"""cookies.txt opcional. El contenido no se devuelve por la API ni se escribe en los registros."""

from __future__ import annotations

from ..core.config import get_config
from ..core.errors import AppError
from ..core.files import write_private

MAX_BYTES = 1_000_000
_DOMAINS = ("youtube.com", "google.com", "youtube-nocookie.com")


def filter_cookies(text: str) -> str:
    """Valida el formato Netscape y descarta las cookies de otros sitios."""
    kept = []
    for line in text.replace("\r\n", "\n").split("\n"):
        body = line.removeprefix("#HttpOnly_")
        if not body.strip() or body.startswith("#"):
            continue
        fields = body.split("\t")
        if len(fields) != 7:
            raise AppError("El archivo no tiene el formato cookies.txt de Netscape. Expórtalo de nuevo con ese formato.")
        domain = fields[0].lstrip(".").lower()
        if any(domain == d or domain.endswith(f".{d}") for d in _DOMAINS):
            kept.append(line)
    if not kept:
        raise AppError("El archivo no contiene cookies de YouTube.")
    return "# Netscape HTTP Cookie File\n" + "\n".join(kept) + "\n"


def save(raw: bytes) -> None:
    if len(raw) > MAX_BYTES:
        raise AppError("El archivo es demasiado grande para ser un cookies.txt.", 413)
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise AppError("El archivo no es un cookies.txt válido.") from None
    write_private(get_config().cookies_path, filter_cookies(text))


def delete() -> None:
    get_config().cookies_path.unlink(missing_ok=True)


def exists() -> bool:
    return get_config().cookies_path.exists()
