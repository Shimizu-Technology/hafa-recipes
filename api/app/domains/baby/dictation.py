"""Authenticate an ephemeral recording, then return a draft transcript."""

import asyncio
import fcntl
import logging
import math
import os
import re
import shutil
import stat
import tempfile
import threading
import time
from hashlib import sha256
from pathlib import Path
from uuid import UUID, uuid4

import anyio
from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel
from python_multipart import MultipartParser
from python_multipart.exceptions import FormParserError
from python_multipart.multipart import parse_options_header
from sqlalchemy.exc import SQLAlchemyError
from starlette.requests import ClientDisconnect

from app.ai_governance import ai_request_context
from app.domains.baby import budget, dictation_media, media
from app.domains.baby.dependencies import Database, User
from app.domains.baby.dictation_cache import (
    RequestIDConflict,
    end_session,
    request_session,
    retry_state,
)
from app.domains.baby.models import BabyMembership
from app.domains.baby.provider import (
    BOOKKEEPING_SECONDS,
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
UPLOAD_SECONDS = 120
UPLOAD_IDLE_SECONDS = 5
REQUEST_SECONDS = 240
FALLBACK_GATE_SECONDS = 2
SETTLEMENT_SECONDS = 12
CLEANUP_SECONDS = 2
TEMP_PREFIX = "baby-dictation-"
TEMP_MARKER = ".hafa-baby-dictation"
MAX_RECORDINGS = 6  # Includes uploads, bounding temp storage across users.
MEDIA_QUEUE_SECONDS = 8
_ingress = threading.Lock()
_owners = set()
_media_slot = asyncio.Semaphore(1)
logger = logging.getLogger(__name__)
_private_parser_log = logging.Logger("baby_dictation_multipart")
_private_parser_log.disabled = True
MESSAGES = {
    "ai_consent_required": "Enable AI processing in Baby settings to use dictation.",
    "dictation_unavailable": "Dictation is temporarily unavailable. Please try again.",
    "dictation_too_long": "The recording exceeds the upload safety ceiling.",
    "dictation_no_speech": "No speech was detected in the recording.",
    "dictation_unreadable": "The recording could not be read.",
    "dictation_request_conflict": "Use a new request ID for a different recording.",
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


def lock_recording(directory):
    fd = os.open(directory, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        os.close(fd)
        raise
    return fd


def sweep_stale_recordings():
    """Remove marked request directories after the maximum request and cleanup time."""
    cutoff = time.time() - REQUEST_SECONDS - 60
    try:
        directories = list(Path(tempfile.gettempdir()).glob(f"{TEMP_PREFIX}*"))
    except OSError:
        return
    for directory in directories:
        if not re.fullmatch(r"[a-z0-9_]{8}", directory.name.removeprefix(TEMP_PREFIX)):
            continue
        try:
            details = directory.lstat()
            if (details.st_uid != os.getuid() or not stat.S_ISDIR(details.st_mode)
                    or stat.S_IMODE(details.st_mode) != 0o700 or details.st_mtime >= cutoff):
                continue
            fd = lock_recording(directory)
            try:
                marker = (directory / TEMP_MARKER).lstat()
                if stat.S_ISREG(marker.st_mode) and marker.st_uid == os.getuid():
                    shutil.rmtree(directory)
            finally:
                os.close(fd)
        except OSError:
            continue


async def sweep_recordings_periodically():
    while True:
        try:
            await asyncio.to_thread(sweep_stale_recordings)
        except Exception:
            logger.warning("baby_dictation_sweep_failed")
        await asyncio.sleep(60)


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
        stream = request.stream()
        while True:
            try:
                async with asyncio.timeout(UPLOAD_IDLE_SECONDS):
                    data = await anext(stream)
            except StopAsyncIteration:
                break
            except TimeoutError:
                raise failure(429, "RATE_LIMITED", retry_after=2) from None
            if invalidated is not None and invalidated.is_set():
                raise failure(403, "ai_consent_required")
            total += len(data)
            if total > MAX_BODY_BYTES:
                raise failure(413, "dictation_too_long")
            for offset in range(0, len(data), 65536):
                await anyio.to_thread.run_sync(parser.write, data[offset:offset + 65536])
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


def attempt_seconds(duration):
    return min(100, 25 + duration * 0.20)


def provider_seconds(duration):
    return min(110, 55 + duration * 0.16)


async def transcribe(provider, path, state, duration, *, on_dispatch=None):
    hinted, retry = True, True

    def remember(text):
        if text or not hinted:
            state.finish(text)

    while True:
        try:
            async with asyncio.timeout(attempt_seconds(duration)):
                text = await provider.dictate(path, use_hint=hinted, on_text=remember, on_dispatch=on_dispatch)
        except (ProviderUnavailable, TimeoutError) as error:
            if state.result is not None:
                return state.result
            if not retry or not isinstance(error, ProviderBusy):
                raise
            retry = False
            continue
        if text or not hinted:
            if state.result is None:
                state.finish(text)
            return text
        # A successful empty answer on a non-silent recording gets a second,
        # independent listen. A transient error does not advance to this pass.
        hinted = False


async def prepare(path, cleaned):
    async with await anyio.open_file(path, "rb") as audio:
        head = await audio.read(16)
    if not media.matches_container(head, "audio/mp4"):
        raise failure(422, "dictation_unreadable")
    try:
        async with asyncio.timeout(MEDIA_QUEUE_SECONDS):
            await _media_slot.acquire()
    except TimeoutError:
        raise failure(429, "RATE_LIMITED", retry_after=max(1, math.ceil(MEDIA_QUEUE_SECONDS))) from None
    try:
        declared, rate = await media.probe(path, mime="audio/mp4", mono_aac=True)
        padding = dictation_media.duration_tolerance(rate)
        if declared > MAX_SECONDS + padding:
            raise failure(413, "dictation_too_long")
        await dictation_media.clean_audio(path, cleaned)
        if (await anyio.Path(cleaned).stat()).st_size > MAX_BYTES:
            raise failure(413, "dictation_too_long")
        clean_declared, clean_rate = await media.probe(cleaned, mime="audio/mp4", mono_aac=True)
        if clean_rate != rate:
            raise failure(422, "dictation_unreadable")
        if clean_declared > MAX_SECONDS + padding:
            raise failure(413, "dictation_too_long")
        decoded, silent = await dictation_media.inspect_audio(cleaned, clean_rate)
        duration = max(decoded, clean_declared)
        if duration > MAX_SECONDS + padding:
            raise failure(413, "dictation_too_long")
        if max(abs(decoded - declared), abs(decoded - clean_declared)) > padding:
            raise failure(422, "dictation_unreadable")
    except (ValueError, KeyError, TypeError):
        raise failure(422, "dictation_unreadable") from None
    finally:
        _media_slot.release()
    await anyio.Path(path).unlink()
    return duration, silent


async def process(path, provider, owner, request_id, state, fence, gate, *, deadline):
    await gate()
    transcript = state.result
    if transcript is None:
        cleaned = path.with_name("clean.m4a")
        duration, silent = await prepare(path, cleaned)
        await gate()
        if silent:
            state.finish("")
            raise failure(422, "dictation_no_speech")
        model = provider.dictation_model
        attempts = budget.DICTATION_PROVIDER_ATTEMPTS
        amount = budget.upper_bound(
            budget.DICTATION_CAPABILITY, model, duration=duration, dictation_attempts=attempts,
        )
        reservation = budget.Reservation(uuid4(), owner, amount, model)
        sent = 0

        def dispatched():
            nonlocal sent
            sent += 1

        try:
            held = await finish_uncancelled(budget.reserve(
                budget.DICTATION_CAPABILITY, model, duration=duration, dictation_attempts=attempts,
                consent_fence=fence, reservation_id=reservation.id,
            ))
            if held is None:
                raise ProviderUnavailable()
            async with asyncio.timeout(provider_seconds(duration)):
                async with provider.dictation_transport(duration):
                    transcript = await transcribe(provider, cleaned, state, duration, on_dispatch=dispatched)
        finally:
            # The id is known before the commit. A late commit is still settled
            # under the ledger lock, even if reserve never returned its row.
            if sent < attempts:
                spent = budget.upper_bound(
                    budget.DICTATION_CAPABILITY, model, duration=duration, dictation_attempts=sent,
                ) if sent else 0
                async def settle_part():
                    if not await budget.record_settlement(reservation, spent):
                        await budget.record_settlement(reservation, spent)

                available = deadline - asyncio.get_running_loop().time() - CLEANUP_SECONDS - FALLBACK_GATE_SECONDS
                if available > 0:
                    await finish_uncancelled(settle_part(), seconds=min(SETTLEMENT_SECONDS, available))
        await gate()
    if not transcript:
        raise failure(422, "dictation_no_speech")
    return Transcript(request_id=request_id, text=transcript)


@router.delete("/dictation/session", status_code=204)
async def end_dictation_session(user: User):
    """Clear this sign-out's dictation state independently of push registration."""
    end_session(user.id, user.clerk_session_id)
    return Response(status_code=204, headers={"Cache-Control": "private, no-store"})


def require_valid_session(invalidated):
    if invalidated.is_set():
        raise failure(403, "ai_consent_required")


async def remove_recording(temporary, fd, deadline):
    once = threading.Lock()

    def remove():
        # A pool that can't start a thread may still have queued this, and a second close could hit another file's fd.
        if not once.acquire(blocking=False):
            return
        try:
            temporary.cleanup()
        except Exception:
            logger.warning("baby_dictation_cleanup_failed")
        finally:
            if fd is not None:
                os.close(fd)

    loop = asyncio.get_running_loop()
    # The removal owns the lock even if cancellation or the deadline stops the
    # route from waiting. The periodic sweep cannot remove files ahead of it.
    try:
        removal = loop.run_in_executor(None, remove)
    except RuntimeError:
        # No thread to be had. Private audio still goes before the response does.
        remove()
        return
    await asyncio.wait({removal}, timeout=min(CLEANUP_SECONDS, max(0, deadline - loop.time())))


async def dictate_part(request, user, db, invalidated, deadline, provider):
    from app.db.database import AsyncSessionLocal

    fence = None

    async def gate():
        require_valid_session(invalidated)
        if not provider.dictation_available:
            raise failure(503, "dictation_unavailable")
        async with AsyncSessionLocal() as check:
            member = await check.get(BabyMembership, user.id)
        require_valid_session(invalidated)
        if (member is None or member.status != "active" or not member.profile.get("ai_consent")
                or (member.generation, member.consent_epoch) != fence):
            raise failure(403, "ai_consent_required")

    provider.gate = gate
    # Leave room to join cancelled provider bookkeeping, settle the hold, remove
    # the recording and check consent again within the route's absolute deadline.
    work_deadline = deadline - (BOOKKEEPING_SECONDS + SETTLEMENT_SECONDS + CLEANUP_SECONDS + FALLBACK_GATE_SECONDS)
    temporary, fd = None, None
    try:
        try:
            async with asyncio.timeout_at(work_deadline):
                require_valid_session(invalidated)
                member = await db.get(BabyMembership, user.id)
                require_valid_session(invalidated)
                if member is None or member.status != "active" or not member.profile.get("ai_consent"):
                    raise failure(403, "ai_consent_required")
                fence = member.generation, member.consent_epoch
                await db.rollback()

                temporary = tempfile.TemporaryDirectory(prefix=TEMP_PREFIX)
                directory = Path(temporary.name)
                fd = lock_recording(directory)
                await anyio.Path(directory, TEMP_MARKER).touch()
                path = directory / "recording.m4a"
                try:
                    async with asyncio.timeout(UPLOAD_SECONDS):
                        request_id, digest = await upload(request, path, invalidated=invalidated)
                except (FormParserError, ValueError):
                    raise failure(422, "dictation_unreadable") from None
                key = (user.id, user.clerk_session_id, fence, request_id, digest)
                try:
                    state = retry_state(key, invalidated)
                except RequestIDConflict:
                    await gate()
                    raise failure(409, "dictation_request_conflict") from None
                with ai_request_context(user_id=user.id, route="/api/v1/baby/dictation"):
                    result = await fail_on_disconnect(
                        request, process(path, provider, user.id, request_id, state, fence, gate, deadline=deadline),
                    )
        finally:
            if temporary is not None:
                await remove_recording(temporary, fd, deadline)
        require_valid_session(invalidated)
        return result
    except HTTPException:
        # "Busy, try again" is the wrong answer once she has signed out or withdrawn permission.
        require_valid_session(invalidated)
        raise
    except ClientDisconnect:
        raise HTTPException(499, "Client disconnected") from None
    except (BudgetError, SQLAlchemyError, ProviderUnavailable, TimeoutError) as error:
        require_valid_session(invalidated)
        if fence is not None:
            # Only assert an exhausted daily budget if consent could be confirmed.
            try:
                async with asyncio.timeout(FALLBACK_GATE_SECONDS):
                    await gate()
            except (OSError, SQLAlchemyError, TimeoutError):
                require_valid_session(invalidated)
                raise failure(503, "dictation_unavailable") from None
            if isinstance(error, BudgetError) and error.status_code == 429:
                raise failure(429, DAILY_LIMIT_CODE, retry_after=86400) from None
        raise failure(503, "dictation_unavailable") from None
    except (OSError, ValueError):
        require_valid_session(invalidated)
        raise failure(503, "dictation_unavailable") from None


@router.post("/dictation", response_model=Transcript, openapi_extra=FORM)
async def dictate(request: Request, user: User, db: Database):
    deadline = asyncio.get_running_loop().time() + REQUEST_SECONDS
    provider = BabyProvider()
    if not provider.dictation_available:
        raise failure(503, "dictation_unavailable")
    with _ingress:
        if user.id in _owners or len(_owners) >= MAX_RECORDINGS:
            raise failure(429, "RATE_LIMITED", retry_after=2)
        _owners.add(user.id)
    try:
        with request_session(user.id, user.clerk_session_id) as invalidated:
            try:
                async with asyncio.timeout_at(deadline):
                    return await dictate_part(request, user, db, invalidated, deadline, provider)
            except TimeoutError:
                require_valid_session(invalidated)
                raise failure(503, "dictation_unavailable") from None
    finally:
        with _ingress:
            _owners.remove(user.id)
