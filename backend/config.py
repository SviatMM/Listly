"""Server-only runtime configuration. Keys stay in backend/.env and never reach the client."""
from dataclasses import dataclass, replace
import json
import math
import os
from pathlib import Path
import secrets
from threading import Lock
from typing import Literal, Mapping
from urllib.parse import urlparse

from .schemas import clean_instructions

ActionMode = Literal["mock", "live"]
PermissionMode = Literal["limited", "standard", "full"]
SpeechLanguage = Literal["auto", "uk", "en"]

DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1"
DEFAULT_MODEL_TIMEOUT_SECONDS = 12.0
DEFAULT_STT_TIMEOUT_SECONDS = 25.0
VALID_PERMISSION_MODES = frozenset({"limited", "standard", "full"})
VALID_SPEECH_LANGUAGES = frozenset({"auto", "uk", "en"})
MANAGED_ENV_KEYS = (
    "ACTION_MODE",
    "AI_PERMISSIONS",
    "MODEL_API_KEY",
    "STT_API_KEY",
    "MODEL_NAME",
    "STT_MODEL",
    "SPEECH_LANGUAGE",
    "TITLE_INSTRUCTIONS_JSON",
)
_NEEDS_QUOTES_CHARS = frozenset({" ", "\t", "#", '"', "'", "\\", "$"})


def _unescape_double_quoted(raw: str) -> str:
    """Symmetrically unescape \\\\ and \\\" written by write_env_file."""
    out: list[str] = []
    i = 0
    n = len(raw)
    while i < n:
        ch = raw[i]
        if ch == "\\" and i + 1 < n and raw[i + 1] in ("\\", '"'):
            out.append(raw[i + 1])
            i += 2
            continue
        out.append(ch)
        i += 1
    return "".join(out)


def load_env_file(path: Path) -> dict[str, str]:
    """Parse simple KEY=VALUE lines from a local backend/.env file without side effects."""
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        if line.startswith("export ") and "=" in line[7:]:
            line = line[7:].strip()
        key, _, raw_value = line.partition("=")
        key = key.strip()
        if not key:
            continue
        value = raw_value.strip()
        if len(value) >= 2 and value[0] == '"' and value[-1] == '"':
            value = _unescape_double_quoted(value[1:-1])
        elif len(value) >= 2 and value[0] == "'" and value[-1] == "'":
            value = value[1:-1]
        values[key] = value
    return values


def write_env_file(path: Path, updates: Mapping[str, str | None]) -> None:
    """Atomically write server-only KEY=VALUE updates to path with owner-only 0600 permissions."""
    for key, value in updates.items():
        if not key or any(ch in key for ch in ("\r", "\n", "\x00", "=")):
            raise ValueError("Invalid configuration key.")
        if value is not None and any(ch in value for ch in ("\r", "\n", "\x00")):
            raise ValueError("Invalid configuration value.")

    existing = load_env_file(path)
    merged: dict[str, str] = dict(existing)
    for key, value in updates.items():
        if value is None or value == "":
            merged.pop(key, None)
        else:
            merged[key] = value

    ordered_keys = [k for k in MANAGED_ENV_KEYS if k in merged] + [
        k for k in sorted(merged) if k not in MANAGED_ENV_KEYS
    ]
    lines = ["# Local server-only settings managed by Listly. Never commit this file."]
    for key in ordered_keys:
        val = merged[key]
        needs_quotes = any(ch in _NEEDS_QUOTES_CHARS for ch in val) or val != val.strip()
        if needs_quotes:
            escaped = val.replace("\\", "\\\\").replace('"', '\\"')
            lines.append(f'{key}="{escaped}"')
        else:
            lines.append(f"{key}={val}")
    payload = ("\n".join(lines) + "\n").encode("utf-8")

    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.parent / f".{path.name}.{secrets.token_hex(6)}.tmp"
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
    if hasattr(os, "O_NOFOLLOW"):
        flags |= os.O_NOFOLLOW
    fd = os.open(tmp_path, flags, 0o600)
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "wb") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_path, path)
        os.chmod(path, 0o600)
    except Exception:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def _parse_timeout(raw: str | None, default: float, name: str) -> float:
    if raw is None or not raw.strip():
        return default
    try:
        value = float(raw.strip())
    except ValueError as exc:
        raise ValueError(f"{name} must be a positive number.") from exc
    if not math.isfinite(value) or value <= 0 or value > 120:
        raise ValueError(f"{name} must be between 0 and 120 seconds.")
    return value


def _clean_optional(raw: str | None) -> str | None:
    if raw is None:
        return None
    cleaned = raw.strip()
    return cleaned or None


def _parse_speech_language(raw: str | None) -> SpeechLanguage:
    if raw is None or not raw.strip():
        return "auto"
    cleaned = raw.strip().lower()
    if cleaned not in VALID_SPEECH_LANGUAGES:
        raise ValueError("SPEECH_LANGUAGE must be 'auto', 'uk', or 'en'.")
    return cleaned  # type: ignore[return-value]


def _parse_permission_mode(raw: str | None) -> PermissionMode:
    if raw is None or not raw.strip():
        return "limited"
    cleaned = raw.strip().lower()
    if cleaned not in VALID_PERMISSION_MODES:
        raise ValueError("AI_PERMISSIONS must be 'limited', 'standard', or 'full'.")
    return cleaned  # type: ignore[return-value]


@dataclass(frozen=True)
class Settings:
    action_mode: ActionMode = "mock"
    ai_permissions: PermissionMode = "limited"
    model_api_key: str | None = None
    model_name: str | None = None
    stt_api_key: str | None = None
    stt_model: str | None = None
    speech_language: SpeechLanguage = "auto"
    instructions: str = ""
    openai_base_url: str = DEFAULT_OPENAI_BASE_URL
    model_timeout_seconds: float = DEFAULT_MODEL_TIMEOUT_SECONDS
    stt_timeout_seconds: float = DEFAULT_STT_TIMEOUT_SECONDS
    env_overrides: tuple[str, ...] = ()

    def public_status(self, storage_label: str = "backend/.env") -> dict:
        """Return strictly non-secret configuration metadata for the local UI."""
        has_model_key = bool(self.model_api_key)
        has_stt_key = bool(self.stt_api_key)
        return {
            "action_mode": self.action_mode,
            "ai_permissions": self.ai_permissions,
            "has_model_api_key": has_model_key,
            "has_stt_api_key": has_stt_key,
            "model_name": self.model_name,
            "stt_model": self.stt_model,
            "speech_language": self.speech_language,
            "instructions": self.instructions,
            "llm_ready": self.action_mode == "live" and has_model_key and bool(self.model_name),
            "stt_ready": self.action_mode == "live" and has_stt_key and bool(self.stt_model),
            "storage": storage_label,
            "env_overrides": list(self.env_overrides),
        }

    @classmethod
    def from_env(
        cls,
        environ: Mapping[str, str] | None = None,
        env_file: Path | None = None,
    ) -> "Settings":
        merged: dict[str, str] = {}
        if env_file is not None:
            merged.update(load_env_file(env_file))
        source = os.environ if environ is None else environ
        active_overrides: list[str] = []
        for k, v in source.items():
            if v.strip():
                merged[k] = v
                if k in MANAGED_ENV_KEYS:
                    active_overrides.append(k)

        raw_mode = (merged.get("ACTION_MODE") or "mock").strip().lower()
        if raw_mode not in ("mock", "live"):
            raise ValueError("ACTION_MODE must be 'mock' or 'live'.")

        model_key = _clean_optional(merged.get("MODEL_API_KEY"))
        stt_key = _clean_optional(merged.get("STT_API_KEY")) or model_key
        base_url = (_clean_optional(merged.get("OPENAI_BASE_URL")) or DEFAULT_OPENAI_BASE_URL).rstrip("/")
        parsed = urlparse(base_url)
        valid_https = parsed.scheme == "https" and bool(parsed.hostname)
        valid_local = parsed.scheme == "http" and parsed.hostname in ("127.0.0.1", "localhost")
        if (
            not (valid_https or valid_local)
            or parsed.username
            or parsed.password
            or parsed.query
            or parsed.fragment
        ):
            raise ValueError("OPENAI_BASE_URL must use https:// (or localhost for local testing).")

        # JSON keeps even multiline preferences inside one quoted .env value.
        try:
            instructions = json.loads(merged.get("TITLE_INSTRUCTIONS_JSON") or '""')
            if not isinstance(instructions, str):
                raise ValueError
            instructions = clean_instructions(instructions)
        except ValueError:
            raise ValueError("Invalid TITLE_INSTRUCTIONS_JSON.") from None

        ordered_overrides = tuple(k for k in MANAGED_ENV_KEYS if k in active_overrides)
        return cls(
            action_mode=raw_mode,  # type: ignore[arg-type]
            ai_permissions=_parse_permission_mode(merged.get("AI_PERMISSIONS")),
            model_api_key=model_key,
            model_name=_clean_optional(merged.get("MODEL_NAME")),
            stt_api_key=stt_key,
            stt_model=_clean_optional(merged.get("STT_MODEL")),
            instructions=instructions,
            speech_language=_parse_speech_language(merged.get("SPEECH_LANGUAGE")),
            openai_base_url=base_url,
            model_timeout_seconds=_parse_timeout(
                merged.get("MODEL_TIMEOUT_SECONDS"),
                DEFAULT_MODEL_TIMEOUT_SECONDS,
                "MODEL_TIMEOUT_SECONDS",
            ),
            stt_timeout_seconds=_parse_timeout(
                merged.get("STT_TIMEOUT_SECONDS"),
                DEFAULT_STT_TIMEOUT_SECONDS,
                "STT_TIMEOUT_SECONDS",
            ),
            env_overrides=ordered_overrides,
        )


class RuntimeSettings:
    """Thread-safe server-side runtime settings holder with atomic 0600 file persistence."""

    def __init__(self, initial: Settings, env_file: Path | None = None):
        self._lock = Lock()
        self._current = initial
        self._env_file = env_file
        self._storage_label = "backend/.env" if env_file is not None else "memory"

    def snapshot(self) -> Settings:
        with self._lock:
            return self._current

    def public_status(self) -> dict:
        with self._lock:
            return self._current.public_status(storage_label=self._storage_label)

    def update(
        self,
        *,
        action_mode: ActionMode | None = None,
        ai_permissions: PermissionMode | None = None,
        api_key: str | None = None,
        clear_api_key: bool = False,
        update_model_name: bool = False,
        model_name: str | None = None,
        update_stt_model: bool = False,
        stt_model: str | None = None,
        speech_language: SpeechLanguage | None = None,
        instructions: str | None = None,
    ) -> dict:
        with self._lock:
            cur = self._current
            next_mode = action_mode if action_mode is not None else cur.action_mode
            next_permissions = ai_permissions if ai_permissions is not None else cur.ai_permissions
            if clear_api_key:
                next_model_key = None
                next_stt_key = None
            elif api_key is not None:
                next_model_key = api_key
                next_stt_key = api_key
            else:
                next_model_key = cur.model_api_key
                next_stt_key = cur.stt_api_key

            next_model_name = model_name if update_model_name else cur.model_name
            next_stt_model = stt_model if update_stt_model else cur.stt_model
            next_lang = speech_language if speech_language is not None else cur.speech_language

            candidate = replace(
                cur,
                action_mode=next_mode,
                ai_permissions=next_permissions,
                model_api_key=next_model_key,
                stt_api_key=next_stt_key,
                model_name=next_model_name,
                stt_model=next_stt_model,
                speech_language=next_lang,
                instructions=cur.instructions if instructions is None else clean_instructions(instructions),
            )

            if self._env_file is not None:
                # Persist only keys explicitly changed in this request so process-env-only
                # values are not unintentionally written to disk on unrelated updates.
                updates: dict[str, str | None] = {}
                if action_mode is not None:
                    updates["ACTION_MODE"] = candidate.action_mode
                if ai_permissions is not None:
                    updates["AI_PERMISSIONS"] = candidate.ai_permissions
                if update_model_name:
                    updates["MODEL_NAME"] = candidate.model_name
                if update_stt_model:
                    updates["STT_MODEL"] = candidate.stt_model
                if instructions is not None:
                    updates["TITLE_INSTRUCTIONS_JSON"] = json.dumps(candidate.instructions) if candidate.instructions else None
                if speech_language is not None:
                    updates["SPEECH_LANGUAGE"] = candidate.speech_language
                if clear_api_key:
                    updates["MODEL_API_KEY"] = None
                    updates["STT_API_KEY"] = None
                elif api_key is not None:
                    updates["MODEL_API_KEY"] = api_key
                    updates["STT_API_KEY"] = None
                if updates:
                    write_env_file(self._env_file, updates)

            self._current = candidate
            return self._current.public_status(storage_label=self._storage_label)
