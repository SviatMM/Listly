import os
import sqlite3
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from . import store
from .schemas import CreateRequest

DEFAULT_DB = Path(__file__).resolve().parents[1] / "data" / "todos.sqlite3"


def error(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(status_code=status, content={"code": code, "message": message})


def create_app(path: Path) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI):
        store.initialize(path)
        yield

    app = FastAPI(title="Voice To-Do Assistant", lifespan=lifespan)

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request: Request, exc: RequestValidationError):
        return error(422, "invalid_request", "Check the task title, list, date and time.")

    @app.exception_handler(sqlite3.Error)
    async def storage_error(request: Request, exc: sqlite3.Error):
        return error(500, "storage_error", "Could not access local tasks.")

    @app.get("/api/tasks")
    def tasks():
        return store.read_snapshot(path)

    @app.post("/api/actions")
    def handle_selection(body: CreateRequest):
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

    return app


app = create_app(Path(os.environ.get("TODO_DB_PATH", DEFAULT_DB)))
