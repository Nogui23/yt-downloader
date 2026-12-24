"""Punto de entrada del subproceso de un trabajo: python -m app.worker.run_job <id>"""

from __future__ import annotations

import logging
import sys

from ..downloads import job as download
from . import jobs

HANDLERS = {"download": download.run}


def main(job_id: str) -> int:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    job = jobs.get(job_id)
    try:
        HANDLERS[job["kind"]](job)
    except Exception:
        logging.exception("Fallo inesperado en el trabajo %s", job_id)
        jobs.finish(job_id, "failed", "Ha ocurrido un error inesperado. El detalle está en los registros del servidor.")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))
