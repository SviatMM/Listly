import sqlite3
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from . import store
from .actions import ActionError, Actions
from .commands import ProposeFn, handle_command
from .schemas import CommandRequest

DEFAULT_DB = Path(__file__).resolve().parents[1] / "data" / "todos.sqlite3"


def error(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(status_code=status, content={"code": code, "message": message})


def create_app(path: Path, propose_fn: ProposeFn | None = None) -> FastAPI:
    actions = Actions(path)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        store.initialize(path)
        yield

    app = FastAPI(title="Voice To-Do Assistant", version="0.3.0", lifespan=lifespan)

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request: Request, exc: RequestValidationError):
        if request.url.path == "/api/commands":
            return error(422, "invalid_request", "Enter one command (up to 500 characters) and a valid list.")
        if request.url.path == "/api/confirmations":
            return error(422, "invalid_request", "Invalid confirmation. Request a new preview.")
        return error(422, "invalid_request", "Check the task fields, list and version.")

    @app.exception_handler(sqlite3.Error)
    async def storage_error(request: Request, exc: sqlite3.Error):
        return error(500, "storage_error", "Could not access local tasks.")

    @app.exception_handler(ActionError)
    async def action_error(request: Request, exc: ActionError):
        return error(exc.status, exc.code, str(exc))

    @app.exception_handler(Exception)
    async def unexpected_error(request: Request, exc: Exception):
        return error(500, "internal_error", "Could not complete the request.")

    @app.get("/api/tasks")
    def tasks():
        return store.read_snapshot(path)

    @app.post("/api/commands")
    def commands(body: CommandRequest):
        return handle_command(body, actions, propose_fn)

    app.post("/api/actions")(actions.execute)
    app.post("/api/confirmations")(actions.confirm)
    return app
