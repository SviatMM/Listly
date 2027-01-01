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
from .attachments import read_file_body, suggest_task
from .audio import read_bounded_audio_request
from .commands import ProposeFn, handle_command
from .config import RuntimeSettings, Settings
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
    ConfirmationRequest,
    CreateListRequest,
    CreateRequest,
    MAX_COMMAND_LENGTH,
    SelectionRequest,
    SettingsUpdateRequest,
    _FORBIDDEN_CMD_CHARS,
    _has_surrogate,
)

DEFAULT_DB = Path(__file__).resolve().parents[1] / "data" / "todos.sqlite3"
NO_STORE_HEADERS = {"Cache-Control": "no-store"}


def error(status: int, code: str, message: str, headers: dict[str, str] | None = None) -> JSONResponse:
    return JSONResponse(status_code=status, content={"code": code, "message": message}, headers=headers)


def _check_local_origin(request: Request) -> None:
    """Block cross-site browser requests on local mutations, uploads and settings."""
    fetch_site = (request.headers.get("sec-fetch-site") or "").strip().lower()
    if fetch_site == "cross-site":
        raise ActionError(403, "forbidden_origin", "Cross-site requests are not allowed.")
    origin = (request.headers.get("origin") or "").strip()
    if not origin:
        return
    parsed = urlparse(origin)
    if parsed.scheme not in ("http", "https") or (parsed.hostname or "").lower() not in ("127.0.0.1", "localhost", "::1"):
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
    env_file: Path | None = None,
) -> FastAPI:
    runtime = RuntimeSettings(settings or Settings(), env_file=env_file)
    actions = Actions(path)

    def resolve_command_provider(cfg: Settings) -> CommandProvider | ProposeFn | None:
        if propose_fn is not None:
            return propose_fn
        if cfg.action_mode == "live":
            return OpenAICommandProvider(
                api_key=cfg.model_api_key,
                model=cfg.model_name,
                base_url=cfg.openai_base_url,
                timeout_seconds=cfg.model_timeout_seconds,
            )
        return None

    def resolve_transcriber(cfg: Settings) -> Transcriber:
        if transcriber is not None:
            return transcriber
        if cfg.action_mode == "live":
            return OpenAITranscriber(
                api_key=cfg.stt_api_key,
                model=cfg.stt_model,
                base_url=cfg.openai_base_url,
                timeout_seconds=cfg.stt_timeout_seconds,
            )
        return UnavailableTranscriber()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        store.initialize(path)
        yield

    app = FastAPI(title="Voice To-Do Assistant", version="0.5.1", lifespan=lifespan)

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request: Request, exc: RequestValidationError):
        if request.url.path == "/api/commands":
            return error(422, "invalid_request", "Enter one command (up to 500 characters) and a valid list.")
        if request.url.path == "/api/confirmations":
            return error(422, "invalid_request", "Invalid confirmation. Request a new preview.")
        if request.url.path == "/api/lists":
            return error(422, "invalid_request", "Enter a single-line list name (up to 80 characters).")
        if request.url.path == "/api/settings":
            return error(
                422,
                "invalid_request",
                "Check the permissions, models, language, key format and instructions (up to 500 characters).",
                headers=NO_STORE_HEADERS,
            )
        return error(422, "invalid_request", "Check the task fields, list and version.")

    @app.exception_handler(sqlite3.Error)
    async def storage_error(request: Request, exc: sqlite3.Error):
        return error(500, "storage_error", "Could not access local tasks.")

    @app.exception_handler(ActionError)
    async def action_error(request: Request, exc: ActionError):
        hdrs = NO_STORE_HEADERS if request.url.path in ("/api/settings", "/api/commands/attachments") else None
        return error(exc.status, exc.code, str(exc), headers=hdrs)

    @app.exception_handler(Exception)
    async def unexpected_error(request: Request, exc: Exception):
        return error(500, "internal_error", "Could not complete the request.")

    @app.get("/api/tasks")
    def tasks():
        cfg = runtime.snapshot()
        return store.read_snapshot(path, mode=cfg.action_mode)

    @app.post("/api/lists")
    def create_list(body: CreateListRequest, request: Request):
        _check_local_origin(request)
        created = store.create_list(path, body.name)
        if created is None:
            raise ActionError(409, "conflict", "A list with this name already exists.")
        return JSONResponse(content=created, headers=NO_STORE_HEADERS)

    @app.get("/api/settings")
    def get_settings(request: Request):
        _check_local_origin(request)
        return JSONResponse(content=runtime.public_status(), headers=NO_STORE_HEADERS)

    @app.put("/api/settings")
    def update_settings(body: SettingsUpdateRequest, request: Request):
        _check_local_origin(request)
        fields = body.model_fields_set
        try:
            status = runtime.update(
                action_mode=body.action_mode if "action_mode" in fields else None,
                ai_permissions=body.ai_permissions if "ai_permissions" in fields else None,
                api_key=body.api_key if "api_key" in fields else None,
                clear_api_key=body.clear_api_key,
                update_model_name="model_name" in fields,
                model_name=body.model_name,
                update_stt_model="stt_model" in fields,
                stt_model=body.stt_model,
                instructions=body.instructions if "instructions" in fields else None,
                speech_language=body.speech_language if "speech_language" in fields else None,
            )
        except OSError:
            raise ActionError(500, "settings_error", "Could not save local settings.") from None
        except ValueError:
            raise ActionError(422, "invalid_request", "Invalid settings value.") from None
        return JSONResponse(content=status, headers=NO_STORE_HEADERS)

    @app.post("/api/commands")
    def commands(body: CommandRequest, request: Request):
        _check_local_origin(request)
        cfg = runtime.snapshot()
        return handle_command(
            body,
            actions,
            resolve_command_provider(cfg),
            mode=cfg.action_mode,
            instructions=cfg.instructions,
            permissions=cfg.ai_permissions,
        )

    @app.post("/api/commands/attachments")
    async def attached_command(request: Request):
        _check_local_origin(request)
        cfg = runtime.snapshot()
        if cfg.action_mode != "live":
            raise ActionError(409, "demo", "Demo cannot read files. No files sent to OpenAI.")
        provider = resolve_command_provider(cfg)
        if not isinstance(provider, OpenAICommandProvider):
            raise ActionError(503, "unavailable", "Choose a supported OpenAI model in Settings → AI.")
        raw = await read_file_body(request)
        result = await asyncio.to_thread(suggest_task, raw, path, provider, cfg.instructions)
        return JSONResponse(content=result, headers=NO_STORE_HEADERS)

    @app.post("/api/transcribe")
    async def transcribe(request: Request):
        _check_local_origin(request)
        cfg = runtime.snapshot()
        stt_provider = resolve_transcriber(cfg)
        upload = await read_bounded_audio_request(request)
        language = upload.language or (None if cfg.speech_language == "auto" else cfg.speech_language)
        try:
            raw_text = await asyncio.to_thread(
                stt_provider.transcribe,
                upload.data,
                upload.content_type,
                upload.filename,
                language,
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

    @app.post("/api/actions")
    def execute_action(body: CreateRequest | SelectionRequest, request: Request):
        _check_local_origin(request)
        return actions.execute(body)

    @app.post("/api/confirmations")
    def confirm_action(body: ConfirmationRequest, request: Request):
        _check_local_origin(request)
        return actions.confirm(body)

    return app
