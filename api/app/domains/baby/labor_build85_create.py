"""Locked create of a file-free Build 85 private family step as its author's personal original (#1114).

No route calls this yet. A future ``POST /records`` branch for an old Build 85 family save calls
``access_for(db, actor, client="3", space_id=family, generation=..., write=True)`` and then
``create_build85_private_record`` in the same transaction, commits on success, and rolls back and
answers from the rejection's ``reason`` otherwise. Nothing falls back to a shared write.

In one caller-owned transaction it:
- refuses, before any lock, a bare logistics step, anything not private by default, and any file;
  files wait for the private upload path, so a save with files is refused rather than stripped;
- binds the request HMAC to the original wire, then takes ``lock_build85_create``'s ordered locks;
- on an exact replay after a lost reply, returns the existing original and writes nothing;
- otherwise locks the submitted child live in the family generation, normalizes, and inserts the
  personal original, its association (no visit), the personal space touch and the mapping.

Build 85 sends no labor phase or time precision, so the caller passes both explicitly. They only
shape the association, and nothing here infers them from the step or its time.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Literal
from uuid import UUID

from sqlalchemy import select

from app.domains.baby.access import touch
from app.domains.baby.labor_build85_guard import (
    Build85WriteRejected,
    build85_create_insert,
    lock_build85_create,
)
from app.domains.baby.labor_build85_mapping import BabyLaborBuild85Mapping, create_build85_mapping
from app.domains.baby.labor_build85_normalize import (
    Build85NormalizeRejected,
    build85_original_create_hmac,
    build85_private_step,
    normalize_build85_private_create,
)
from app.domains.baby.labor_storage import (
    LABOR_PHASES,
    LABOR_TIME_PRECISIONS,
    BabyLaborAssociation,
    append_labor_revision,
    labor_storage_available,
    upsert_labor_association,
)
from app.domains.baby.labor_wire import legacy_operation_id
from app.domains.baby.lifecycle import digest, now
from app.domains.baby.models import BabyChild, BabyRecord
from app.domains.baby.schemas import RecordCreate


@dataclass(frozen=True)
class Build85PrivateCreated:
    """The author's personal original and its content-free links, created now or by the replayed request."""

    outcome: Literal["created", "replay"]
    original: BabyRecord
    mapping: BabyLaborBuild85Mapping
    association: BabyLaborAssociation | None
    child_id: UUID | None


async def _lock_live_child(db, *, child_id: UUID, family) -> UUID:
    found = await db.scalar(select(BabyChild.id).where(
        BabyChild.id == child_id, BabyChild.space_id == family.id,
        BabyChild.generation == family.generation, BabyChild.deleted_at.is_(None),
    ).with_for_update())
    if found is None:
        raise Build85WriteRejected("stale", "Build 85 child is not available in this family")
    return found


async def create_build85_private_record(
    db,
    access,
    submitted: Mapping[str, Any],
    *,
    family_space_id: UUID,
    family_generation: int,
    key: bytes,
    phase: str,
    time_precision: str,
    replay_only: bool = False,
) -> Build85PrivateCreated:
    """Create or replay a Build 85 private family step. ``submitted`` is the original ``POST /records`` body."""
    if phase not in LABOR_PHASES or time_precision not in LABOR_TIME_PRECISIONS:
        raise ValueError("Build 85 creates need an explicit supported phase and time precision")
    body = RecordCreate.model_validate(dict(submitted))
    if body.data.get("attachment_ids"):
        raise Build85NormalizeRejected("asset_translation", "Build 85 private saves with files are not supported yet")
    if build85_private_step(body.kind, body.title, body.data, body=body.body) is None:
        raise Build85NormalizeRejected("not_private_step", "Only a private-default birth-day step is created privately")
    if not await labor_storage_available(db):
        raise Build85WriteRejected("storage_unavailable", "Build 85 private checks need migration 074")
    request_hmac = build85_original_create_hmac(
        submitted, actor_id=access.actor, family_space_id=family_space_id,
        family_generation=family_generation, key=key)
    locked = await lock_build85_create(
        db, access, family_space_id=family_space_id, family_generation=family_generation,
        record_id=body.id, create_request_hmac=request_hmac)
    if locked.outcome == "replay":
        association = locked.association
        return Build85PrivateCreated("replay", locked.original, locked.mapping, association,
                                     association.child_id if association else None)

    if replay_only:
        raise Build85WriteRejected("storage_unavailable", "Private creates are paused")
    family, personal = locked.family, locked.personal
    child_id = None if body.child_id is None else await _lock_live_child(db, child_id=body.child_id, family=family)
    normalized = normalize_build85_private_create(
        submitted, actor_id=access.actor, family_space_id=family_space_id, family_generation=family_generation,
        key=key, validated_child_id=child_id)
    record = normalized.record
    association = None
    async with build85_create_insert(db):
        stamp = now()
        original = BabyRecord(
            **record.model_dump(),
            app_user_id=access.actor,
            space_id=personal.id,
            generation=personal.generation,
            revision=1,
            creation_hash=digest(record.model_dump(mode="json")),
            created_at=stamp,
            updated_at=stamp,
        )
        db.add(original)
        await touch(original, personal)
        await db.flush()
        if child_id is not None:
            association = await upsert_labor_association(
                db, record_id=original.id, app_user_id=access.actor, personal_space_id=personal.id,
                personal_generation=personal.generation, child_id=child_id, child_space_id=family.id,
                child_generation=family.generation, visit_id=None, phase=phase, time_precision=time_precision,
                expected_lifecycle_id=None, expected_revision=None)
        mapping = await create_build85_mapping(
            db, app_user_id=access.actor, family_space_id=family_space_id, family_generation=family_generation,
            record_id=original.id, personal_space_id=personal.id, personal_generation=personal.generation,
            create_request_hmac=normalized.create_request_hmac,
            lifecycle_id=association.lifecycle_id if association else None)
        # Family deletion cascades the mapping, association and family-scoped receipts.
        # Keep the original audience in personal history without copying clinical or family data.
        await append_labor_revision(
            db, record_id=original.id, app_user_id=access.actor, actor_user_id=access.actor,
            space_id=personal.id, generation=personal.generation, lifecycle_id=mapping.lifecycle_id,
            revision=original.revision, operation_id=legacy_operation_id("create", record_id=original.id),
            snapshot={"just_me": True})
    return Build85PrivateCreated("created", original, mapping, association, child_id)
