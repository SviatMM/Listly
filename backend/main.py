import os
import secrets
import sqlite3
from contextlib import asynccontextmanager
from pathlib import Path
from threading import Lock
from time import monotonic

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from . import store
from .schemas import ConfirmationRequest, CreateRequest, SelectionRequest

DEFAULT_DB = Path(__file__).resolve().parents[1] / "data" / "todos.sqlite3"


def error(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(status_code=status, content={"code": code, "message": message})


def create_app(path: Path) -> FastAPI:
    pending_preview: dict | None = None
    preview_lock = Lock()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        store.initialize(path)
        yield

    app = FastAPI(title="Voice To-Do Assistant", version="0.2.0", lifespan=lifespan)

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request: Request, exc: RequestValidationError):
        if request.url.path == "/api/confirmations":
            return error(422, "invalid_request", "Invalid confirmation. Request a new preview.")
        return error(422, "invalid_request", "Check the task fields, list and version.")

    @app.exception_handler(sqlite3.Error)
    async def storage_error(request: Request, exc: sqlite3.Error):
        return error(500, "storage_error", "Could not access local tasks.")

    @app.get("/api/tasks")
    def tasks():
        return store.read_snapshot(path)

    @app.post("/api/actions")
    def handle_action(body: CreateRequest | SelectionRequest):
        nonlocal pending_preview
        if isinstance(body, CreateRequest):
            task = body.proposal
            task_id = store.create_todo(
                path, body.list_id, task.title, task.description, task.due_date, task.due_time
            )
            if task_id is None:
                return error(404, "not_found", "The selected list does not exist.")
            return {
                "kind": "applied", "action": task.action,
                "list_id": body.list_id, "id": task_id,
            }

        task = body.proposal
        if task.action == "complete_todo":
            outcome = store.complete_todo(path, body.list_id, task.id, body.version)
            if outcome == "not_found":
                return error(404, "not_found", "The selected task does not exist.")
            if outcome == "conflict":
                return error(409, "conflict", "The task changed. Refresh and try again.")
            if outcome == "unchanged":
                return {"kind": "unchanged", "id": task.id}
            return {
                "kind": "applied", "action": task.action,
                "list_id": body.list_id, "id": task.id,
            }

        target = store.get_active_todo(path, body.list_id, task.id)
        if target is None:
            return error(404, "not_found", "The selected task does not exist.")
        if target["version"] != body.version:
            return error(409, "conflict", "The task changed. Refresh and try again.")
        token = secrets.token_urlsafe(32)
        with preview_lock:
            pending_preview = {
                "token": token, "list_id": body.list_id, "id": task.id,
                "version": body.version,
                "expires_at": monotonic() + 120,
            }
        return {
            "kind": "preview", "token": token, "list_id": body.list_id,
            "id": task.id, "title": target["title"],
        }

    @app.post("/api/confirmations")
    def resolve_confirmation(body: ConfirmationRequest):
        nonlocal pending_preview
        with preview_lock:
            current = pending_preview
            if (
                current is None
                or not body.token.isascii()
                or not secrets.compare_digest(current["token"], body.token)
            ):
                return error(409, "conflict", "This confirmation is no longer valid.")
            # Consume before acting, including cancellation and stale targets.
            pending_preview = None
        if current["expires_at"] <= monotonic():
            return error(409, "conflict", "This confirmation has expired.")
        if not body.accept:
            return {"kind": "cancelled"}
        outcome = store.soft_delete_todo(
            path, current["list_id"], current["id"], current["version"]
        )
        if outcome != "applied":
            return error(409, "conflict", "The task changed. Refresh and try again.")
        return {
            "kind": "applied", "action": "delete_todo",
            "list_id": current["list_id"], "id": current["id"],
        }

    return app


app = create_app(Path(os.environ.get("TODO_DB_PATH", DEFAULT_DB)))
