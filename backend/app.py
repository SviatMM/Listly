import asyncio
from contextlib import asynccontextmanager
from pathlib import Path
import sqlite3
from urllib.parse import urlparse

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from . import store
from .actions import ActionError, Actions
from .audio import read_bounded_audio_request
from .commands import ProposeFn, handle_command
from .config import Settings
from .providers import (
    CommandProvider,
    NoSpeechError,
    OpenAICommandProvider,
    OpenAITranscriber,
    ProviderResponseError,
    Transcriber,
    UnavailableTranscriber,
)
from .schemas import (
    CommandRequest,
    MAX_COMMAND_LENGTH,
    _FORBIDDEN_CMD_CHARS,
    _has_surrogate,
)

DEFAULT_DB = Path(__file__).resolve().parents[1] / "data" / "todos.sqlite3"


def error(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(status_code=status, content={"code": code, "message": message})


def _check_local_origin(request: Request) -> None:
    """Block cross-site browser requests (especially multipart CORS simple requests)."""
    fetch_site = (request.headers.get("sec-fetch-site") or "").strip().lower()
    if fetch_site == "cross-site":
        raise ActionError(403, "forbidden_origin", "Cross-site requests are not allowed.")
    origin = (request.headers.get("origin") or "").strip()
    if not origin:
        return
    parsed = urlparse(origin)
    if parsed.scheme not in ("http", "https") or parsed.hostname not in ("127.0.0.1", "localhost", "::1"):
        raise ActionError(403, "forbidden_origin", "Cross-site requests are not allowed.")


def _validate_transcript(raw_text: str) -> str:
    if not isinstance(raw_text, str):
        raise ProviderResponseError("Could not read transcription response.")
    if _has_surrogate(raw_text) or _FORBIDDEN_CMD_CHARS.search(raw_text):
        raise ProviderResponseError("Could not read transcription response.")
    cleaned = " ".join(raw_text.split()).strip()
    if not cleaned or not any(ch.isalnum() for ch in cleaned):
        raise NoSpeechError()
    if len(cleaned) > MAX_COMMAND_LENGTH:
        raise ActionError(
            422,
            "invalid_request",
            f"Spoken command is too long (max {MAX_COMMAND_LENGTH} characters). Try a shorter command.",
        )
    return cleaned


def create_app(
    path: Path,
    propose_fn: CommandProvider | ProposeFn | None = None,
    settings: Settings | None = None,
    transcriber: Transcriber | None = None,
) -> FastAPI:
    resolved_settings = settings or Settings()
    actions = Actions(path)

    command_provider: CommandProvider | ProposeFn | None = propose_fn
    if command_provider is None and resolved_settings.action_mode == "live":
        command_provider = OpenAICommandProvider(
            api_key=resolved_settings.model_api_key,
            model=resolved_settings.model_name,
            base_url=resolved_settings.openai_base_url,
            timeout_seconds=resolved_settings.model_timeout_seconds,
        )

    stt_provider: Transcriber
    if transcriber is not None:
        stt_provider = transcriber
    elif resolved_settings.action_mode == "live":
        stt_provider = OpenAITranscriber(
            api_key=resolved_settings.stt_api_key,
            model=resolved_settings.stt_model,
            base_url=resolved_settings.openai_base_url,
            timeout_seconds=resolved_settings.stt_timeout_seconds,
        )
    else:
        stt_provider = UnavailableTranscriber()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        store.initialize(path)
        yield

    app = FastAPI(title="Voice To-Do Assistant", version="0.3.1", lifespan=lifespan)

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
        return store.read_snapshot(path, mode=resolved_settings.action_mode)

    @app.post("/api/commands")
    def commands(body: CommandRequest, request: Request):
        _check_local_origin(request)
        return handle_command(
            body,
            actions,
            command_provider,
            mode=resolved_settings.action_mode,
        )

    @app.post("/api/transcribe")
    async def transcribe(request: Request):
        _check_local_origin(request)
        upload = await read_bounded_audio_request(request)
        try:
            raw_text = await asyncio.to_thread(
                stt_provider.transcribe,
                upload.data,
                upload.content_type,
                upload.filename,
                upload.language,
            )
        except ActionError:
            raise
        except TimeoutError:
            raise ActionError(
                504,
                "timeout",
                "Speech transcription timed out. Try again or type your command.",
            ) from None
        except Exception:
            raise ActionError(
                502,
                "provider_error",
                "Could not transcribe audio. Try again or type your command.",
            ) from None
        return {"text": _validate_transcript(raw_text)}

    app.post("/api/actions")(actions.execute)
    app.post("/api/confirmations")(actions.confirm)
    return app
