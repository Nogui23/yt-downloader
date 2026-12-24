"""Playlists en la cola: un grupo de trabajos que comparten carpeta."""

from __future__ import annotations

import sqlite3
import time
import uuid
from typing import Any

from ..core import db
from ..core.config import get_config
from ..core.errors import AppError
from ..core.files import safe_name
from . import jobs

# Separa los trabajos creados a la vez para que conserven su orden en la cola.
STEP = 1e-5


def _folder(conn: sqlite3.Connection, source_id: str, title: str) -> str:
    """La misma playlist vuelve siempre a su carpeta; dos distintas nunca la comparten."""
    known = conn.execute(
        "SELECT folder FROM groups WHERE source_id = ? ORDER BY created_at DESC LIMIT 1", (source_id,)
    ).fetchone()
    if known:
        return known["folder"]
    taken = {r["folder"].casefold() for r in conn.execute("SELECT folder FROM groups")}
    base = safe_name(title, "Playlist")
    name, number = base, 1
    while name.casefold() in taken or (get_config().media_dir / name).exists():
        number += 1
        name = f"{base} ({number})"
    return name


def create(conn: sqlite3.Connection, playlist: dict[str, Any], videos: list[dict[str, Any]], options: dict[str, Any]) -> str:
    group_id, now = uuid.uuid4().hex, time.time()
    conn.execute(
        "INSERT INTO groups(id, source_id, url, title, channel, folder, count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        (group_id, playlist["id"], playlist["url"], playlist["title"], playlist.get("channel"),
         _folder(conn, playlist["id"], playlist["title"]), playlist["count"], now),
    )  # fmt: skip
    for index, video in enumerate(videos):
        jobs.insert(conn, "download", video["url"], options, video, now + index * STEP, group_id, video["position"])
    return group_id


def get(group_id: str) -> sqlite3.Row:
    with db.connect() as conn:
        row = conn.execute("SELECT * FROM groups WHERE id = ?", (group_id,)).fetchone()
    if row is None:
        raise AppError("Esa playlist ya no está en la cola.", 404)
    return row


def numbered(group: sqlite3.Row, position: int, title: str) -> str:
    return f"{position:0{max(2, len(str(group['count'])))}d} - {title}"


def cancel(group_id: str) -> None:
    get(group_id)
    now = time.time()
    with db.transaction() as conn:
        conn.execute(
            "UPDATE jobs SET status = 'canceled', finished_at = ?, updated_at = ? WHERE group_id = ? AND status = 'queued'",
            (now, now, group_id),
        )
        conn.execute(
            "UPDATE jobs SET cancel_requested = 1, stage = 'canceling', updated_at = ? "
            "WHERE group_id = ? AND status = 'running' AND stage IS NOT 'saving'",
            (now, group_id),
        )


def retry(group_id: str) -> None:
    get(group_id)
    now = time.time()
    with db.connect() as conn:
        done = conn.execute(
            f"UPDATE jobs SET status = 'queued', attempts = 0, {jobs.RESET}, created_at = ? + position * {STEP}, "
            f"updated_at = ? WHERE group_id = ? AND {jobs.REPEATABLE}",
            (now, now, group_id),
        )
    if not done.rowcount:
        raise AppError("No hay nada que reintentar en esta playlist.", 409)


def remove(group_id: str) -> None:
    """La quita de la lista. El grupo se conserva: recuerda la carpeta y qué archivos son suyos."""
    get(group_id)
    with db.transaction() as conn:
        if conn.execute(
            "SELECT 1 FROM jobs WHERE group_id = ? AND status IN ('queued', 'running') LIMIT 1", (group_id,)
        ).fetchone():
            raise AppError("Cancela la playlist antes de quitarla de la lista.", 409)
        conn.execute("DELETE FROM jobs WHERE group_id = ?", (group_id,))


def media(group_id: str) -> list[sqlite3.Row]:
    get(group_id)
    with db.connect() as conn:
        return conn.execute("SELECT id, path, sidecars FROM media WHERE group_id = ? ORDER BY path", (group_id,)).fetchall()


def files(group_id: str) -> list[str]:
    """Rutas relativas de todo lo descargado, con sus archivos acompañantes."""
    return [path for row in media(group_id) for path in db.paths_of(row)]
