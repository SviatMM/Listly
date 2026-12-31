"""Server-only runtime configuration. Keys stay in backend/.env and never reach the client."""
from dataclasses import dataclass
import os
from pathlib import Path
from typing import Literal, Mapping
from urllib.parse import urlparse

ActionMode = Literal["mock", "live"]

DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1"
DEFAULT_MODEL_TIMEOUT_SECONDS = 12.0
DEFAULT_STT_TIMEOUT_SECONDS = 25.0


def load_env_file(path: Path) -> dict[str, str]:
    """Parse simple KEY=VALUE lines from a local backend/.env file without side effects."""
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, raw_value = line.partition("=")
        key = key.strip()
        if not key:
            continue
        value = raw_value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
            value = value[1:-1]
        values[key] = value
    return values


def _parse_timeout(raw: str | None, default: float, name: str) -> float:
    if raw is None or not raw.strip():
        return default
    try:
        value = float(raw.strip())
    except ValueError as exc:
        raise ValueError(f"{name} must be a positive number.") from exc
    if value <= 0 or value > 120:
        raise ValueError(f"{name} must be between 0 and 120 seconds.")
    return value


def _clean_optional(raw: str | None) -> str | None:
    if raw is None:
        return None
    cleaned = raw.strip()
    return cleaned or None


@dataclass(frozen=True)
class Settings:
    action_mode: ActionMode = "mock"
    model_api_key: str | None = None
    model_name: str | None = None
    stt_api_key: str | None = None
    stt_model: str | None = None
    openai_base_url: str = DEFAULT_OPENAI_BASE_URL
    model_timeout_seconds: float = DEFAULT_MODEL_TIMEOUT_SECONDS
    stt_timeout_seconds: float = DEFAULT_STT_TIMEOUT_SECONDS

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
        merged.update({k: v for k, v in source.items()})

        raw_mode = (merged.get("ACTION_MODE") or "mock").strip().lower()
        if raw_mode not in ("mock", "live"):
            raise ValueError("ACTION_MODE must be 'mock' or 'live'.")

        model_key = _clean_optional(merged.get("MODEL_API_KEY"))
        stt_key = _clean_optional(merged.get("STT_API_KEY")) or model_key
        base_url = (_clean_optional(merged.get("OPENAI_BASE_URL")) or DEFAULT_OPENAI_BASE_URL).rstrip("/")
        parsed = urlparse(base_url)
        valid_https = parsed.scheme == "https" and bool(parsed.hostname)
        valid_local = parsed.scheme == "http" and parsed.hostname in ("127.0.0.1", "localhost")
        if not (valid_https or valid_local) or parsed.username or parsed.password:
            raise ValueError("OPENAI_BASE_URL must use https:// (or localhost for local testing).")

        return cls(
            action_mode=raw_mode,  # type: ignore[arg-type]
            model_api_key=model_key,
            model_name=_clean_optional(merged.get("MODEL_NAME")),
            stt_api_key=stt_key,
            stt_model=_clean_optional(merged.get("STT_MODEL")),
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
        )
