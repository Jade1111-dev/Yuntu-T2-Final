"""Yuntu 云途 web service for Guangzhou Baiyun T2."""

import os
import sqlite3
from pathlib import Path

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from . import WEB_VERSION, accounts, campus, equipment, tickets
from .navigation import access, t2

ROOT = Path(__file__).resolve().parents[1]
DB = Path(os.getenv("RBCC_DB", ROOT / ".rbcc" / "sessions.sqlite"))
WEB = ROOT / "frontend"
PUBLIC = WEB / "public"


def connect():
    DB.parent.mkdir(exist_ok=True, parents=True)
    db = sqlite3.connect(DB)
    accounts.initialize(db)
    equipment.initialize(db)
    return db


async def invalid_data(request, exc):
    # Don't echo password, operator key or support fields on validation errors.
    if request.url.path.startswith("/api/v2/t2/equipment"):
        return JSONResponse({"detail": "请检查设备、站点和当前位置。"}, status_code=422)
    return JSONResponse({"detail": "Check the submitted fields and try again."}, status_code=422)


def create_app():
    mode = os.getenv("RBCC_CAMPUS", "0")
    if mode not in ("0", "1"):
        raise ValueError("RBCC_CAMPUS must be 0 or 1.")
    if mode != "1" and (os.getenv("RBCC_LAN", "0") != "0" or "RBCC_RELAY_INVITE" in os.environ):
        raise ValueError("LAN sharing requires the campus launcher.")
    settings = campus.Settings.from_env() if mode == "1" else None
    lan = bool(settings and settings.lan)
    app = FastAPI(
        title="Yuntu 云途 | Baiyun T2",
        version=WEB_VERSION,
        openapi_url=None if settings else "/openapi.json",
    )
    app.include_router(accounts.routes(connect, staff_enabled=settings is None, lan=lan))
    if not lan:
        app.include_router(access.routes(connect))
        app.include_router(tickets.routes(connect))
    app.include_router(t2.routes(connect, lan=lan))
    app.include_router(equipment.routes(connect))
    app.add_exception_handler(RequestValidationError, invalid_data)

    @app.middleware("http")
    async def private_responses(request, call_next):
        response = await call_next(request)
        if request.url.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        # The JS chunks use stable filenames. Revalidate them on every launch.
        if request.url.path.startswith("/assets/"):
            response.headers["Cache-Control"] = "no-cache"
        return response

    @app.get("/t2")
    @app.get("/")
    def index():
        headers = {"Cache-Control": "no-store"}
        if settings:
            html = (WEB / "index.html").read_text(encoding="utf-8")
            marker = "data-campus data-lan" if lan else "data-campus"
            if lan:
                html = html.replace('<link rel="manifest" href="/manifest.webmanifest" />', "")
            return HTMLResponse(html.replace("<html ", f"<html {marker} "), headers=headers)
        return FileResponse(WEB / "index.html", headers=headers)

    if lan:
        app.add_api_route(settings.invite_path, index, methods=["GET"], include_in_schema=False)
    else:
        @app.get("/manifest.webmanifest", include_in_schema=False)
        def manifest():
            return FileResponse(PUBLIC / "manifest.webmanifest", media_type="application/manifest+json",
                                headers={"Cache-Control": "no-cache"})

        @app.get("/sw.js", include_in_schema=False)
        def worker():
            return FileResponse(PUBLIC / "sw.js", media_type="application/javascript",
                                headers={"Cache-Control": "no-cache"})

    app.mount("/app", StaticFiles(directory=PUBLIC / "app", check_dir=False), name="app")
    app.mount("/assets", StaticFiles(directory=WEB / "dist", check_dir=False), name="assets")
    if settings:
        campus.install(app, settings, connect, WEB, tickets.MAX_BODY)
    return app


app = create_app()
