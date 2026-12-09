"""Web app: a chat UI plus a small JSON API. Run with `jarvis-web` or `python -m jarvis.server`."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import mimetypes
import os
import secrets
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .agent import Jarvis
from .config import Settings
from .db import Database
from .importer import ImportJob, note_path, notes_zip
from .prompts import DEFAULT_MODE, MODES

STATIC = Path(__file__).parent / "static"

# Slim container images ship without /etc/mime.types, and browsers refuse to run a JavaScript
# module served with the wrong type, so register the types the app needs explicitly.
for _ext, _type in {
    ".mjs": "text/javascript", ".js": "text/javascript", ".glb": "model/gltf-binary",
    ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".wasm": "application/wasm",
}.items():
    mimetypes.add_type(_type, _ext)


def _build_version() -> str:
    """A short hash of the app's own files, so every device can tell when a new version is deployed."""
    h = hashlib.sha256()
    for f in sorted(STATIC.rglob("*")):
        if f.is_file() and "vendor" not in f.parts and f.suffix != ".glb":
            h.update(f.relative_to(STATIC).as_posix().encode())
            h.update(f.read_bytes())
    return h.hexdigest()[:12]


BUILD = _build_version()
COOKIE = "jarvis_session"
MAX_UPLOAD = 1024 * 1024 * 1024
COOKIE_MAX_AGE = 60 * 60 * 24 * 90  # stay signed in on each device for 90 days


class NewConversation(BaseModel):
    mode: str = DEFAULT_MODE


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=20000)
    mode: str | None = None
    voice_lang: str | None = None


class Login(BaseModel):
    password: str = Field(max_length=500)
    username: str = ""


class MemoryEdit(BaseModel):
    content: str = Field(min_length=1, max_length=2000)


def create_app(settings: Settings | None = None, jarvis: Jarvis | None = None) -> FastAPI:
    settings = settings or Settings.from_env()
    if jarvis is None:
        jarvis = Jarvis(Database(settings.db_path), settings)
    db = jarvis.db
    app = FastAPI(title="Personal Jarvis")

    session_token = hmac.new(
        (settings.password + settings.secret).encode(), b"jarvis-session-v1", hashlib.sha256
    ).hexdigest()
    failures: dict[str, list[float]] = {}

    def password_ok(user: str, pw: str) -> bool:
        return secrets.compare_digest(pw, settings.password) and (
            not settings.username or secrets.compare_digest(user, settings.username)
        )

    def signed_in(request: Request) -> bool:
        if not settings.password:
            return True
        if secrets.compare_digest(request.cookies.get(COOKIE, ""), session_token):
            return True
        header = request.headers.get("authorization", "")
        if header.lower().startswith("basic "):
            try:
                user, _, pw = base64.b64decode(header[6:]).decode().partition(":")
            except Exception:
                return False
            return password_ok(user, pw)
        return False

    def auth(request: Request) -> None:
        if not signed_in(request):
            raise HTTPException(401, "Sign in required")

    guard = [Depends(auth)]

    @app.get("/", response_model=None)
    def index(request: Request) -> Response:
        if not signed_in(request):
            return RedirectResponse("/login", status_code=303)
        return FileResponse(STATIC / "index.html")

    @app.get("/login")
    def login_page() -> FileResponse:
        return FileResponse(STATIC / "login.html")

    @app.post("/api/login")
    def login(body: Login, request: Request) -> JSONResponse:
        ip = request.client.host if request.client else "?"
        now = time.time()
        recent = [t for t in failures.get(ip, []) if now - t < 600]
        if len(recent) >= 10:
            raise HTTPException(429, "Too many attempts. Try again in a few minutes.")
        if settings.password and not password_ok(body.username, body.password):
            failures[ip] = recent + [now]
            raise HTTPException(401, "Wrong password")
        failures.pop(ip, None)
        res = JSONResponse({"ok": True})
        secure = request.url.scheme == "https" or request.headers.get("x-forwarded-proto") == "https"
        res.set_cookie(COOKIE, session_token, max_age=COOKIE_MAX_AGE, httponly=True, samesite="lax", secure=secure)
        return res

    @app.post("/api/logout")
    def logout() -> JSONResponse:
        res = JSONResponse({"ok": True})
        res.delete_cookie(COOKIE)
        return res

    @app.get("/manifest.webmanifest")
    def manifest() -> FileResponse:
        return FileResponse(STATIC / "manifest.webmanifest", media_type="application/manifest+json")

    @app.get("/sw.js")
    def service_worker() -> FileResponse:
        return FileResponse(STATIC / "sw.js", media_type="text/javascript")

    @app.get("/api/version")
    def version() -> JSONResponse:
        return JSONResponse({"version": BUILD}, headers={"Cache-Control": "no-store"})

    @app.middleware("http")
    async def cache_headers(request: Request, call_next):  # type: ignore[no-untyped-def]
        res = await call_next(request)
        path = request.url.path
        if path.startswith(("/static/vendor/", "/static/avatar/")):
            res.headers.setdefault("Cache-Control", "public, max-age=86400")
        elif path.startswith("/static/") or path in ("/", "/login", "/sw.js", "/manifest.webmanifest"):
            # always check with the server (cheap: unchanged files come back as 304)
            res.headers["Cache-Control"] = "no-cache"
        return res

    @app.get("/healthz")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/api/config", dependencies=guard)
    def config() -> dict[str, Any]:
        return {
            "user_name": settings.user_name,
            "model": settings.model,
            "modes": [{"id": k, "label": v["label"]} for k, v in MODES.items()],
            "default_mode": DEFAULT_MODE,
            "auth": bool(settings.password),
        }

    @app.get("/api/conversations", dependencies=guard)
    def conversations() -> list[dict[str, Any]]:
        return db.list_conversations()

    @app.post("/api/conversations", dependencies=guard)
    def new_conversation(body: NewConversation) -> dict[str, Any]:
        conv_id = jarvis.new_conversation(body.mode)
        return db.get_conversation(conv_id) | {"system_prompt": None}

    @app.get("/api/conversations/{conv_id}", dependencies=guard)
    def conversation(conv_id: int) -> dict[str, Any]:
        conv = db.get_conversation(conv_id)
        if not conv:
            raise HTTPException(404, "Not found")
        conv.pop("system_prompt", None)
        return conv | {"messages": db.display_messages(conv_id)}

    @app.delete("/api/conversations/{conv_id}", dependencies=guard)
    def delete_conversation(conv_id: int) -> dict[str, bool]:
        return {"deleted": db.delete_conversation(conv_id)}

    @app.post("/api/conversations/{conv_id}/chat", dependencies=guard)
    def chat(conv_id: int, body: ChatRequest) -> StreamingResponse:
        if not db.get_conversation(conv_id):
            raise HTTPException(404, "Not found")

        def events():
            try:
                for event in jarvis.chat(conv_id, body.message, body.mode, body.voice_lang):
                    yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
            except Exception as e:  # never leave the client hanging on a half-open stream
                err = {"type": "error", "text": f"Something went wrong: {type(e).__name__}"}
                yield f"data: {json.dumps(err)}\n\n"

        return StreamingResponse(events(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})

    speech_token: dict[str, Any] = {"token": "", "at": 0.0}
    azure_on = bool(settings.azure_speech_key and settings.azure_speech_region)

    @app.get("/api/speech", dependencies=guard)
    def speech_config() -> dict[str, Any]:
        if not azure_on:
            return {"azure": False}
        return {
            "azure": True,
            "region": settings.azure_speech_region,
            "voices": {"en": settings.azure_voice_en, "hi": settings.azure_voice_hi},
        }

    @app.post("/api/speech/token", dependencies=guard)
    def speech_token_issue() -> dict[str, str]:
        """A 10-minute Azure Speech token, so the key itself never reaches the browser."""
        if not azure_on:
            raise HTTPException(404, "Azure Speech is not configured")
        if time.time() - speech_token["at"] > 8 * 60:
            url = f"https://{settings.azure_speech_region}.api.cognitive.microsoft.com/sts/v1.0/issueToken"
            req = urllib.request.Request(
                url, data=b"", method="POST", headers={"Ocp-Apim-Subscription-Key": settings.azure_speech_key}
            )
            try:
                with urllib.request.urlopen(req, timeout=10) as res:
                    speech_token.update(token=res.read().decode(), at=time.time())
            except urllib.error.HTTPError as e:
                raise HTTPException(502, f"Azure Speech refused the key ({e.code})") from e
            except urllib.error.URLError as e:
                raise HTTPException(502, "Couldn't reach Azure Speech") from e
        return {"token": speech_token["token"], "region": settings.azure_speech_region}

    @app.get("/api/memories", dependencies=guard)
    def memories() -> list[dict[str, Any]]:
        return db.list_memories()

    @app.put("/api/memories/{memory_id}", dependencies=guard)
    def edit_memory(memory_id: int, body: MemoryEdit) -> dict[str, bool]:
        return {"updated": db.update_memory(memory_id, body.content.strip())}

    @app.delete("/api/memories/{memory_id}", dependencies=guard)
    def delete_memory(memory_id: int) -> dict[str, bool]:
        return {"deleted": db.delete_memory(memory_id)}

    @app.get("/api/goals", dependencies=guard)
    def goals(status: str = "all") -> list[dict[str, Any]]:
        return db.list_goals(status)

    # ---- Claude history import --------------------------------------------------

    job = ImportJob(db, settings, lambda: jarvis.client)
    app.state.import_job = job

    @app.get("/api/import", dependencies=guard)
    def import_status() -> dict[str, Any]:
        return job.snapshot()

    @app.post("/api/import/upload", dependencies=guard)
    async def import_upload(request: Request) -> dict[str, Any]:
        """The raw body is one file of the claude.ai export (a .zip or .json). Upload several parts one after
        another; they are parsed and added up, not yet summarised. Header X-Filename names the file."""
        if job.snapshot().get("state") == "running":
            raise HTTPException(409, "An import is already running.")
        part = job.new_part()
        size = 0
        with part.open("wb") as fh:
            async for chunk in request.stream():
                size += len(chunk)
                if size > MAX_UPLOAD:
                    fh.close()
                    part.unlink(missing_ok=True)
                    raise HTTPException(413, "That file is larger than 1 GB.")
                fh.write(chunk)
        if not size:
            part.unlink(missing_ok=True)
            raise HTTPException(400, "The upload was empty.")
        try:
            return job.received(part, urllib.parse.unquote(request.headers.get("x-filename", "")))
        except ValueError as e:
            raise HTTPException(400, str(e)) from e

    @app.delete("/api/import/upload", dependencies=guard)
    def import_clear() -> dict[str, Any]:
        if job.snapshot().get("state") == "running":
            raise HTTPException(409, "An import is already running.")
        job.clear()
        return job.snapshot()

    @app.post("/api/import/start", dependencies=guard)
    def import_start() -> dict[str, Any]:
        try:
            return job.start()
        except RuntimeError as e:
            raise HTTPException(409, str(e)) from e
        except FileNotFoundError as e:
            raise HTTPException(400, str(e)) from e

    @app.get("/api/notes.zip", dependencies=guard)
    def notes_download() -> Response:
        return Response(
            notes_zip(settings.import_dir), media_type="application/zip",
            headers={"Content-Disposition": 'attachment; filename="jarvis-notes.zip"'},
        )

    @app.get("/api/notes/{name:path}", dependencies=guard)
    def note(name: str) -> Response:
        path = note_path(settings.import_dir, name)
        if not path:
            raise HTTPException(404, "No such note")
        return Response(path.read_text(), media_type="text/markdown; charset=utf-8")

    app.mount("/static", StaticFiles(directory=STATIC), name="static")
    return app


def main() -> None:
    import uvicorn

    host = os.getenv("JARVIS_HOST", "127.0.0.1")
    port = int(os.getenv("JARVIS_PORT") or os.getenv("PORT") or "8000")
    settings = Settings.from_env()
    if host not in {"127.0.0.1", "localhost"} and not settings.password:
        raise SystemExit("Refusing to listen on a public address without JARVIS_PASSWORD set.")
    print(f"Jarvis is up at http://{host}:{port}")
    uvicorn.run(create_app(settings), host=host, port=port, proxy_headers=True, forwarded_allow_ips="*")


if __name__ == "__main__":
    main()
