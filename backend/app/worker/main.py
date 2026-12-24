"""Proceso que vacía la cola: lanza, vigila y cancela un subproceso por trabajo."""

from __future__ import annotations

import logging
import os
import shutil
import signal
import subprocess
import sys
import threading
import time

from ..core import db, settings
from ..core.config import BACKEND_DIR, get_config
from . import cleanup, jobs

log = logging.getLogger("worker")
CLEANUP_SECONDS = 5


def single_instance():
    """Impide que dos workers compartan la cola. El bloqueo se libera al terminar el proceso."""
    handle = open(get_config().data_dir / "worker.lock", "a+")  # noqa: SIM115
    try:
        if os.name == "nt":
            import msvcrt

            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        sys.exit("Ya hay otro worker en marcha con esta carpeta de datos.")
    return handle


def start(job_id: str) -> subprocess.Popen:
    # Sesión propia: al cancelar se termina también ffmpeg.
    return subprocess.Popen(
        [sys.executable, "-m", "app.worker.run_job", job_id], cwd=BACKEND_DIR, start_new_session=os.name != "nt"
    )


def kill_tree(process: subprocess.Popen) -> None:
    if process.poll() is not None:
        return
    if os.name == "nt":
        subprocess.run(["taskkill", "/F", "/T", "/PID", str(process.pid)], capture_output=True)
    else:
        try:
            os.killpg(process.pid, signal.SIGTERM)
            process.wait(5)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    process.wait(10)


class Worker:
    def __init__(self) -> None:
        self.running: dict[str, subprocess.Popen] = {}
        self.stop = threading.Event()

    def workdir(self, job_id: str):
        return get_config().tmp_dir / f"job-{job_id}"

    def recover(self) -> None:
        jobs.requeue_interrupted()
        with db.connect() as conn:
            pending = {r["id"] for r in conn.execute("SELECT id FROM jobs WHERE status = 'queued'")}
        for path in get_config().tmp_dir.iterdir():
            # Se conservan los temporales de lo pendiente para continuar donde se quedó.
            if path.name.removeprefix("job-") not in pending:
                shutil.rmtree(path, ignore_errors=True)

    def tick(self) -> None:
        for job_id, process in list(self.running.items()):
            if process.poll() is not None:
                del self.running[job_id]
                if jobs.finish(job_id, "failed", "El proceso de descarga se ha detenido de forma inesperada."):
                    log.error("El trabajo %s terminó con código %s", job_id, process.returncode)
        for job_id in jobs.cancel_requests() & self.running.keys():
            kill_tree(self.running.pop(job_id))
            jobs.finish(job_id, "canceled")
            shutil.rmtree(self.workdir(job_id), ignore_errors=True)
        limit = settings.load().max_concurrent
        while len(self.running) < limit and (job := jobs.claim()):
            log.info("Empieza el trabajo %s", job["id"])
            self.running[job["id"]] = start(job["id"])

    def shutdown(self) -> None:
        for job_id, process in self.running.items():
            kill_tree(process)
            jobs.requeue_interrupted(job_id)

    def loop(self) -> None:
        self.recover()
        next_cleanup = 0.0
        try:
            while not self.stop.wait(0.4):
                try:
                    self.tick()
                    if time.monotonic() >= next_cleanup:
                        next_cleanup = time.monotonic() + CLEANUP_SECONDS
                        cleanup.run()
                except Exception:
                    log.exception("Error en la cola; se reintenta")
                    self.stop.wait(3)
        finally:
            self.shutdown()


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    db.migrate()
    lock = single_instance()
    worker = Worker()
    for name in ("SIGTERM", "SIGINT", "SIGBREAK"):
        if number := getattr(signal, name, None):
            signal.signal(number, lambda *_: worker.stop.set())
    log.info("Worker en marcha")
    worker.loop()
    lock.close()


if __name__ == "__main__":
    main()
