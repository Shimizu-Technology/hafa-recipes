"""Authenticate an ephemeral recording, then return a draft transcript."""

import asyncio
import logging
import os
import re
import shutil
import stat
import tempfile
import threading
import time
from contextlib import nullcontext
from hashlib import sha256
from pathlib import Path
from uuid import UUID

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
from app.domains.baby.dictation_cache import request_session, retry_state
from app.domains.baby.models import BabyMembership
from app.domains.baby.provider import (
    DAILY_LIMIT_CODE,
    BabyProvider,
    ProviderBusy,
    ProviderUnavailable,
    finish_uncancelled,
)
from app.domains.baby.security import BabyRoute
from app.domains.workouts.budget import BudgetError

MAX_BYTES = budget.DICTATION_MAX_BYTES
MAX_SECONDS = budget.DICTATION_MAX_SECONDS
MAX_BODY_BYTES = MAX_BYTES + 16 * 1024
UPLOAD_SECONDS = 300
REQUEST_SECONDS = 90 * 60
TEMP_PREFIX = "baby-dictation-"
TEMP_MARKER = ".hafa-baby-dictation"
MAX_RECORDINGS = 6  # Includes uploads, bounding temp storage across users.
PROVIDER_WINDOW = 6
PROVIDER_FILE_BYTES = 24 * 1024 * 1024
_ingress = threading.Lock()
_owners = set()
_provider_slots = asyncio.Semaphore(8)
_long_provider_slots = asyncio.Semaphore(PROVIDER_WINDOW)  # Two slots remain available to short jobs.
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


def sweep_stale_recordings():
    """Remove marked request directories after the maximum request and cleanup time."""
    cutoff = time.time() - REQUEST_SECONDS - 60
    for directory in Path(tempfile.gettempdir()).glob(f"{TEMP_PREFIX}*"):
        if not re.fullmatch(r"[a-z0-9_]{8}", directory.name.removeprefix(TEMP_PREFIX)):
            continue
        try:
            details = directory.lstat()
            if (details.st_uid != os.getuid() or not stat.S_ISDIR(details.st_mode)
                    or stat.S_IMODE(details.st_mode) != 0o700 or details.st_mtime >= cutoff):
                continue
            marker = (directory / TEMP_MARKER).lstat()
            if stat.S_ISREG(marker.st_mode) and marker.st_uid == os.getuid():
                shutil.rmtree(directory)
        except OSError:
            continue


router = APIRouter(route_class=DictationRoute)
FORM = {"requestBody": {"required": True, "content": {"multipart/form-data": {"schema": {
    "type": "object", "required": ["file", "request_id"], "properties": {
        "file": {"type": "string", "format": "binary"},
        "request_id": {"type": "string", "format": "uuid"},
    },
}}}}}


async def upload(request, path, *, invalidated=None):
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
    digest = sha256()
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
            if invalidated is not None and invalidated.is_set():
                raise failure(403, "ai_consent_required")
            total += len(data)
            if total > MAX_BODY_BYTES:
                raise failure(413, "dictation_too_long")
            for offset in range(0, len(data), 65536):
                parser.write(data[offset:offset + 65536])
                if pending:
                    block = b"".join(pending)
                    digest.update(block)
                    await audio.write(block)
                    pending.clear()
    if not complete or not size or seen != {b"file", b"request_id"}:
        raise failure(422, "dictation_unreadable")
    return UUID(identifier.decode("ascii")), digest.digest()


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


async def transcribe(provider, source, chunks, pending, state, attempted, *, original, texts=None):
    texts = dict(state.chunks) if texts is None else texts
    indexes = iter(pending)
    copy_lock = asyncio.Lock()

    async def dispatch(path, index, use_hint, confirming):
        def remember(text):
            if text or confirming:
                texts[index] = text
                state.remember_chunk(index, text)

        long_slot = _long_provider_slots if len(chunks) > 1 else nullcontext()
        async with long_slot, _provider_slots:
            if state.retired:
                raise failure(403, "ai_consent_required")
            async with asyncio.timeout(38):
                return await provider.dictate(
                    path, use_hint=use_hint, on_text=remember,
                    on_dispatch=lambda: attempted.append(pending[index]),
                )

    async def one(index):
        path = source if original else source.with_name(f"chunk-{index}.m4a")
        try:
            if not original:
                async with copy_lock:
                    await dictation_media.write_chunk(source, chunks[index], path)
                    if path.stat().st_size > PROVIDER_FILE_BYTES:
                        raise failure(413, "dictation_too_long")
            confirming = False
            retry_available = True
            for attempt in range(budget.DICTATION_ATTEMPTS_PER_CHUNK):
                try:
                    transcript = await dispatch(path, index, not attempt, confirming)
                except (ProviderBusy, TimeoutError):
                    if index in texts:
                        return texts[index]
                    if not retry_available:
                        raise
                    retry_available = False
                    continue
                if transcript or confirming:
                    return transcript
                confirming = True
            raise ProviderUnavailable()
        finally:
            if not original:
                path.unlink(missing_ok=True)

    async def worker():
        for index in indexes:
            transcript = await one(index)
            if state.retired:
                raise failure(403, "ai_consent_required")
            if index not in texts:
                texts[index] = transcript
                state.remember_chunk(index, transcript)

    workers = [asyncio.create_task(worker()) for _ in range(min(PROVIDER_WINDOW, len(pending)))]
    try:
        await asyncio.gather(*workers)
    finally:
        for task in workers:
            task.cancel()
        await asyncio.gather(*workers, return_exceptions=True)
    return dictation_media.join_transcripts(chunks, [texts[i] for i in range(len(chunks))]).strip()


async def prepare(path):
    async with await anyio.open_file(path, "rb") as audio:
        head = await audio.read(16)
    if not media.matches_container(head, "audio/mp4"):
        raise failure(422, "dictation_unreadable")
    try:
        declared = await media.probe(path, mime="audio/mp4", mono_aac=True)
        if declared > MAX_SECONDS:
            raise failure(413, "dictation_too_long")
        decoded, levels = await dictation_media.inspect_audio(path, declared)
        if decoded > MAX_SECONDS:
            raise failure(413, "dictation_too_long")
        if abs(decoded - declared) > 0.25:
            raise failure(422, "dictation_unreadable")
    except (ValueError, KeyError, TypeError):
        raise failure(422, "dictation_unreadable") from None
    if levels and all(level <= -90 for _, level in levels):
        return ()
    return tuple(dictation_media.split_audio(max(decoded, declared), levels))


async def process(path, provider, request_id, state, fence, gate):
    await gate()
    if state.retired:
        raise failure(403, "ai_consent_required")
    if state.result is None:
        if state.plan is None:
            state.plan = await prepare(path)
        chunks = state.plan
        if state.retired:
            raise failure(403, "ai_consent_required")
        original = len(chunks) == 1 and path.stat().st_size <= PROVIDER_FILE_BYTES
        texts = dict(state.chunks)
        pending = {i: chunk.seconds + (0 if original else 0.2)
                   for i, chunk in enumerate(chunks) if i not in texts}
        attempted = []
        reservation = None
        model = provider.dictation_model

        async def reserve_pending():
            nonlocal reservation
            reservation = await budget.reserve(
                budget.DICTATION_CAPABILITY, model,
                dictation_chunks=tuple(pending.values()) * budget.DICTATION_ATTEMPTS_PER_CHUNK,
                consent_fence=fence,
            )

        try:
            if pending:
                # A cancelled client can disconnect just as the database commits the hold.
                await finish_uncancelled(reserve_pending())
                if reservation is None:
                    raise ProviderUnavailable()
            limit = max(55, 45 + 0.62 * chunks[-1].end) if chunks else 55
            async with asyncio.timeout(limit):
                async with provider.dictation_transport():
                    transcript = await transcribe(
                        provider, path, chunks, pending, state, attempted, original=original, texts=texts,
                    )
        finally:
            if reservation:
                # A dispatched attempt may have been billed even if its response was lost.
                spent = (budget.upper_bound(budget.DICTATION_CAPABILITY, model, dictation_chunks=attempted)
                         if attempted else 0)
                if spent < reservation.amount:
                    await finish_uncancelled(budget.record_settlement(reservation, spent))
        await gate()
        if state.retired:
            raise failure(403, "ai_consent_required")
        state.finish(transcript)
    else:
        transcript = state.result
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
        if not provider.dictation_available:
            raise failure(503, "dictation_unavailable")
        async with AsyncSessionLocal() as check:
            member = await check.get(BabyMembership, user.id)
        if (invalidated.is_set() or member is None or member.status != "active" or not member.profile.get("ai_consent")
                or (member.generation, member.consent_epoch) != fence):
            raise failure(403, "ai_consent_required")

    provider.gate = gate
    with _ingress:
        if user.id in _owners or len(_owners) >= MAX_RECORDINGS:
            raise failure(429, "RATE_LIMITED", retry_after=2)
        _owners.add(user.id)
    try:
        with request_session(user.id, user.clerk_session_id) as invalidated:
            try:
                async with asyncio.timeout(REQUEST_SECONDS):
                    with tempfile.TemporaryDirectory(prefix=TEMP_PREFIX) as directory:
                        await anyio.Path(directory, TEMP_MARKER).touch()
                        path = Path(directory) / "recording.m4a"
                        try:
                            async with asyncio.timeout(UPLOAD_SECONDS):
                                request_id, digest = await upload(request, path, invalidated=invalidated)
                        except (FormParserError, ValueError):
                            raise failure(422, "dictation_unreadable") from None
                        key = (user.id, user.clerk_session_id, fence, request_id, digest)
                        with retry_state(key, invalidated) as state, ai_request_context(
                            user_id=user.id, route="/api/v1/baby/dictation",
                        ):
                            return await fail_on_disconnect(request, process(path, provider, request_id, state, fence, gate))
            except ClientDisconnect:
                raise HTTPException(499, "Client disconnected") from None
            except BudgetError as error:
                if error.status_code == 429:
                    raise failure(429, DAILY_LIMIT_CODE) from None
                await gate()
                raise failure(503, "dictation_unavailable") from None
            except (ProviderUnavailable, TimeoutError, OSError, SQLAlchemyError, ValueError):
                raise failure(503, "dictation_unavailable") from None
    finally:
        with _ingress:
            _owners.remove(user.id)
