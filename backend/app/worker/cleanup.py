"""Borra las descargas pasado su tiempo. Lo descargado es de paso: se guarda en otro dispositivo."""

from __future__ import annotations

import logging
import sqlite3
import time

from ..core import db
from ..core.config import get_config
from ..core.files import media_path

log = logging.getLogger("cleanup")
HOLD_SECONDS = 120
FORGET_SECONDS = 24 * 3600

# En una playlist el tiempo cuenta desde que termina el último vídeo.
_EXPIRED = """
    SELECT id FROM media WHERE temporary = 1 AND in_use_until < :now
    AND NOT EXISTS (SELECT 1 FROM jobs WHERE group_id = media.group_id AND status IN ('queued', 'running'))
    AND MAX(created_at, COALESCE((SELECT MAX(finished_at) FROM jobs WHERE group_id = media.group_id), 0)) + :keep <= :now
"""


def hold(media_ids: list[str]) -> None:
    """Aplaza el borrado mientras alguien está guardando o viendo el archivo."""
    until = time.time() + HOLD_SECONDS
    with db.transaction() as conn:
        conn.executemany("UPDATE media SET in_use_until = ? WHERE id = ?", [(until, media_id) for media_id in media_ids])


def delete_media(conn: sqlite3.Connection, media_id: str) -> None:
    """Borra el archivo, lo que lo acompaña y su registro. Si algo no se deja borrar, lanza OSError."""
    row = conn.execute("SELECT path, sidecars FROM media WHERE id = ?", (media_id,)).fetchone()
    if row is None:
        return
    paths = [media_path(path) for path in db.paths_of(row)]
    for path in paths:
        path.unlink(missing_ok=True)
    (get_config().thumbs_dir / f"{media_id}.jpg").unlink(missing_ok=True)
    conn.execute("UPDATE jobs SET updated_at = ? WHERE media_id = ?", (time.time(), media_id))
    conn.execute("DELETE FROM media WHERE id = ?", (media_id,))
    if paths[0].parent != get_config().media_dir.resolve():
        try:
            paths[0].parent.rmdir()  # Solo si se ha quedado vacía.
        except OSError:
            pass


def _expire(media_id: str, params: dict[str, float]) -> None:
    # Dentro de la transacción nadie puede reservar el archivo, y si no se deja borrar no se pierde el registro.
    with db.transaction() as conn:
        if conn.execute(f"SELECT 1 FROM media WHERE id = :id AND id IN ({_EXPIRED})", {**params, "id": media_id}).fetchone():
            delete_media(conn, media_id)


def run() -> None:
    params = {"now": time.time(), "keep": get_config().keep_seconds}
    with db.connect() as conn:
        expired = [r["id"] for r in conn.execute(_EXPIRED, params)]
        stored = conn.execute("SELECT id, path FROM media").fetchall()
        # Lo que ya no tiene archivo se olvida al día siguiente, para que la lista no crezca sin fin.
        conn.execute(
            "DELETE FROM jobs WHERE status IN ('done', 'failed', 'canceled') AND media_id IS NULL AND finished_at < ?",
            (params["now"] - FORGET_SECONDS,),
        )
    if get_config().media_dir.is_dir():
        for row in stored:
            # Alguien lo ha borrado a mano desde la carpeta: sale también de la lista.
            if not (get_config().media_dir / row["path"]).exists():
                try:
                    with db.transaction() as conn:
                        conn.execute("DELETE FROM jobs WHERE media_id = ?", (row["id"],))
                        delete_media(conn, row["id"])
                except OSError as error:
                    log.warning("No se ha podido limpiar un archivo que falta: %s", error.strerror)
    for media_id in expired:
        try:
            _expire(media_id, params)
        except OSError as error:
            # Por ejemplo, en Windows no se puede borrar un archivo abierto. Se reintenta en la siguiente pasada.
            log.warning("No se ha podido borrar un archivo caducado: %s", error.strerror)
    if expired:
        log.info("Descargas caducadas: %s", len(expired))
