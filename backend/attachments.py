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
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from . import store
from .actions import ActionError
from .commands import BULK_COMMAND, CREATE_PREFIX, NATURAL_VERBS, _has_schedule_cue, _word_tokens
from .providers import OpenAICommandProvider, ProviderResponseError
from .schemas import CommandRequest, CreateProposal

MAX_FILE = 5 * 1024 * 1024
MAX_BODY = 3 * ((MAX_FILE + 2) // 3 * 4) + 32 * 1024  # base64 plus JSON metadata
MAX_TEXT = 24_000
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


class Upload(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    name: str = Field(min_length=1, max_length=180)
    mime: str = Field(max_length=128)
    data: str = Field(min_length=1, max_length=(MAX_FILE + 2) // 3 * 4)


class FileCommand(CommandRequest):
    files: list[Upload] = Field(min_length=1, max_length=3)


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
        if len(entries) > 256 or sum(x.file_size for x in entries) > 12 * 1024 * 1024:
            raise invalid("Document too large when unpacked.")
        names = set(doc.namelist())
        if len(names) != len(entries) or not {"[Content_Types].xml", "word/document.xml"} <= names:
            raise invalid()
        total = 0
        for item in entries:
            name = item.filename
            if (item.flag_bits & 1 or item.compress_type not in (ZIP_STORED, ZIP_DEFLATED)
                    or ".." in name.split("/") or "\\" in name or name.startswith("/")
                    or name.lower().endswith((".bin", ".exe")) or "embeddings/" in name):
                raise invalid()
            if not name.endswith((".xml", ".rels")):
                continue
            xml = doc.read(item)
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


def suggest_task(raw: bytearray, path: Path, provider: OpenAICommandProvider, preferences: str) -> dict:
    try:
        body = FileCommand.model_validate_json(raw)
    except ValidationError:
        raise invalid("Send one command and up to three files of 5 MiB each.") from None
    if not store.list_exists(path, body.list_id):
        raise ActionError(404, "not_found", "The selected list does not exist.")
    clarify = {"kind": "clarify", "candidates": []}
    # No selection, change, deletion, links, implicit deadlines or batches from attachments.
    tail = CREATE_PREFIX.sub("", body.text).strip()
    if (body.local_date or not tail or tail == body.text
            or re.search(r"[#№;\r\n]|://|\b(tasks|todos|задачі|завданнями|усі|всі|each|multiple)\b", tail, re.I)
            or _has_schedule_cue(tail) or BULK_COMMAND.search(body.text)
            or any(word in NATURAL_VERBS for word in _word_tokens(tail))):
        return clarify
    check_sensitive((body.text + "\n" + preferences).encode())
    reply = provider.suggest_from_files(body.text, verified_parts(body.files), preferences)
    if reply is None:
        return clarify
    try:
        result = json.loads(reply)
        if not isinstance(result, dict) or result.keys() != {"kind", "title"}:
            raise ValueError()
        if result["kind"] == "clarify" and result["title"] is None:
            return clarify
        if result["kind"] != "draft":
            raise ValueError()
        title = CreateProposal(action="create_todo", title=result["title"]).title
        words = _word_tokens(title)
        if (not words or len(title.splitlines()) != 1 or re.search(r"[#№;]|://", title) or SENSITIVE.search(title.encode())
                or BULK_COMMAND.search(title) or NATURAL_VERBS.get(words[0]) in ("complete_todo", "delete_todo")):
            raise ValueError()
    except (ValueError, RecursionError):
        raise ProviderResponseError("Invalid file suggestion. No task was created.") from None
    return {"kind": "draft", "list_id": body.list_id, "title": title}
