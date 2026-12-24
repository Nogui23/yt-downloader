"""Acceso a SQLite. Web, worker y trabajos son procesos distintos: WAL y transacciones cortas."""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager

from .config import get_config

# Cada elemento lleva la base de datos de la versión n a la n+1. No editar los ya publicados.
MIGRATIONS = [
    """
    CREATE TABLE auth (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        password_hash TEXT NOT NULL,
        updated_at REAL NOT NULL
    );
    CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY,
        created_at REAL NOT NULL,
        expires_at REAL NOT NULL
    );
    CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );
    CREATE TABLE media (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        channel TEXT,
        source_id TEXT,
        source_url TEXT,
        upload_date TEXT,
        path TEXT NOT NULL UNIQUE,
        sidecars TEXT NOT NULL DEFAULT '[]',
        size INTEGER NOT NULL,
        duration REAL,
        width INTEGER,
        height INTEGER,
        vcodec TEXT,
        acodec TEXT,
        container TEXT,
        has_thumbnail INTEGER NOT NULL DEFAULT 0,
        created_at REAL NOT NULL
    );
    CREATE TABLE jobs (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        stage TEXT,
        url TEXT,
        options TEXT NOT NULL,
        title TEXT NOT NULL,
        channel TEXT,
        thumbnail TEXT,
        duration REAL,
        progress REAL,
        speed REAL,
        eta REAL,
        downloaded INTEGER,
        total INTEGER,
        error TEXT,
        warning TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        cancel_requested INTEGER NOT NULL DEFAULT 0,
        media_id TEXT REFERENCES media(id) ON DELETE SET NULL,
        created_at REAL NOT NULL,
        updated_at REAL NOT NULL,
        finished_at REAL
    );
    CREATE INDEX jobs_status ON jobs(status, created_at);
    """,
    """
    CREATE TABLE groups (
        id TEXT PRIMARY KEY,
        source_id TEXT NOT NULL,
        url TEXT NOT NULL,
        title TEXT NOT NULL,
        channel TEXT,
        folder TEXT NOT NULL,
        count INTEGER NOT NULL,
        created_at REAL NOT NULL
    );
    CREATE INDEX groups_source ON groups(source_id, created_at);
    ALTER TABLE jobs ADD COLUMN group_id TEXT REFERENCES groups(id) ON DELETE SET NULL;
    ALTER TABLE jobs ADD COLUMN position INTEGER;
    ALTER TABLE media ADD COLUMN group_id TEXT REFERENCES groups(id) ON DELETE SET NULL;
    CREATE INDEX jobs_group ON jobs(group_id);
    CREATE INDEX media_group ON media(group_id);
    """,
    # Sin contraseña y con descargas de paso. Lo que ya estaba guardado no caduca.
    """
    DROP TABLE sessions;
    DROP TABLE auth;
    ALTER TABLE media ADD COLUMN temporary INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE media ADD COLUMN in_use_until REAL NOT NULL DEFAULT 0;
    """,
]


@contextmanager
def connect() -> Iterator[sqlite3.Connection]:
    conn = sqlite3.connect(get_config().db_path, timeout=15, isolation_level=None)
    try:
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA synchronous = NORMAL")
        yield conn
    finally:
        conn.close()


@contextmanager
def transaction() -> Iterator[sqlite3.Connection]:
    with connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            yield conn
        except BaseException:
            conn.execute("ROLLBACK")
            raise
        conn.execute("COMMIT")


def paths_of(media: sqlite3.Row) -> list[str]:
    """El archivo principal y sus acompañantes (subtítulos, miniatura)."""
    return [media["path"], *json.loads(media["sidecars"])]


def migrate() -> None:
    get_config().ensure_dirs()
    with connect() as conn:
        conn.execute("PRAGMA journal_mode = WAL")
        # Web y worker arrancan a la vez: el bloqueo evita migrar dos veces.
        conn.execute("BEGIN IMMEDIATE")
        try:
            version = conn.execute("PRAGMA user_version").fetchone()[0]
            for number, script in enumerate(MIGRATIONS[version:], start=version + 1):
                for statement in filter(str.strip, script.split(";")):
                    conn.execute(statement)
                conn.execute(f"PRAGMA user_version = {number}")
        except BaseException:
            conn.execute("ROLLBACK")
            raise
        conn.execute("COMMIT")
