"""Authenticate an ephemeral recording, then return a draft transcript."""

import asyncio
import logging
import tempfile
import threading
from pathlib import Path
from uuid import NAMESPACE_URL, UUID, uuid5

import anyio
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel
from python_multipart import MultipartParser
from python_multipart.exceptions import FormParserError
from python_multipart.multipart import parse_options_header
from sqlalchemy.exc import SQLAlchemyError
from starlette.requests import ClientDisconnect

from app.ai_governance import ai_request_context
from app.domains.baby import budget, dictation_media, media
from app.domains.baby.dependencies import Database, User
from app.domains.baby.models import BabyMembership
from app.domains.baby.provider import (
    DAILY_LIMIT_CODE,
    BabyProvider,
    ProviderBusy,
    ProviderUnavailable,
)
from app.domains.baby.security import BabyRoute
from app.domains.workouts.budget import BudgetError

MAX_BYTES = budget.DICTATION_MAX_BYTES
MAX_SECONDS = budget.DICTATION_MAX_SECONDS
MAX_BODY_BYTES = MAX_BYTES + 16 * 1024
UPLOAD_SECONDS = 300
# Render runs one API worker. Share at most one low-priority media job and two provider calls on that instance.
_slot = threading.Lock()
_private_parser_log = logging.Logger("baby_dictation_multipart")
_private_parser_log.disabled = True
MESSAGES = {
    "ai_consent_required": "Enable AI processing in Baby settings to use dictation.",
    "dictation_unavailable": "Dictation is temporarily unavailable. Please try again.",
    "dictation_too_long": "The recording exceeds the upload safety ceiling.",
    "dictation_no_speech": "No speech was detected in the recording.",
    "dictation_unreadable": "The recording could not be read.",
    DAILY_LIMIT_CODE: "Daily AI limit reached. Please try again later.",
    "RATE_LIMITED": "Dictation is busy. Please try again shortly.",
}


def failure(status, code, message=None, *, retry_after=None):
    headers = {"Cache-Control": "private, no-store"}
    if retry_after:
        headers["Retry-After"] = str(retry_after)
    return HTTPException(status, {"code": code, "message": message or MESSAGES[code]}, headers=headers)


class DictationRoute(BabyRoute):
    buffer_body = False


class Transcript(BaseModel):
    request_id: UUID
    text: str


router = APIRouter(route_class=DictationRoute)
FORM = {"requestBody": {"required": True, "content": {"multipart/form-data": {"schema": {
    "type": "object", "required": ["file", "request_id"], "properties": {
        "file": {"type": "string", "format": "binary"},
        "request_id": {"type": "string", "format": "uuid"},
    },
}}}}}


async def upload(request, path):
    length = request.headers.get("content-length")
    if length and (not length.isdecimal() or len(length) > 10 or int(length) > MAX_BODY_BYTES):
        raise failure(413, "dictation_too_long")
    kind, options = parse_options_header(request.headers.get("content-type"))
    if kind != b"multipart/form-data" or not options.get(b"boundary"):
        raise failure(422, "dictation_unreadable")
    headers = {}
    name, value, field, identifier, pending = bytearray(), bytearray(), None, bytearray(), []
    seen = set()
    total = size = 0
    complete = False

    def header_end():
        headers[bytes(name).lower()] = bytes(value)
        name.clear()
        value.clear()

    def headers_finished():
        nonlocal field
        disposition, params = parse_options_header(headers.get(b"content-disposition"))
        field = params.get(b"name")
        if (disposition != b"form-data" or field not in {b"file", b"request_id"} or field in seen
                or (b"filename" in params) != (field == b"file")):
            raise failure(422, "dictation_unreadable")
        seen.add(field)

    def part_data(data, start, end):
        nonlocal size
        if field == b"file":
            size += end - start
            if size > MAX_BYTES:
                raise failure(413, "dictation_too_long")
            pending.append(data[start:end])
        else:
            if len(identifier) + end - start > 36:
                raise failure(422, "dictation_unreadable")
            identifier.extend(data[start:end])

    def finish():
        nonlocal complete
        complete = True

    parser = MultipartParser(options[b"boundary"], {
        "on_part_begin": headers.clear,
        "on_header_field": lambda data, start, end: name.extend(data[start:end]),
        "on_header_value": lambda data, start, end: value.extend(data[start:end]),
        "on_header_end": header_end,
        "on_headers_finished": headers_finished,
        "on_part_data": part_data,
        "on_end": finish,
    }, max_header_count=8, max_header_size=2048)
    parser.logger = _private_parser_log  # Multipart diagnostics can contain submitted bytes.
    async with await anyio.open_file(path, "wb") as audio:
        async for data in request.stream():
            total += len(data)
            if total > MAX_BODY_BYTES:
                raise failure(413, "dictation_too_long")
            for offset in range(0, len(data), 65536):
                parser.write(data[offset:offset + 65536])
                if pending:
                    await audio.write(b"".join(pending))
                    pending.clear()
    if not complete or not size or seen != {b"file", b"request_id"}:
        raise failure(422, "dictation_unreadable")
    return UUID(identifier.decode("ascii"))


async def fail_on_disconnect(request, work):
    async def wait_for_disconnect():
        while (await request.receive())["type"] != "http.disconnect":
            pass

    processing = asyncio.create_task(work)
    disconnected = asyncio.create_task(wait_for_disconnect())
    try:
        done, _ = await asyncio.wait({processing, disconnected}, return_when=asyncio.FIRST_COMPLETED)
        if disconnected in done:
            raise ClientDisconnect()
        return processing.result()
    finally:
        processing.cancel()
        disconnected.cancel()
        await asyncio.gather(processing, disconnected, return_exceptions=True)


async def transcribe(provider, source, chunks, voiced):
    encode_lock = asyncio.Lock()
    attempted = []

    async def one(index):
        if not voiced[index]:
            return ""
        path = source.with_name(f"chunk-{index}.m4a")
        encoded = False
        try:
            for attempt in range(2):
                try:
                    if not encoded:
                        async with encode_lock:
                            path.unlink(missing_ok=True)
                            await dictation_media.write_chunk(source, chunks[index], path)
                        encoded = True
                    async with asyncio.timeout(38):
                        attempted.append(chunks[index].seconds + 0.2)
                        transcript = await provider.dictate(path, use_hint=not attempt)
                    if transcript:
                        return transcript
                except (ProviderBusy, TimeoutError, OSError, ValueError):
                    if attempt:
                        raise
            return None
        finally:
            path.unlink(missing_ok=True)

    texts = []
    for index in range(0, len(chunks), 2):
        tasks = [asyncio.create_task(one(i)) for i in range(index, min(len(chunks), index + 2))]
        try:
            texts.extend(await asyncio.gather(*tasks))
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
        if any(texts) and None in texts:
            raise ProviderUnavailable()
    return dictation_media.join_transcripts(chunks, texts).strip(), tuple(attempted)


async def process(path, provider, owner, request_id, fence):
    async with await anyio.open_file(path, "rb") as audio:
        head = await audio.read(16)
    if not media.matches_container(head, "audio/mp4"):
        raise failure(422, "dictation_unreadable")
    try:
        declared = await media.probe(path, mime="audio/mp4", mono_aac=True)
        if declared > MAX_SECONDS:
            raise failure(413, "dictation_too_long")
        duration, silences = await dictation_media.inspect_audio(path, declared)
        if duration > MAX_SECONDS:
            raise failure(413, "dictation_too_long")
        if duration - declared > 0.25:
            raise failure(422, "dictation_unreadable")
    except (ValueError, KeyError, TypeError):
        raise failure(422, "dictation_unreadable") from None

    duration = max(duration, declared)
    chunks = list(dictation_media.split_audio(duration, silences))
    voiced = [dictation_media.audible(chunk, silences) for chunk in chunks]
    if not any(voiced):
        raise failure(422, "dictation_no_speech")
    # Round each attempt up to a minute and cover the one retry, including overlap and AAC padding.
    seconds = tuple(chunk.seconds + 0.2 for chunk, speech in zip(chunks, voiced, strict=True) if speech)
    model = provider.dictation_model
    reservation_id = uuid5(NAMESPACE_URL, f"hafa-baby-dictation:{owner}:{request_id}")
    await provider.admitted(budget.DICTATION_CAPABILITY)
    reservation = await budget.reserve(
        budget.DICTATION_CAPABILITY, model, dictation_chunks=seconds * 2,
        reservation_id=reservation_id, consent_fence=fence,
    )
    async with asyncio.timeout(max(55, 45 + 0.62 * duration)):
        transcript, attempted = await transcribe(provider, path, chunks, voiced)
    spent = budget.upper_bound(budget.DICTATION_CAPABILITY, model, dictation_chunks=attempted)
    if spent < reservation.amount:
        await budget.record_settlement(reservation, spent)
    await provider.admitted(budget.DICTATION_CAPABILITY)
    if not transcript:
        raise failure(422, "dictation_no_speech")
    return Transcript(request_id=request_id, text=transcript)


@router.post("/dictation", response_model=Transcript, openapi_extra=FORM)
async def dictate(request: Request, user: User, db: Database):
    from app.db.database import AsyncSessionLocal

    provider = BabyProvider()
    if not provider.dictation_available:
        raise failure(503, "dictation_unavailable")
    member = await db.get(BabyMembership, user.id)
    if member is None or member.status != "active" or not member.profile.get("ai_consent"):
        raise failure(403, "ai_consent_required")
    fence = member.generation, member.consent_epoch
    await db.rollback()

    async def gate():
        async with AsyncSessionLocal() as check:
            member = await check.get(BabyMembership, user.id)
            if (member is None or member.status != "active" or not member.profile.get("ai_consent")
                    or (member.generation, member.consent_epoch) != fence):
                raise failure(403, "ai_consent_required")

    provider.gate = gate
    if not _slot.acquire(blocking=False):
        raise failure(429, "RATE_LIMITED", retry_after=5)
    try:
        with tempfile.TemporaryDirectory(prefix="baby-dictation-") as directory:
            path = Path(directory) / "recording.m4a"
            try:
                async with asyncio.timeout(UPLOAD_SECONDS):
                    request_id = await upload(request, path)
            except (FormParserError, ValueError):
                raise failure(422, "dictation_unreadable") from None
            with ai_request_context(user_id=user.id, route="/api/v1/baby/dictation"):
                return await fail_on_disconnect(request, process(path, provider, user.id, request_id, fence))
    except ClientDisconnect:
        raise HTTPException(499, "Client disconnected") from None
    except BudgetError as error:
        if error.status_code == 429:
            raise failure(429, DAILY_LIMIT_CODE) from None
        if error.code == "workouts_ai_attempt_reused":
            raise failure(503, "dictation_unavailable",
                          "This recording was already submitted. Start a new dictation to try again.") from None
        await gate()
        raise failure(503, "dictation_unavailable") from None
    except (ProviderUnavailable, TimeoutError, OSError, SQLAlchemyError, ValueError):
        raise failure(503, "dictation_unavailable") from None
    finally:
        _slot.release()
