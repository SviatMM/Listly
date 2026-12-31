"""In-memory bounded audio upload parsing, MIME/magic-byte checks and WAV silence detection."""
from array import array
import asyncio
from dataclasses import dataclass
from email import policy
from email.parser import BytesParser
import math
import re
import struct
import sys

from fastapi import Request

from .actions import ActionError

MAX_AUDIO_BYTES = 5 * 1024 * 1024
MAX_MULTIPART_BYTES = MAX_AUDIO_BYTES + 64 * 1024
MAX_MULTIPART_PARTS = 8
MIN_AUDIO_BYTES = 32

LANGUAGE_PATTERN = re.compile(r"^[a-z]{2}(?:-[A-Z]{2})?$")
ALLOWED_LANGUAGES = frozenset({"uk", "en"})

# Allowed audio MIME types mapped to canonical extension and magic-byte verifier.
ALLOWED_MIME_EXTENSIONS: dict[str, str] = {
    "audio/webm": ".webm",
    "audio/ogg": ".ogg",
    "audio/wav": ".wav",
    "audio/x-wav": ".wav",
    "audio/wave": ".wav",
    "audio/mp4": ".m4a",
    "audio/m4a": ".m4a",
    "audio/x-m4a": ".m4a",
    "audio/mpeg": ".mp3",
    "audio/mp3": ".mp3",
    "audio/flac": ".flac",
}


@dataclass(frozen=True)
class AudioUpload:
    data: bytes
    content_type: str
    filename: str
    language: str | None = None


def normalize_mime(raw: str | None) -> str:
    if not raw:
        return ""
    return raw.split(";", 1)[0].strip().lower()


def verify_magic_bytes(mime: str, data: bytes) -> bool:
    """Confirm leading file bytes match the declared audio container format."""
    if len(data) < 12:
        return False
    if mime == "audio/webm":
        return data[:4] == b"\x1a\x45\xdf\xa3"
    if mime == "audio/ogg":
        return data[:4] == b"OggS"
    if mime in ("audio/wav", "audio/x-wav", "audio/wave"):
        return data[:4] == b"RIFF" and data[8:12] == b"WAVE"
    if mime in ("audio/mp4", "audio/m4a", "audio/x-m4a"):
        return data[4:8] == b"ftyp"
    if mime in ("audio/mpeg", "audio/mp3"):
        return data[:3] == b"ID3" or (data[0] == 0xFF and (data[1] & 0xE0) == 0xE0)
    if mime == "audio/flac":
        return data[:4] == b"fLaC"
    return False


def is_silent_pcm_wav(data: bytes) -> bool:
    """Return True when an uncompressed PCM WAV contains effectively silent samples."""
    if len(data) < 44 or data[:4] != b"RIFF" or data[8:12] != b"WAVE":
        return False
    offset = 12
    audio_format = None
    bits_per_sample = None
    pcm_bytes = b""
    while offset + 8 <= len(data):
        chunk_id = data[offset : offset + 4]
        chunk_size = struct.unpack_from("<I", data, offset + 4)[0]
        chunk_start = offset + 8
        chunk_end = min(len(data), chunk_start + chunk_size)
        if chunk_id == b"fmt " and chunk_end - chunk_start >= 16:
            audio_format = struct.unpack_from("<H", data, chunk_start)[0]
            bits_per_sample = struct.unpack_from("<H", data, chunk_start + 14)[0]
        elif chunk_id == b"data":
            pcm_bytes = data[chunk_start:chunk_end]
            break
        offset = chunk_start + chunk_size + (chunk_size % 2)

    if audio_format != 1 or bits_per_sample not in (8, 16):
        return False
    if not pcm_bytes:
        return True
    if bits_per_sample == 16:
        sample_count = len(pcm_bytes) // 2
        if sample_count == 0:
            return True
        samples = array("h")
        samples.frombytes(pcm_bytes[: sample_count * 2])
        if sys.byteorder != "little":
            samples.byteswap()
        step = max(1, sample_count // 32_000)
        sampled = samples[::step]
        rms = math.sqrt(sum(s * s for s in sampled) / len(sampled)) / 32768.0
        return rms < 0.002
    step = max(1, len(pcm_bytes) // 32_000)
    sampled_u8 = pcm_bytes[::step]
    rms = math.sqrt(sum((b - 128) * (b - 128) for b in sampled_u8) / len(sampled_u8)) / 128.0
    return rms < 0.005


def _parse_language(raw: str | None) -> str | None:
    if raw is None:
        return None
    cleaned = raw.strip()
    if not cleaned:
        return None
    if not LANGUAGE_PATTERN.fullmatch(cleaned):
        raise ActionError(422, "invalid_request", "Unsupported language tag.")
    base = cleaned.split("-", 1)[0]
    if base not in ALLOWED_LANGUAGES:
        raise ActionError(422, "invalid_request", "Unsupported language tag.")
    return base


def parse_multipart_audio(content_type: str, body: bytes) -> AudioUpload:
    """Parse bounded multipart/form-data strictly in memory and validate audio payload."""
    if "\r" in content_type or "\n" in content_type or not content_type.lower().startswith("multipart/form-data"):
        raise ActionError(422, "invalid_request", "Send audio as multipart/form-data.")
    if "boundary=" not in content_type.lower():
        raise ActionError(422, "invalid_request", "Missing multipart boundary.")
    boundary_match = re.search(r'(?:^|;\s*)boundary=(?:"([^"]+)"|([^;\s]+))', content_type, re.I)
    if not boundary_match:
        raise ActionError(422, "invalid_request", "Missing multipart boundary.")
    boundary_token = (boundary_match.group(1) or boundary_match.group(2) or "").strip()
    if not boundary_token or len(boundary_token) > 128:
        raise ActionError(422, "invalid_request", "Invalid multipart boundary.")
    try:
        boundary_marker = f"--{boundary_token}".encode("latin-1", errors="strict")
    except UnicodeEncodeError as exc:
        raise ActionError(422, "invalid_request", "Invalid Content-Type header.") from exc
    if body.count(boundary_marker) > MAX_MULTIPART_PARTS + 2:
        raise ActionError(422, "invalid_request", "Invalid multipart audio payload.")

    try:
        header = f"Content-Type: {content_type}\r\nMIME-Version: 1.0\r\n\r\n".encode("latin-1", errors="strict")
    except UnicodeEncodeError as exc:
        raise ActionError(422, "invalid_request", "Invalid Content-Type header.") from exc
    message = BytesParser(policy=policy.default).parsebytes(header + body)
    if not message.is_multipart():
        raise ActionError(422, "invalid_request", "Invalid multipart audio payload.")

    parts = message.get_payload()
    if not isinstance(parts, list) or len(parts) > MAX_MULTIPART_PARTS:
        raise ActionError(422, "invalid_request", "Invalid multipart audio payload.")

    audio_bytes: bytes | None = None
    audio_mime = ""
    language: str | None = None

    for part in parts:
        field_name = part.get_param("name", header="content-disposition")
        if field_name in ("audio", "file") and audio_bytes is None:
            payload = part.get_payload(decode=True)
            audio_bytes = payload if isinstance(payload, bytes) else b""
            audio_mime = normalize_mime(part.get_content_type())
        elif field_name == "language":
            payload = part.get_payload(decode=True)
            try:
                text = (payload or b"").decode("utf-8")
            except UnicodeDecodeError as exc:
                raise ActionError(422, "invalid_request", "Invalid language field.") from exc
            language = _parse_language(text)

    if audio_bytes is None:
        raise ActionError(422, "invalid_request", "Attach an audio clip in the 'audio' field.")
    if len(audio_bytes) == 0:
        raise ActionError(422, "no_speech", "No speech detected. Try again or type your command.")
    if len(audio_bytes) > MAX_AUDIO_BYTES:
        raise ActionError(413, "payload_too_large", "Audio clip is too large (max 5 MB).")

    ext = ALLOWED_MIME_EXTENSIONS.get(audio_mime)
    if not ext:
        raise ActionError(422, "invalid_request", "Unsupported audio format.")
    if len(audio_bytes) < MIN_AUDIO_BYTES or not verify_magic_bytes(audio_mime, audio_bytes):
        raise ActionError(422, "invalid_request", "Audio clip does not match the declared format.")
    if audio_mime in ("audio/wav", "audio/x-wav", "audio/wave") and is_silent_pcm_wav(audio_bytes):
        raise ActionError(422, "no_speech", "No speech detected. Try again or type your command.")

    return AudioUpload(
        data=audio_bytes,
        content_type=audio_mime,
        filename=f"recording{ext}",
        language=language,
    )


async def read_bounded_audio_request(request: Request) -> AudioUpload:
    """Stream request body in memory with hard byte limits before parsing."""
    raw_ct = request.headers.get("content-type", "")
    raw_len = request.headers.get("content-length")
    if raw_len is not None:
        try:
            declared = int(raw_len)
        except ValueError as exc:
            raise ActionError(422, "invalid_request", "Invalid Content-Length header.") from exc
        if declared < 0:
            raise ActionError(422, "invalid_request", "Invalid Content-Length header.")
        if declared > MAX_MULTIPART_BYTES:
            raise ActionError(413, "payload_too_large", "Audio clip is too large (max 5 MB).")

    chunks: list[bytes] = []
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > MAX_MULTIPART_BYTES:
            raise ActionError(413, "payload_too_large", "Audio clip is too large (max 5 MB).")
        chunks.append(chunk)

    return await asyncio.to_thread(parse_multipart_audio, raw_ct, b"".join(chunks))
