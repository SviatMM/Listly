"""Bounded, one-shot input for a review-only task title. No filesystem or action executor."""
import base64
from io import BytesIO
import json
from pathlib import Path
import re
from xml.etree import ElementTree
from zipfile import BadZipFile, ZipFile, ZIP_DEFLATED, ZIP_STORED
import zlib

from fastapi import Request
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from . import store
from .actions import ActionError
from .commands import (
    BULK_COMMAND,
    MUTATION_IMPERATIVES,
    PERMISSION_CHANGE_COMMAND,
    has_compound_action,
    is_negated_command,
    is_status_question,
    leading_intent,
    validate_task_draft,
    word_tokens,
)
from .demo_schedule import has_relative_time_cue, has_schedule_cue
from .providers import OpenAICommandProvider, ProviderResponseError
from .schemas import (
    ClarifyContext,
    MAX_COMMAND_LENGTH,
    MAX_LOCAL_TIMEZONE_LENGTH,
    _FORBIDDEN_CMD_CHARS,
    _has_surrogate,
    check_local_date,
    check_local_timezone,
)

MAX_FILE = 5 * 1024 * 1024
MAX_BODY = 3 * ((MAX_FILE + 2) // 3 * 4) + 32 * 1024  # base64 plus JSON metadata
MAX_TEXT = 24_000
MAX_DOCX_UNPACKED = 12 * 1024 * 1024
DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
MIME = {
    "jpg": "image/jpeg", "jpeg": "image/jpeg", "png": "image/png", "webp": "image/webp",
    "pdf": "application/pdf", "docx": DOCX, "txt": "text/plain", "md": "text/markdown",
    "json": "application/json",
}
SENSITIVE = re.compile(
    rb"-----BEGIN [A-Z ]*PRIVATE KEY|sk-[a-z0-9_-]{16,}|gh[pousr]_[a-z0-9]{20,}|"
    rb"(?:api[_-]?key|password|access[_-]?token|secret|authorization)[\"']?\s*[:=]\s*\S", re.I,
)
_MULTI_TASK_REQUEST = re.compile(
    r"(?<!\w)("
    r"(?:create|add|make|draft|extract|list|generate)\s+(?:all|every|each|multiple|several|\d+)\s+(?:tasks|todos|items)"
    r"|(?:all|multiple|several)\s+(?:tasks|todos|items)"
    r"|each\s+(?:task|todo|item)"
    r"|(?:створи|створити|додай|додати|зроби|зробити|витягни|випиши)\s+(?:всі|усі|кілька|декілька|\d+)\s+(?:задач\w*|завдан\w*|таск\w*)"
    r"|(?:всі|усі|кілька|декілька)\s+(?:задач[іи]?|завдан(?:ня|ь|нями)|таск[иів]?)"
    r")(?!\w)",
    re.I,
)


class Upload(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    name: str = Field(min_length=1, max_length=180)
    mime: str = Field(max_length=128)
    data: str = Field(min_length=1, max_length=(MAX_FILE + 2) // 3 * 4)


class FileCommand(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    text: str = Field("", max_length=MAX_COMMAND_LENGTH)
    list_id: int = Field(gt=0, le=2**63 - 1)
    local_date: str | None = Field(None, pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")
    local_time: str | None = Field(None, pattern=r"^([01][0-9]|2[0-3]):[0-5][0-9]$")
    local_timezone: str | None = Field(None, max_length=MAX_LOCAL_TIMEZONE_LENGTH)
    clarify_context: ClarifyContext | None = None
    files: list[Upload] = Field(min_length=1, max_length=3)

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
        return value.strip()


def invalid(message="Check the file format, size and contents."):
    return ActionError(422, "invalid_attachment", message)


async def read_file_body(request: Request) -> bytearray:
    if request.headers.get("content-type", "").split(";")[0].strip().lower() != "application/json":
        raise invalid()
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > MAX_BODY:
            raise ActionError(413, "payload_too_large", "Use up to three files of 5 MiB each.")
        data.extend(chunk)
    return data


def check_sensitive(data: bytes):
    if SENSITIVE.search(data):
        raise invalid("Possible credentials detected. Remove sensitive data before sending.")


def docx_length(data: bytes) -> int:
    # Never extract paths or load external relationships. Reject oversized or active packages.
    if not data.startswith(b"PK\x03\x04"):
        raise invalid()
    with ZipFile(BytesIO(data)) as doc:
        entries = doc.infolist()
        if len(entries) > 256 or sum(x.file_size for x in entries) > MAX_DOCX_UNPACKED:
            raise invalid("Document too large when unpacked.")
        names = set(doc.namelist())
        if len(names) != len(entries) or not {"[Content_Types].xml", "word/document.xml"} <= names:
            raise invalid()
        total = 0
        unpacked = 0
        for item in entries:
            name = item.filename
            if (item.flag_bits & 1 or item.compress_type not in (ZIP_STORED, ZIP_DEFLATED)
                    or ".." in name.split("/") or "\\" in name or name.startswith("/")
                    or name.lower().endswith((".bin", ".exe")) or "embeddings/" in name):
                raise invalid()
            if not name.endswith((".xml", ".rels")):
                continue
            remaining = MAX_DOCX_UNPACKED - unpacked
            with doc.open(item) as member:
                xml = member.read(remaining + 1)
            if len(xml) > remaining:
                raise invalid("Document too large when unpacked.")
            unpacked += len(xml)
            check_sensitive(xml)
            if re.search(rb'<!DOCTYPE|<!ENTITY|TargetMode\s*=\s*["\x27]External|macroEnabled', xml, re.I):
                raise invalid()
            if name == "[Content_Types].xml" and b"wordprocessingml.document.main+xml" not in xml:
                raise invalid()
            if name.startswith("word/"):
                root = ElementTree.fromstring(xml.decode("utf8"))
                if name == "word/document.xml" and not root.tag.endswith("}document"):
                    raise invalid()
                text = "".join(root.itertext())
                check_sensitive(text.encode())
                total += len(text)
        if not total:
            raise invalid()
        return total


def file_cost(ext: str, data: bytes) -> int:
    """Check signatures and bound text / document scope before building any provider input."""
    if not 0 < len(data) <= MAX_FILE:
        raise invalid()
    check_sensitive(data)
    if ext in ("md", "txt", "json"):
        if len(data) > 4 * MAX_TEXT:
            raise invalid("Use shorter text attachments.")
        text = data.decode("utf-8-sig")
        if not text.strip() or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", text):
            raise invalid()
        if ext == "json":
            json.loads(text)
        return len(text)
    if ext == "docx":
        return docx_length(data)
    if ext == "pdf":
        pages = re.findall(rb"/Type\s*/Page\b", data)
        trailer = re.search(rb"startxref\s+(\d{1,9})\s+%%EOF\s*$", data[-1024:])
        if (not re.match(rb"%PDF-[12]\.\d", data) or not data.rstrip().endswith(b"%%EOF")
                or not trailer or not data.startswith(b"xref", int(trailer[1]))
                or not re.search(rb"/Type\s*/Catalog\b", data) or not pages or len(pages) > 12
                or re.search(rb"/(JavaScript|JS|Launch|EmbeddedFile|Encrypt|OpenAction|ObjStm)\b", data)):
            raise invalid("Use a simple, unencrypted PDF with up to 12 readable pages.")
        return len(pages) * 2000
    valid = (
        ext == "png" and data.startswith(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")
        and b"IDAT" in data and data.endswith(b"IEND\xaeB\x60\x82")
        or ext in ("jpg", "jpeg") and data.startswith(b"\xff\xd8\xff")
        and b"\xff\xda" in data and data.endswith(b"\xff\xd9")
        or ext == "webp" and data.startswith(b"RIFF") and int.from_bytes(data[4:8], "little") == len(data) - 8
        and data[8:16] in (b"WEBPVP8 ", b"WEBPVP8L", b"WEBPVP8X") and b"ANIM" not in data
    )
    if not valid:
        raise invalid()
    return 0


def verified_parts(files: list[Upload]) -> list[dict]:
    parts = []
    budget = MAX_TEXT
    for i, file in enumerate(files, 1):
        ext = file.name.rpartition(".")[2].lower()
        mime = MIME.get(ext)
        if (not mime or "." not in file.name or file.name.startswith(".")
                or re.search(r"[/\\\x00-\x1f\u202a-\u202e]|(?:^|[._-])(?:secrets?|credentials?|passwords?|env)\b",
                             file.name, re.I)
                or file.mime not in ("", mime) and not (ext == "md" and file.mime in ("text/plain", "text/x-markdown"))):
            raise invalid("Choose an allowed, non-sensitive file type.")
        try:
            budget -= file_cost(ext, base64.b64decode(file.data, validate=True))
        except (ValueError, BadZipFile, RuntimeError, zlib.error, EOFError, ElementTree.ParseError):
            raise invalid() from None
        if budget < 0:
            raise invalid("Too much document content. Send fewer pages or shorter text.")
        url = f"data:{mime};base64,{file.data}"
        if mime.startswith("image/"):
            parts.append({"type": "input_image", "image_url": url, "detail": "low"})
        else:
            parts.append({"type": "input_file", "filename": f"attachment-{i}.{ext}", "file_data": url})
    return parts


def _is_blocked_text(
    text: str,
    local_date: str | None,
    *,
    local_time: str | None = None,
    raw_text: str | None = None,
    check_leading: bool = False,
) -> bool:
    """Reject destructive, bulk, multi-task, URL/ID, or undated schedule text before calling OpenAI."""
    if raw_text is not None and len(raw_text.splitlines()) > 1:
        return True
    if check_leading:
        leading, verb_idx = leading_intent(text)
        tokens = word_tokens(text)
        leading_verb = tokens[verb_idx] if verb_idx >= 0 else ""
        if leading in ("complete_todo", "delete_todo") and leading_verb in MUTATION_IMPERATIVES:
            return True
    return bool(
        is_negated_command(text)
        or is_status_question(text)
        or has_compound_action(text)
        or BULK_COMMAND.search(text)
        or PERMISSION_CHANGE_COMMAND.search(text)
        or _MULTI_TASK_REQUEST.search(text)
        or re.search(r"[#№;]|://", text)
        or (local_date is None and has_schedule_cue(text))
        or (local_time is None and has_relative_time_cue(text))
    )


def suggest_task(raw: bytearray, path: Path, provider: OpenAICommandProvider, preferences: str) -> dict:
    try:
        body = FileCommand.model_validate_json(raw)
    except ValidationError:
        raise invalid("Send up to three files of 5 MiB each with an optional short note.") from None
    if not store.list_exists(path, body.list_id):
        raise ActionError(404, "not_found", "The selected list does not exist.")
    clarify = {"kind": "clarify", "candidates": []}
    cleaned = " ".join(body.text.split())
    # Allow files/screenshots alone (empty text) or natural text+files; block destructive, bulk, or unsafe text.
    if cleaned and _is_blocked_text(
        cleaned, body.local_date, local_time=body.local_time, raw_text=body.text, check_leading=True
    ):
        return clarify
    clarify_ctx: dict[str, object] | None = None
    combined_source = cleaned
    if body.clarify_context is not None:
        prev = " ".join(body.clarify_context.previous_command.split())
        prior_fragments = (
            [" ".join(item.split()) for item in body.clarify_context.fragments if item.strip()]
            if body.clarify_context.fragments is not None
            else ([prev] if prev else [])
        )
        all_ctx_texts = ([prev] if prev else []) + [f for f in prior_fragments if f != prev]
        for frag in all_ctx_texts:
            if _is_blocked_text(frag, body.local_date, local_time=body.local_time, check_leading=True):
                return clarify
        clarify_ctx = {"previous_command": prev, "question": body.clarify_context.question}
        if body.clarify_context.fragments is not None:
            clarify_ctx["fragments"] = prior_fragments
        combined_source = " ".join([*all_ctx_texts, cleaned]).strip()
    sensitive_blob = cleaned + "\n" + preferences
    if clarify_ctx is not None:
        frag_blob = "\n".join(clarify_ctx.get("fragments", [])) if isinstance(clarify_ctx.get("fragments"), list) else ""
        sensitive_blob += "\n" + str(clarify_ctx["previous_command"]) + "\n" + frag_blob + "\n" + str(clarify_ctx["question"])
    check_sensitive(sensitive_blob.encode())
    parts = verified_parts(body.files)
    try:
        result = provider.suggest_from_files(
            cleaned, parts, preferences,
            local_date=body.local_date,
            local_time=body.local_time,
            local_timezone=body.local_timezone,
            clarify_context=clarify_ctx,
        )
        draft = validate_task_draft(
            result, body.list_id, body.local_date, combined_source,
            local_time=body.local_time,
            local_timezone=body.local_timezone,
            allow_external_date=True, reject_action_title=True,
        )
    except ProviderResponseError as exc:
        raise ProviderResponseError("Invalid file suggestion. No task was created.") from exc
    except ActionError as exc:
        if exc.code == "invalid_provider_response":
            raise ProviderResponseError("Invalid file suggestion. No task was created.") from exc
        raise
    if draft["kind"] == "draft" and SENSITIVE.search(draft["title"].encode()):
        raise ProviderResponseError("Invalid file suggestion. No task was created.")
    if draft["kind"] == "clarify" and "question" in draft and SENSITIVE.search(draft["question"].encode()):
        draft.pop("question", None)
    return draft
