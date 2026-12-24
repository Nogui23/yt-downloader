"""Cola persistente. Estados: queued → running → done | failed | canceled."""

from __future__ import annotations

import json
import sqlite3
import time
import uuid
from pathlib import PurePosixPath
from typing import Any

from ..core import db
from ..core.config import get_config
from ..core.errors import AppError
from . import cleanup

ACTIVE = ("queued", "running")
FINISHED = ("done", "failed", "canceled")
MAX_ATTEMPTS = 3  # Un trabajo que tumba el servidor no debe reintentarse para siempre.
# También lo que se descargó bien y ya ha caducado.
REPEATABLE = "(status IN ('failed', 'canceled') OR (status = 'done' AND media_id IS NULL))"
RESET = (
    "stage = NULL, progress = NULL, speed = NULL, eta = NULL, downloaded = NULL, total = NULL, "
    "error = NULL, warning = NULL, cancel_requested = 0, finished_at = NULL"
)


def public(row: sqlite3.Row) -> dict[str, Any]:
    job = dict(row)
    job["options"] = json.loads(job["options"])
    # Datos del archivo final, si sigue en la biblioteca.
    path, sidecars, temporary = job.pop("media_path"), job.pop("media_sidecars"), job.pop("media_temporary")
    held = job.pop("media_held")
    job["file"] = None
    if path:
        names = [PurePosixPath(p).name for p in json.loads(sidecars)]
        job["file"] = {"name": PurePosixPath(path).name, "size": job["media_size"], "sidecars": names}
        job["file"]["lasts"] = get_config().keep_seconds if temporary else None
        job["file"]["held"] = held if temporary else None
    group_id, title, channel = job.pop("group_id"), job.pop("group_title"), job.pop("group_channel")
    job["group"] = {"id": group_id, "title": title, "channel": channel} if group_id else None
    del job["cancel_requested"], job["attempts"], job["media_size"]
    return job


def insert(
    conn: sqlite3.Connection,
    kind: str,
    url: str,
    options: dict[str, Any],
    info: dict[str, Any],
    created_at: float,
    group_id: str | None = None,
    position: int | None = None,
) -> str:
    job_id = uuid.uuid4().hex
    conn.execute(
        "INSERT INTO jobs(id, kind, status, url, options, title, channel, thumbnail, duration, group_id, position,"
        " created_at, updated_at) VALUES (?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (job_id, kind, url, json.dumps(options), info["title"], info.get("channel"), info.get("thumbnail"),
         info.get("duration"), group_id, position, created_at, created_at),
    )  # fmt: skip
    return job_id


def create(kind: str, url: str, options: dict[str, Any], info: dict[str, Any]) -> str:
    with db.connect() as conn:
        return insert(conn, kind, url, options, info, time.time())


def get(job_id: str) -> sqlite3.Row:
    with db.connect() as conn:
        row = conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
    if row is None:
        raise AppError("Ese trabajo ya no existe.", 404)
    return row


def list_all() -> list[dict[str, Any]]:
    return changed_since({})[0]


def changed_since(seen: dict[str, float]) -> tuple[list[dict[str, Any]], dict[str, float]]:
    """Trabajos nuevos o modificados respecto a `seen`, y la versión actual de todos. Una playlist
    larga son cientos de filas: solo se leen enteras las que cambian."""
    with db.connect() as conn:
        conn.execute("BEGIN")  # Las dos lecturas ven el mismo estado.
        current = {r["id"]: r["updated_at"] for r in conn.execute("SELECT id, updated_at FROM jobs")}
        changed = [job_id for job_id, version in current.items() if seen.get(job_id) != version]
        rows = conn.execute(
            "SELECT jobs.*, media.path AS media_path, media.sidecars AS media_sidecars, media.size AS media_size,"
            " media.temporary AS media_temporary, media.in_use_until AS media_held,"
            " groups.title AS group_title, groups.channel AS group_channel "
            "FROM jobs LEFT JOIN media ON media.id = jobs.media_id LEFT JOIN groups ON groups.id = jobs.group_id "
            "WHERE jobs.id IN (SELECT value FROM json_each(?)) ORDER BY jobs.created_at DESC, jobs.rowid DESC",
            (json.dumps(changed),),
        ).fetchall()
        conn.execute("COMMIT")
    return [public(r) for r in rows], current


def update_running(job_id: str, **fields: Any) -> bool:
    """Solo cambia trabajos en marcha: un cancelado no puede volver a la vida."""
    fields["updated_at"] = time.time()
    columns = ", ".join(f"{name} = ?" for name in fields)
    with db.connect() as conn:
        done = conn.execute(
            f"UPDATE jobs SET {columns} WHERE id = ? AND status = 'running'", (*fields.values(), job_id)
        )
        return done.rowcount > 0


class Reporter:
    """Progreso de un paso largo, con el tiempo que le queda. Se le llama con la parte hecha, de 0 a 1."""

    def __init__(self, job_id: str, stage: str):
        self.job_id, self.started, self.last = job_id, time.monotonic(), 0.0
        update_running(job_id, stage=stage, progress=0)

    def __call__(self, done: float) -> None:
        now = time.monotonic()
        if now - self.last < 0.5:
            return
        self.last, elapsed = now, now - self.started
        done = min(done, 0.99)
        update_running(self.job_id, progress=done, eta=elapsed / done - elapsed if done > 0.03 else None)


def finish(job_id: str, status: str, error: str | None = None, **fields: Any) -> bool:
    return update_running(
        job_id, status=status, error=error, stage=None, speed=None, eta=None, finished_at=time.time(), **fields
    )


def claim() -> sqlite3.Row | None:
    with db.transaction() as conn:
        return conn.execute(
            "UPDATE jobs SET status = 'running', attempts = attempts + 1, updated_at = ? WHERE id = "
            "(SELECT id FROM jobs WHERE status = 'queued' ORDER BY created_at, rowid LIMIT 1) RETURNING *",
            (time.time(),),
        ).fetchone()


def request_cancel(job_id: str) -> None:
    job = get(job_id)
    now = time.time()
    with db.transaction() as conn:
        queued = conn.execute(
            "UPDATE jobs SET status = 'canceled', finished_at = ?, updated_at = ? WHERE id = ? AND status = 'queued'",
            (now, now, job_id),
        )
        if queued.rowcount:
            return
        running = conn.execute(
            "UPDATE jobs SET cancel_requested = 1, stage = 'canceling', updated_at = ? "
            "WHERE id = ? AND status = 'running' AND stage IS NOT 'saving'",
            (now, job_id),
        )
    if not running.rowcount:
        saving = job["status"] == "running"
        raise AppError("La descarga ya está terminando." if saving else "Ese trabajo ya ha terminado.", 409)


def cancel_requests() -> set[str]:
    with db.connect() as conn:
        rows = conn.execute("SELECT id FROM jobs WHERE status = 'running' AND cancel_requested = 1").fetchall()
    return {r["id"] for r in rows}


def retry(job_id: str) -> None:
    get(job_id)
    now = time.time()
    with db.connect() as conn:
        done = conn.execute(
            f"UPDATE jobs SET status = 'queued', attempts = 0, {RESET}, created_at = ?, updated_at = ? "
            f"WHERE id = ? AND {REPEATABLE}",
            (now, now, job_id),
        )
    if not done.rowcount:
        raise AppError("Ese archivo ya está descargado o en marcha.", 409)


def requeue_interrupted(job_id: str | None = None) -> None:
    """Devuelve a la cola lo que quedó a medias por un corte o, si se indica un trabajo, por un paro ordenado."""
    now = time.time()
    where, args = ("AND id = ?", (job_id,)) if job_id else ("", ())
    with db.transaction() as conn:
        if job_id:
            # Parar el servicio, por ejemplo para actualizar, no es culpa del trabajo.
            conn.execute("UPDATE jobs SET attempts = attempts - 1 WHERE status = 'running' AND id = ?", args)
        conn.execute(
            "UPDATE jobs SET status = 'canceled', stage = NULL, finished_at = ?, updated_at = ? "
            f"WHERE status = 'running' AND cancel_requested = 1 {where}",
            (now, now, *args),
        )
        conn.execute(
            "UPDATE jobs SET status = 'failed', stage = NULL, finished_at = ?, updated_at = ?, "
            "error = 'El trabajo se ha interrumpido varias veces. Reinténtalo cuando quieras.' "
            f"WHERE status = 'running' AND attempts >= ? {where}",
            (now, now, MAX_ATTEMPTS, *args),
        )
        conn.execute(
            f"UPDATE jobs SET status = 'queued', {RESET}, updated_at = ? WHERE status = 'running' {where}",
            (now, *args),
        )


def discard(where: str, args: tuple[Any, ...] = ()) -> None:
    """Quita trabajos terminados de la lista y borra sus archivos."""
    with db.connect() as conn:
        rows = conn.execute(f"SELECT id FROM jobs WHERE status IN ('done', 'failed', 'canceled') AND {where}", args).fetchall()
    locked = needed = 0
    # Al cerrar el reproductor, el archivo tarda un instante en quedar libre (solo importa en Windows).
    patience = time.monotonic() + 3
    while rows:
        row = rows.pop(0)
        try:
            # De uno en uno: si un archivo no se deja borrar, solo ese sigue en la lista.
            with db.transaction() as conn:
                gone = conn.execute(
                    "DELETE FROM jobs WHERE id = ? AND status IN ('done', 'failed', 'canceled') RETURNING media_id", (row["id"],)
                ).fetchone()
                if gone and gone["media_id"]:
                    cleanup.delete_media(conn, gone["media_id"])
        except cleanup.InUse:
            needed += 1
        except OSError:
            if time.monotonic() < patience:
                rows.append(row)
                time.sleep(0.2)
            else:
                locked += 1
    if needed:
        raise AppError("Hay archivos que se están usando en una exportación. Espera a que termine o cancélala.", 409)
    if locked:
        what = "Un archivo se está usando" if locked == 1 else f"{locked} archivos se están usando"
        raise AppError(f"{what} ahora mismo. Cierra el reproductor o el editor, o espera a que termine de guardarse.", 409)


def remove(job_id: str) -> None:
    if get(job_id)["status"] in ACTIVE:
        raise AppError("Cancela el trabajo antes de borrarlo.", 409)
    discard("id = ?", (job_id,))


def clear_finished() -> None:
    discard("1")
