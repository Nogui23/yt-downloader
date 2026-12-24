"""ZIP generado al vuelo: ni pasa entero por la memoria ni ocupa disco. No comprime, porque el
vídeo y el audio ya lo están; así se conoce el tamaño final y el navegador muestra el progreso."""

from __future__ import annotations

import zipfile
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

CHUNK = 1024 * 1024


@dataclass(frozen=True)
class Entry:
    path: Path
    name: str
    size: int


class _Sink:
    """Salida sin `seek`: obliga a zipfile a escribir de forma secuencial."""

    def __init__(self) -> None:
        self.position = 0
        self.buffer = bytearray()

    def write(self, data: bytes) -> int:
        self.buffer += data
        self.position += len(data)
        return len(data)

    def tell(self) -> int:
        return self.position

    def flush(self) -> None:
        pass

    def take(self) -> bytes:
        data = bytes(self.buffer)
        self.buffer.clear()
        return data


def entries(files: list[tuple[Path, str]]) -> list[Entry]:
    return [Entry(path, name, path.stat().st_size) for path, name in files if path.is_file()]


def _info(entry: Entry) -> zipfile.ZipInfo:
    return zipfile.ZipInfo.from_file(entry.path, entry.name, strict_timestamps=False)


def total_size(items: list[Entry]) -> int:
    """Tamaño exacto del ZIP: escribe las cabeceras y se salta los datos."""
    sink = _Sink()
    with zipfile.ZipFile(sink, "w") as archive:  # type: ignore[arg-type]
        for entry in items:
            info = _info(entry)
            with archive.open(info, "w", force_zip64=True):
                sink.position += entry.size
            info.file_size = info.compress_size = entry.size
    return sink.position


def stream(items: list[Entry]) -> Iterator[bytes]:
    sink = _Sink()
    with zipfile.ZipFile(sink, "w") as archive:  # type: ignore[arg-type]
        for entry in items:
            with open(entry.path, "rb") as source, archive.open(_info(entry), "w", force_zip64=True) as target:
                left = entry.size
                while left:
                    data = source.read(min(CHUNK, left))
                    if not data:
                        raise OSError(f"{entry.name} ha cambiado mientras se enviaba")
                    left -= len(data)
                    target.write(data)
                    yield sink.take()
            yield sink.take()
    yield sink.take()
