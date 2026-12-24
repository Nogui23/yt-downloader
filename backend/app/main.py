from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from starlette.exceptions import HTTPException

from .api import routes
from .core import auth, db
from .core.config import get_config
from .core.errors import AppError

log = logging.getLogger("web")
CSP = (
    "default-src 'self'; img-src 'self' data: blob: https://i.ytimg.com; style-src 'self' 'unsafe-inline'; "
    "media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
)


@asynccontextmanager
async def lifespan(_: FastAPI):
    db.migrate()
    if auth.ensure_setup_code():
        log.warning("Falta crear la contraseña. El código está en %s", get_config().setup_code_path)
    yield


app = FastAPI(title="Descargador", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def protect(request: Request, call_next):
    # Una web ajena no puede añadir esta cabecera sin permiso CORS, que no se concede.
    if request.method not in ("GET", "HEAD", "OPTIONS") and request.headers.get("x-requested-with") != "dyt":
        return JSONResponse({"detail": "Petición no permitida."}, 403)
    response = await call_next(request)
    response.headers["Content-Security-Policy"] = CSP
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "no-referrer"
    if request.url.path.startswith("/api/"):
        response.headers.setdefault("Cache-Control", "no-store")
    return response


@app.exception_handler(AppError)
async def app_error(_: Request, error: AppError) -> JSONResponse:
    return JSONResponse({"detail": error.message}, error.status)


@app.exception_handler(RequestValidationError)
async def validation_error(_: Request, error: RequestValidationError) -> JSONResponse:
    fields = ", ".join(str(e["loc"][-1]) for e in error.errors())
    return JSONResponse({"detail": f"Hay datos no válidos: {fields}."}, 422)


app.include_router(routes.public)
app.include_router(routes.private)


@app.get("/{path:path}")
def frontend(path: str) -> FileResponse:
    root = get_config().static_dir
    if path.startswith("api/"):
        raise HTTPException(404, "No existe.")
    target: Path = (root / path).resolve()
    if path and target.is_relative_to(root) and target.is_file():
        # Vite pone un hash en el nombre de todo lo que hay en assets/.
        cache = "public, max-age=31536000, immutable" if path.startswith("assets/") else "no-cache"
        return FileResponse(target, headers={"Cache-Control": cache})
    if not (root / "index.html").is_file():
        raise HTTPException(503, "La interfaz no está compilada: ejecuta «npm run build» en frontend/.")
    return FileResponse(root / "index.html", headers={"Cache-Control": "no-cache"})


def main() -> None:
    import uvicorn

    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    config = get_config()
    uvicorn.run(
        app,
        host=config.host,
        port=config.port,
        proxy_headers=True,
        forwarded_allow_ips=config.forwarded_allow_ips,
        timeout_graceful_shutdown=3,
        access_log=False,
    )


if __name__ == "__main__":
    main()
