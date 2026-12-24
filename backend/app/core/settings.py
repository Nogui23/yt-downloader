from __future__ import annotations

import json

from pydantic import BaseModel, Field

from . import db


class Settings(BaseModel):
    max_concurrent: int = Field(default=2, ge=1, le=5)
    min_free_gb: float = Field(default=2, ge=0.5, le=1000)
    use_gpu: bool = True  # Solo cuenta si el servidor tiene una gráfica que sepa codificar.


def load() -> Settings:
    with db.connect() as conn:
        rows = conn.execute("SELECT key, value FROM settings").fetchall()
    return Settings(**{r["key"]: json.loads(r["value"]) for r in rows if r["key"] in Settings.model_fields})


def save(settings: Settings) -> None:
    with db.transaction() as conn:
        conn.executemany(
            "INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            [(k, json.dumps(v)) for k, v in settings.model_dump().items()],
        )
