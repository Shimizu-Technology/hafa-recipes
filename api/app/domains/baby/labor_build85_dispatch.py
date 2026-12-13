"""Route a Build 85 family save of a private birth-day step through its author's personal original (#1114).

Only with ``baby_labor_writes_enabled`` and a usable receipt key, which stay off by default. With them off
every save goes the generic way, as before. With them on, for a client 3 parent writing to a family:
- ``POST /records`` of a private-default step (``build85_private_step``) creates the author's personal
  original through ``create_build85_private_record``, fingerprinting the request body exactly as sent.
  An ID already saved some other way, before the switch or by a newer phone, keeps the generic answer.
- ``PATCH`` and ``DELETE /records/{id}`` go through the author's mapping when one exists for this family,
  generation and ID, live or retired, before generic handling could answer ``moved``.

Each answers the way Build 85 first saw the step: the family's space and generation, the mapping's wire
revision and the association's child. A refusal rolls back and answers from its ``reason``; nothing falls
back to a shared write. Files are refused until the private upload path exists, so the phone keeps them.
Another parent or a caregiver has no mapping, so their saves stay generic and never reach the original.
"""

from __future__ import annotations

from uuid import UUID

from fastapi import HTTPException, Request

from app.config import get_settings
from app.domains.baby.access import AccessChanged
from app.domains.baby.labor_build85_create import create_build85_private_record
from app.domains.baby.labor_build85_delete import delete_build85_private_record
from app.domains.baby.labor_build85_edit import edit_build85_private_record
from app.domains.baby.labor_build85_guard import Build85WriteRejected
from app.domains.baby.labor_build85_mapping import (
    build85_mapping_storage_available,
    get_build85_mapping,
)
from app.domains.baby.labor_build85_normalize import Build85NormalizeRejected, build85_private_step
from app.domains.baby.labor_storage import labor_storage_available
from app.domains.baby.labor_wire import labor_hmac_key_from_settings, labor_writes_enabled
from app.domains.baby.models import BabyRecord
from app.domains.baby.schemas import RecordCreate, RecordPatch

# Build 85 sends neither. Its steps carry the time the parent picked, and nothing says which phase it was.
BUILD85_PHASE = "unclassified"
BUILD85_TIME_PRECISION = "exact"

REFUSED = {
    # 5xx keeps the save queued on the phone until private storage is ready.
    "storage_unavailable": (503, "Private birth-day steps aren't available yet; this save will wait"),
    "not_found": (404, "Item unavailable"),
    "tombstoned": (410, "This entry was removed; create a new entry"),
    "conflict": (409, "This save identity was already used with different content"),
    "stale": (409, "This item changed on another device; reload before saving"),
    "asset_translation": (422, "Update Baby to save files with a private birth-day step"),
    "not_private_step": (422, "Update Baby to change what this birth-day step is"),
    "child_mismatch": (422, "Update Baby to change the baby on this birth-day step"),
    "unsafe_reference": (422, "A private birth-day step can't link to a family visit"),
}


def _key(access) -> bytes | None:
    """The receipt key when this save is Build 85's to route privately, else None for the generic save."""
    if not access.enabled or access.client != "3" or access.target is None or access.target.space.kind != "family":
        return None
    settings = get_settings()
    return labor_hmac_key_from_settings(settings) if labor_writes_enabled(settings) else None


async def _refused(db, rejected: Build85WriteRejected | Build85NormalizeRejected, *, delete=False) -> HTTPException:
    await db.rollback()
    if rejected.reason == "access_changed":
        return AccessChanged()
    if delete and rejected.reason == "tombstoned":
        # As a generic delete of a removed row answers, so the phone doesn't hold it for a refresh.
        return HTTPException(404, "Item unavailable")
    return HTTPException(*REFUSED[rejected.reason])


def _reply(saved, access, family_space_id: UUID, family_generation: int) -> dict:
    from app.domains.baby.router import record_response

    reply = record_response(saved.original, access)
    reply.update(space_id=str(family_space_id), generation=family_generation,
                 revision=saved.mapping.wire_revision, child_id=saved.child_id)
    return reply


async def _mapped(db, access, generation: int, identifier: UUID) -> bool:
    if not await build85_mapping_storage_available(db):
        return False
    return await get_build85_mapping(
        db, app_user_id=access.actor, family_space_id=access.target.id, family_generation=generation,
        record_id=identifier) is not None


async def build85_create(db, access, generation: int, body: RecordCreate, request: Request) -> dict | None:
    """The private create's reply, or None to save generically."""
    key = _key(access)
    if key is None or build85_private_step(body.kind, body.title, body.data, body=body.body) is None:
        return None
    access.check_generation(generation)
    if access.target.role != "parent":
        raise HTTPException(403, "Only a parent can log this birth-day step")
    if not await labor_storage_available(db) or not await build85_mapping_storage_available(db):
        raise await _refused(db, Build85WriteRejected("storage_unavailable", "Private storage is not ready"))
    if await db.get(BabyRecord, body.id) is not None and not await _mapped(db, access, generation, body.id):
        # Saved before the switch, or by a newer phone: the generic save replays or refuses it, and never writes.
        return None
    submitted = await request.json()
    try:
        created = await create_build85_private_record(
            db, access, submitted, family_space_id=access.target.id, family_generation=generation, key=key,
            phase=BUILD85_PHASE, time_precision=BUILD85_TIME_PRECISION)
    except (Build85WriteRejected, Build85NormalizeRejected) as rejected:
        raise await _refused(db, rejected) from None
    await db.commit()
    return _reply(created, access, access.target.id, generation)


async def build85_edit(db, access, generation: int, identifier: UUID, body: RecordPatch) -> dict | None:
    """The mapped edit's reply, or None to edit generically."""
    key = _key(access)
    if key is None:
        return None
    access.check_generation(generation)
    if not await _mapped(db, access, generation, identifier):
        return None
    try:
        edited = await edit_build85_private_record(
            db, access, identifier, body, family_space_id=access.target.id, family_generation=generation, key=key)
    except (Build85WriteRejected, Build85NormalizeRejected) as rejected:
        raise await _refused(db, rejected) from None
    await db.commit()
    return _reply(edited, access, access.target.id, generation)


async def build85_delete(db, access, generation: int, identifier: UUID, revision: int) -> bool:
    """True once the mapped delete is done or confirmed; False to delete generically."""
    if _key(access) is None:
        return False
    access.check_generation(generation)
    if not await _mapped(db, access, generation, identifier):
        return False
    try:
        await delete_build85_private_record(
            db, access, family_space_id=access.target.id, family_generation=generation, record_id=identifier,
            expected_wire_revision=revision)
    except (Build85WriteRejected, Build85NormalizeRejected) as rejected:
        raise await _refused(db, rejected, delete=True) from None
    await db.commit()
    return True
