from datetime import date
import re
from typing import Any, Literal, Self
import unicodedata
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

MAX_TITLE_LENGTH = 500
MAX_LIST_NAME_LENGTH = 80
MAX_DESCRIPTION_LENGTH = 4000
MAX_COMMAND_LENGTH = 500
MAX_CLARIFY_QUESTION = 160
MAX_CLARIFY_FRAGMENTS = 4
MAX_CLARIFY_TOTAL_CHARS = 1000
MAX_LOCAL_TIMEZONE_LENGTH = 64
MAX_TOKEN_LENGTH = 128
MAX_API_KEY_LENGTH = 256
MAX_MODEL_NAME_LENGTH = 128
MAX_INSTRUCTIONS = 500

_MODEL_NAME_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$")

# Reject C0 controls (except tab/newline handled per field), DEL, zero-width and bidi overrides.
_FORBIDDEN_TEXT_CHARS = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]")
_FORBIDDEN_CMD_CHARS = re.compile(r"[\x00-\x08\x0e-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]")


def _has_surrogate(value: str) -> bool:
    return any(0xD800 <= ord(ch) <= 0xDFFF for ch in value)


def check_local_date(value: str | None) -> str | None:
    if value is not None and date.fromisoformat(value) == date.max:
        raise ValueError("No following day.")
    return value


def check_local_timezone(value: str | None) -> str | None:
    if value is None:
        return None
    if _has_surrogate(value) or _FORBIDDEN_CMD_CHARS.search(value) or len(value.splitlines()) > 1:
        raise ValueError("Invalid local timezone.")
    cleaned = value.strip()
    if not cleaned or len(cleaned) > MAX_LOCAL_TIMEZONE_LENGTH:
        raise ValueError("Invalid local timezone.")
    try:
        ZoneInfo(cleaned)
    except (ZoneInfoNotFoundError, ValueError):
        raise ValueError("Invalid local timezone.") from None
    return cleaned


def clean_clarify_question(value: Any) -> str | None:
    """Validate a single-line plain-text clarification question (<= 160 chars)."""
    if not isinstance(value, str):
        return None
    if (
        _has_surrogate(value)
        or _FORBIDDEN_CMD_CHARS.search(value)
        or "\t" in value
        or len(value.splitlines()) != 1
    ):
        return None
    cleaned = " ".join(value.split()).strip()
    if (
        not cleaned
        or len(cleaned) > MAX_CLARIFY_QUESTION
        or not any(ch.isalnum() for ch in cleaned)
        or re.search(r"://|[<>]|[#№]\d", cleaned)
    ):
        return None
    return cleaned


class CreateProposal(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    action: Literal["create_todo"]
    title: str = Field(max_length=MAX_TITLE_LENGTH)

    @field_validator("title")
    @classmethod
    def validate_title(cls, value: str) -> str:
        if _has_surrogate(value) or _FORBIDDEN_TEXT_CHARS.search(value):
            raise ValueError("Enter a valid task title.")
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Enter a task title.")
        return cleaned


class CreateTodo(CreateProposal):
    description: str | None = Field(None, max_length=MAX_DESCRIPTION_LENGTH)
    due_date: str | None = Field(None, pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")
    due_time: str | None = Field(None, pattern=r"^([01][0-9]|2[0-3]):[0-5][0-9]$")

    @field_validator("description")
    @classmethod
    def validate_description(cls, value: str | None) -> str | None:
        if value is None:
            return None
        if _has_surrogate(value) or _FORBIDDEN_TEXT_CHARS.search(value):
            raise ValueError("Description contains unsupported control characters.")
        cleaned = value.strip()
        return cleaned or None

    @model_validator(mode="after")
    def validate_deadline(self) -> Self:
        if self.due_date:
            date.fromisoformat(self.due_date)
        elif self.due_time:
            raise ValueError("Choose a date before setting a time.")
        return self


class CreateListRequest(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    name: str = Field(max_length=MAX_LIST_NAME_LENGTH)

    @field_validator("name")
    @classmethod
    def validate_name(cls, value: str) -> str:
        if (
            _has_surrogate(value)
            or _FORBIDDEN_TEXT_CHARS.search(value)
            or any(ch in value for ch in ("\r", "\n", "\x85", "\u2028", "\u2029"))
        ):
            raise ValueError("Enter a valid list name.")
        cleaned = unicodedata.normalize("NFC", " ".join(value.split())).strip()
        if not cleaned or len(cleaned) > MAX_LIST_NAME_LENGTH:
            raise ValueError("Enter a list name.")
        return cleaned


class CreateRequest(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    list_id: int = Field(gt=0, le=2**63 - 1)
    proposal: CreateTodo


class TaskSelection(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    action: Literal["complete_todo", "delete_todo"]
    id: int = Field(gt=0, le=2**63 - 1)


class RecoverySelection(BaseModel):
    """Manual-only UI actions (reopen, restore, direct row trash); never exposed to LLM proposals."""

    model_config = ConfigDict(strict=True, extra="forbid")

    action: Literal["reopen_todo", "restore_todo", "trash_todo"]
    id: int = Field(gt=0, le=2**63 - 1)


class SelectionRequest(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    list_id: int = Field(gt=0, le=2**63 - 1)
    version: int = Field(gt=0, le=2**63 - 1)
    proposal: TaskSelection | RecoverySelection


class ConfirmationRequest(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    token: str = Field(min_length=1, max_length=MAX_TOKEN_LENGTH)
    accept: bool

    @field_validator("token")
    @classmethod
    def validate_token(cls, value: str) -> str:
        if _has_surrogate(value) or "\x00" in value:
            raise ValueError("Invalid confirmation token.")
        return value


class ClarifyContext(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    previous_command: str = Field(max_length=MAX_COMMAND_LENGTH)
    question: str = Field(min_length=1, max_length=MAX_CLARIFY_QUESTION)
    fragments: list[str] | None = Field(None, min_length=1, max_length=MAX_CLARIFY_FRAGMENTS)

    @field_validator("previous_command")
    @classmethod
    def validate_previous_command(cls, value: str) -> str:
        if _has_surrogate(value) or _FORBIDDEN_CMD_CHARS.search(value) or len(value.splitlines()) > 1:
            raise ValueError("Invalid prior command context.")
        return value.strip()

    @field_validator("fragments")
    @classmethod
    def validate_fragments(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        cleaned_list: list[str] = []
        total = 0
        for item in value:
            if (
                _has_surrogate(item)
                or _FORBIDDEN_CMD_CHARS.search(item)
                or len(item.splitlines()) > 1
                or len(item) > MAX_COMMAND_LENGTH
            ):
                raise ValueError("Invalid prior command context.")
            cleaned = item.strip()
            if not cleaned:
                raise ValueError("Invalid prior command context.")
            total += len(cleaned)
            if total > MAX_CLARIFY_TOTAL_CHARS:
                raise ValueError("Clarification context is too long.")
            cleaned_list.append(cleaned)
        return cleaned_list

    @field_validator("question")
    @classmethod
    def validate_question(cls, value: str) -> str:
        cleaned = clean_clarify_question(value)
        if cleaned is None:
            raise ValueError("Invalid clarification question.")
        return cleaned


class CommandRequest(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    text: str = Field(min_length=1, max_length=MAX_COMMAND_LENGTH)
    list_id: int = Field(gt=0, le=2**63 - 1)
    local_date: str | None = Field(None, pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")
    local_time: str | None = Field(None, pattern=r"^([01][0-9]|2[0-3]):[0-5][0-9]$")
    local_timezone: str | None = Field(None, max_length=MAX_LOCAL_TIMEZONE_LENGTH)
    clarify_context: ClarifyContext | None = None

    @field_validator("local_date")
    @classmethod
    def validate_local_date(cls, value: str | None) -> str | None:
        return check_local_date(value)

    @field_validator("local_timezone")
    @classmethod
    def validate_local_timezone(cls, value: str | None) -> str | None:
        return check_local_timezone(value)

    @field_validator("text")
    @classmethod
    def validate_text(cls, value: str) -> str:
        if _has_surrogate(value) or _FORBIDDEN_CMD_CHARS.search(value):
            raise ValueError("Command contains unsupported control characters.")
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Enter a command.")
        return cleaned


def clean_instructions(value: str) -> str:
    if (len(value) > MAX_INSTRUCTIONS or _has_surrogate(value) or _FORBIDDEN_TEXT_CHARS.search(value)
            or any(ch in value for ch in ("\x85", "\u2028", "\u2029"))):
        raise ValueError("Invalid task title instructions.")
    return value.replace("\r\n", "\n").replace("\r", "\n").strip()


class SettingsUpdateRequest(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    action_mode: Literal["mock", "live"] | None = None
    ai_permissions: Literal["limited", "standard", "full"] = "limited"
    api_key: str | None = Field(None, max_length=MAX_API_KEY_LENGTH)
    clear_api_key: bool = False
    model_name: str | None = Field(None, max_length=MAX_MODEL_NAME_LENGTH)
    stt_model: str | None = Field(None, max_length=MAX_MODEL_NAME_LENGTH)
    speech_language: Literal["auto", "uk", "en"] | None = None

    instructions: str = Field(default="", max_length=MAX_INSTRUCTIONS)

    @field_validator("instructions")
    @classmethod
    def validate_instructions(cls, value: str) -> str:
        return clean_instructions(value)

    @field_validator("api_key")
    @classmethod
    def validate_api_key(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Enter a non-empty API key or use clear_api_key.")
        if any(ord(ch) < 33 or ord(ch) > 126 for ch in cleaned):
            raise ValueError("API key contains unsupported whitespace or non-ASCII characters.")
        return cleaned

    @field_validator("model_name", "stt_model")
    @classmethod
    def validate_model_id(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            return None
        if not _MODEL_NAME_PATTERN.fullmatch(cleaned):
            raise ValueError("Enter a valid model ID.")
        return cleaned

    @model_validator(mode="after")
    def validate_key_intent(self) -> Self:
        if self.clear_api_key and self.api_key is not None:
            raise ValueError("Provide either api_key or clear_api_key, not both.")
        return self
