"""Route a Build 85 family save of a private birth-day step through its author's personal original (#1114).

Before rollout, unmapped saves without a labor header go the generic way. Once private creates are
required, pausing writes keeps pending private steps on the phone. Mapped IDs stay
reserved, and a private step sent with the capability is refused rather than shared. Once enabled, a missing or invalid
key refuses private saves. For a client 3 parent writing to a family:
- ``POST /records`` of a private-default step (``build85_private_step``) creates the author's personal
  original through ``create_build85_private_record``, fingerprinting the request body exactly as sent.
  A new one needs the write's own ``X-Baby-Labor: 1``; without it Build 85 gets a recoverable 503 and keeps
  the save for retry after upgrading. The header selects this path and never grants access.
  An ID already saved some other way, before the switch or by a newer phone, keeps the generic answer.
- ``PATCH`` and ``DELETE /records/{id}`` go through the author's mapping when one exists for this family,
  generation and ID, live or retired, before generic handling could answer ``moved``.

Replies identify the personal original with its wire revision and no family child ID. A refusal rolls back and answers from its ``reason``; nothing falls
back to a shared write. Files are refused until the private upload path exists, so the phone keeps them.
Another parent or a caregiver has no mapping, so their saves stay generic and never reach the original.
"""

from __future__ import annotations

from uuid import UUID

from fastapi import HTTPException, Request
from pydantic import ValidationError

from app.config import get_settings
from app.domains.baby.access import AccessChanged
from app.domains.baby.labor_build85_create import create_build85_private_record
from app.domains.baby.labor_build85_delete import delete_build85_private_record
from app.domains.baby.labor_build85_edit import edit_build85_private_record
from app.domains.baby.labor_build85_guard import Build85WriteRejected
from app.domains.baby.labor_build85_mapping import (
    build85_mapping_storage_available,
    get_build85_mapping,
    is_mapping_tombstoned,
)
from app.domains.baby.labor_build85_normalize import Build85NormalizeRejected, build85_private_step
from app.domains.baby.labor_storage import labor_capability_requested, labor_storage_available
from app.domains.baby.labor_wire import (
    LaborHmacKeyError,
    labor_hmac_key_from_settings,
    labor_writes_enabled,
)
from app.domains.baby.models import BabyRecord
from app.domains.baby.schemas import RecordCreate, RecordPatch

# Build 85 sends neither. Its steps carry the time the parent picked, and nothing says which phase it was.
BUILD85_PHASE = "unclassified"
BUILD85_TIME_PRECISION = "exact"

REFUSED = {
    # Build 85 retains a failed Journal save for manual Retry after recovery.
    "storage_unavailable": (503, "Private birth-day steps aren't available yet. Retry later."),
    "capability_required": (503, "Update Baby to save this private birth-day step, then retry."),
    "not_found": (404, "Item unavailable"),
    "tombstoned": (410, "This entry was removed; create a new entry"),
    "conflict": (409, "This save identity was already used with different content"),
    "stale": (409, "This item changed on another device; reload before saving"),
    "asset_translation": (422, "Update Baby to save files with a private birth-day step"),
    "not_private_step": (422, "Update Baby to change what this birth-day step is"),
    "child_mismatch": (422, "Update Baby to change the baby on this birth-day step"),
    "unsafe_reference": (422, "A private birth-day step can't link to a family visit"),
}


def _family_request(access) -> bool:
    return (access.enabled and access.client == "3" and access.target is not None
            and access.target.space.kind == "family")


def _key() -> bytes:
    settings = get_settings()
    if not labor_writes_enabled(settings):
        raise HTTPException(*REFUSED["storage_unavailable"])
    return labor_hmac_key_from_settings(settings)


async def _refused(db, rejected: Build85WriteRejected | Build85NormalizeRejected, *, delete=False) -> HTTPException:
    await db.rollback()
    if rejected.reason == "access_changed":
        return AccessChanged()
    if delete and rejected.reason == "tombstoned":
        # As a generic delete of a removed row answers, so the phone doesn't hold it for a refresh.
        return HTTPException(404, "Item unavailable")
    return HTTPException(*REFUSED[rejected.reason])


def _reply(saved, access) -> dict:
    from app.domains.baby.router import record_response

    reply = record_response(saved.original, access)
    reply["revision"] = saved.mapping.wire_revision
    return reply


async def _mapping(db, access, generation: int, identifier: UUID):
    if not await build85_mapping_storage_available(db):
        return None
    return await get_build85_mapping(
        db, app_user_id=access.actor, family_space_id=access.target.id, family_generation=generation,
        record_id=identifier)


async def build85_create(db, access, generation: int, body: RecordCreate, request: Request) -> dict | None:
    """The private create's reply, or None to save generically."""
    if not _family_request(access):
        return None
    access.check_generation(generation)
    # A Baby-only erase can remove the original while its family survives. Honor
    # the scoped retry fence even after a flag rollback or a changed payload.
    mapping = await _mapping(db, access, generation, body.id)
    if mapping is not None and is_mapping_tombstoned(mapping):
        raise HTTPException(*REFUSED["tombstoned"])
    capable = labor_capability_requested(request.headers)
    settings = get_settings()
    required = getattr(settings, "baby_labor_private_creates_required", False) is True
    if (not required and not getattr(settings, "baby_labor_writes_enabled", False)
            and mapping is None and "X-Baby-Labor" not in request.headers):
        return None
    if build85_private_step(body.kind, body.title, body.data, body=body.body) is None:
        if mapping is not None:
            raise HTTPException(*REFUSED["conflict"])
        return None
    if access.target.role != "parent":
        raise HTTPException(403, "Only a parent can log this birth-day step")
    if mapping is None and await db.get(BabyRecord, body.id) is not None:
        # An older shared save may replay, but never insert if the ID disappears between reads.
        from app.domains.baby.router import save_record

        return await save_record(db, body, access.actor, generation, access.client, access, replay_only=True)
    replay_only = mapping is not None
    if (not required or (not replay_only and not labor_writes_enabled(settings))
            or not await labor_storage_available(db) or not await build85_mapping_storage_available(db)):
        # Asking for a private save never turns into a shared one.
        raise await _refused(db, Build85WriteRejected("storage_unavailable", "Private storage is not ready"))
    if mapping is None and not capable:
        # Build 85 keeps a failed save for manual retry. A childless success would close its editor.
        await db.rollback()
        raise HTTPException(*REFUSED["capability_required"])
    if "id" not in body.model_fields_set:
        raise HTTPException(422, "A private birth-day step requires a stable record ID")
    try:
        key = labor_hmac_key_from_settings(settings)
    except LaborHmacKeyError:
        raise HTTPException(*REFUSED["storage_unavailable"]) from None
    submitted = await request.json()
    try:
        created = await create_build85_private_record(
            db, access, submitted, family_space_id=access.target.id, family_generation=generation, key=key,
            phase=BUILD85_PHASE, time_precision=BUILD85_TIME_PRECISION, replay_only=replay_only)
    except (Build85WriteRejected, Build85NormalizeRejected) as rejected:
        raise await _refused(db, rejected) from None
    await db.commit()
    return _reply(created, access)


async def build85_edit(db, access, generation: int, identifier: UUID, body: RecordPatch) -> dict | None:
    """The mapped edit's reply, or None to edit generically."""
    if not _family_request(access):
        return None
    access.check_generation(generation)
    mapping = await _mapping(db, access, generation, identifier)
    if mapping is None:
        return None
    key = _key()
    try:
        edited = await edit_build85_private_record(
            db, access, identifier, body, family_space_id=access.target.id, family_generation=generation, key=key)
    except ValidationError:
        await db.rollback()
        raise HTTPException(422, "Enter valid details for this entry") from None
    except (Build85WriteRejected, Build85NormalizeRejected) as rejected:
        # The guard has rechecked both parent grants and locked the mapping. Build 85
        # discards a file-free PATCH on 410. Preserve a competing edit for review
        # only in the same personal generation. Erased mappings remain terminal.
        if (rejected.reason == "tombstoned" and mapping.personal_record_id == identifier
                and mapping.personal_space_id == access.member.personal_space_id
                and mapping.personal_generation == access.member.generation):
            await db.rollback()
            raise HTTPException(409, "This entry was removed. Review your local edit.") from None
        raise await _refused(db, rejected) from None
    await db.commit()
    return _reply(edited, access)


async def build85_delete(db, access, generation: int, identifier: UUID, revision: int) -> bool:
    """True once the mapped delete is done or confirmed; False to delete generically."""
    if not _family_request(access):
        return False
    access.check_generation(generation)
    if await _mapping(db, access, generation, identifier) is None:
        return False
    _key()
    try:
        await delete_build85_private_record(
            db, access, family_space_id=access.target.id, family_generation=generation, record_id=identifier,
            expected_wire_revision=revision)
    except (Build85WriteRejected, Build85NormalizeRejected) as rejected:
        raise await _refused(db, rejected, delete=True) from None
    await db.commit()
    return True
