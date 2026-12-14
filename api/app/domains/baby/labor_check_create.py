"""Locked create of a capable client's file-free private Check as its author's personal original (#1114).

Nothing here reads a flag. ``POST /labor/checks`` in ``labor_router``, only for a capable
``X-Baby-Labor: 1`` client with private-create protection, calls ``access_for(db, actor, client="3",
space_id=child_space, generation=..., write=True)`` and then ``create_labor_check`` in the same
transaction, commits on success, and rolls back and answers from the rejection's ``reason`` otherwise.
Nothing falls back to a shared write.

Every caller must also fence the personal space: the phone sends the ``personal_space_id`` and
``personal_generation`` it saw when it queued the check, and the caller refuses unless both equal
``access.member`` after ``access_for`` has taken the write locks, even when the child is a family's.
This helper fingerprints and locks the live membership, and an erase purges receipts, so without the
fence a check queued before erasing Baby, re-enrolling and rejoining the same family generation would
be created again.

In one caller-owned transaction it:
- refuses before any lock when migration 074 is missing, and validates the request with
  ``parse_labor_check_create`` before touching storage;
- checks the ``access_for`` grants in memory, then takes the record ID advisory lock shared with Build 85
  creates, and locks only rows scoped to this author. A record ID held by anyone else, or by a Build 85
  mapping, is a conflict read without waiting on that row;
- rechecks both grants, the child and any arrival under lock with ``lock_labor_write_target``;
- on an exact retry after a lost reply returns the current original once and writes nothing, but only
  while its receipt, lifecycle, record, revision, association and anchor are all unchanged;
- otherwise inserts the personal original (``child_id`` null, ``just_me``), the personal feed touch, the
  separate association, an immutable personal revision and a content-free receipt together.
"""

from __future__ import annotations

import hmac
from collections.abc import Mapping
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any, Literal

from sqlalchemy import func, inspect, select, text
from sqlalchemy.exc import IntegrityError

from app.domains.baby.access import touch
from app.domains.baby.labor_build85_mapping import (
    BabyLaborBuild85Mapping,
    build85_mapping_storage_available,
)
from app.domains.baby.labor_check_input import LaborCheckCreateInput, parse_labor_check_create
from app.domains.baby.labor_storage import (
    BabyLaborAssociation,
    BabyLaborReceipt,
    BabyLaborRevision,
    append_labor_revision,
    classify_receipt_replay,
    labor_storage_available,
    record_operation_receipt,
    upsert_labor_association,
)
from app.domains.baby.labor_write_target import (
    LaborWriteTargetRejected,
    _live_grants,
    lock_labor_write_target,
)
from app.domains.baby.lifecycle import digest, now
from app.domains.baby.models import BabyRecord

RejectReason = Literal["conflict", "stale"]
# Constraints a concurrent writer can win between our checks and the insert.
RACE_CONSTRAINTS = frozenset({"baby_records_pkey", "baby_labor_associations_pkey", "uq_baby_labor_receipts_op"})


class LaborCheckCreateRejected(ValueError):
    """A private check create or retry that must not proceed. No content or foreign row is described."""

    def __init__(self, reason: RejectReason):
        super().__init__("This check ID or operation is already in use" if reason == "conflict"
                         else "This check changed since it was saved")
        self.reason = reason


@dataclass(frozen=True)
class LaborCheckCreated:
    """The author's personal original, its separate association and its content-free receipt."""

    outcome: Literal["created", "replay"]
    original: BabyRecord
    association: BabyLaborAssociation
    receipt: BabyLaborReceipt


@asynccontextmanager
async def _create_insert(db):
    async with db.begin_nested():
        try:
            yield
            await db.flush()
        except IntegrityError as exc:
            cause = exc.orig.__cause__
            if (getattr(cause, "sqlstate", None) != "23505"
                    or getattr(cause, "constraint_name", None) not in RACE_CONSTRAINTS):
                raise
            raise LaborCheckCreateRejected("conflict") from None


async def _lock_own_state(db, *, actor: str, personal, parsed: LaborCheckCreateInput):
    """Lock this author's record, association and receipt. Never wait on a row someone else owns."""
    record_id = parsed.record.id
    # Same key as lock_build85_create, so both private creators serialize on one record ID.
    await db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
                     {"key": f"baby:build85:create:{record_id}"})
    owner = (await db.execute(select(BabyRecord.app_user_id, BabyRecord.space_id, BabyRecord.generation)
                              .where(BabyRecord.id == record_id))).first()
    if owner is not None and tuple(owner) != (actor, personal.id, personal.generation):
        raise LaborCheckCreateRejected("conflict")
    if await build85_mapping_storage_available(db) and await db.scalar(
            select(func.count()).where(BabyLaborBuild85Mapping.record_id == record_id)):
        raise LaborCheckCreateRejected("conflict")
    original = await db.scalar(select(BabyRecord).where(
        BabyRecord.id == record_id, BabyRecord.app_user_id == actor,
        BabyRecord.space_id == personal.id, BabyRecord.generation == personal.generation,
    ).with_for_update().execution_options(populate_existing=True))
    if owner is not None and original is None:
        raise LaborCheckCreateRejected("conflict")
    association = await db.scalar(select(BabyLaborAssociation).where(
        BabyLaborAssociation.record_id == record_id, BabyLaborAssociation.app_user_id == actor,
    ).with_for_update().execution_options(populate_existing=True))
    receipt = await db.scalar(select(BabyLaborReceipt).where(
        BabyLaborReceipt.app_user_id == actor, BabyLaborReceipt.generation == personal.generation,
        BabyLaborReceipt.operation_id == parsed.operation_id,
    ).with_for_update().execution_options(populate_existing=True))
    return original, association, receipt


async def _check_replay(db, parsed: LaborCheckCreateInput, *, personal, original, association, receipt):
    """The receipt still acknowledges exactly the current, unchanged original and association."""
    if (receipt.operation_kind != "create" or receipt.record_id != parsed.record.id
            or not hmac.compare_digest(receipt.request_fingerprint, parsed.request_fingerprint)):
        raise LaborCheckCreateRejected("conflict")
    if original is None or association is None:
        raise LaborCheckCreateRejected("stale")
    decision = classify_receipt_replay(
        receipt, request_fingerprint=parsed.request_fingerprint, operation_kind="create",
        active_lifecycle_id=association.lifecycle_id, record_deleted=original.deleted_at is not None)
    wanted = parsed.association
    if (decision.outcome != "replay" or receipt.record_id != original.id or receipt.space_id != personal.id
            or original.revision != receipt.result_revision or original.child_id is not None
            or association.revision != 1 or association.personal_space_id != personal.id
            or association.personal_generation != personal.generation
            or (association.child_id, association.child_space_id, association.child_generation,
                association.visit_id, association.phase, association.time_precision)
            != (wanted.child_id, wanted.child_space_id, wanted.child_generation,
                wanted.visit_id, wanted.phase, wanted.time_precision)):
        raise LaborCheckCreateRejected("stale")
    latest = (await db.execute(
        select(BabyLaborRevision.lifecycle_id, BabyLaborRevision.revision)
        .where(BabyLaborRevision.record_id == original.id)
        .order_by(BabyLaborRevision.revision.desc(), BabyLaborRevision.created_at.desc()).limit(1))).first()
    if latest is None or tuple(latest) != (receipt.lifecycle_id, receipt.result_revision):
        raise LaborCheckCreateRejected("stale")


def _revision_snapshot(parsed: LaborCheckCreateInput) -> dict[str, Any]:
    """The personal history of this save. Its zone and precision, never a child, visit or family space."""
    return {
        **parsed.record.model_dump(mode="json", exclude={"id", "child_id"}),
        "event_timezone": parsed.event_timezone,
        "phase": parsed.association.phase,
        "time_precision": parsed.association.time_precision,
    }


async def create_labor_check(db, access, submitted: Mapping[str, Any], *,
                             key: bytes, replay_only: bool = False) -> LaborCheckCreated:
    """Create or replay a capable client's private check. ``submitted`` is the original request body."""
    if not await labor_storage_available(db):
        raise LaborWriteTargetRejected("storage_unavailable")
    member = getattr(access, "member", None)
    if member is None or inspect(member).expired_attributes:
        raise LaborWriteTargetRejected()
    actor = access.actor
    parsed = parse_labor_check_create(
        submitted, actor_id=actor, personal_space_id=member.personal_space_id,
        personal_generation=member.generation, key=key)
    link = parsed.association
    # Fail on stale or reused grants before taking any lock beyond access_for's.
    _, personal = _live_grants(db, access, actor=actor, child_space_id=link.child_space_id,
                               child_generation=link.child_generation)

    original, association, receipt = await _lock_own_state(db, actor=actor, personal=personal, parsed=parsed)
    target = await lock_labor_write_target(
        db, access, actor=actor, child_space_id=link.child_space_id, child_generation=link.child_generation,
        child_id=link.child_id, visit_id=link.visit_id, record_id=parsed.record.id)
    personal = target.personal
    if receipt is not None:
        await _check_replay(db, parsed, personal=personal, original=original,
                            association=association, receipt=receipt)
        return LaborCheckCreated("replay", original, association, receipt)
    if original is not None or association is not None:
        raise LaborCheckCreateRejected("conflict")

    # During a pause the caller may recover a committed reply, never insert a new row.
    if replay_only:
        raise LaborWriteTargetRejected("storage_unavailable")
    record = parsed.record
    async with _create_insert(db):
        stamp = now()
        original = BabyRecord(
            **record.model_dump(),
            app_user_id=actor,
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
        association = await upsert_labor_association(
            db, record_id=original.id, app_user_id=actor, personal_space_id=personal.id,
            personal_generation=personal.generation, child_id=target.child_id,
            child_space_id=target.child_space.id, child_generation=link.child_generation, visit_id=target.visit_id,
            phase=link.phase, time_precision=link.time_precision, expected_lifecycle_id=None, expected_revision=None)
        await append_labor_revision(
            db, record_id=original.id, app_user_id=actor, actor_user_id=actor, space_id=personal.id,
            generation=personal.generation, lifecycle_id=association.lifecycle_id, revision=original.revision,
            operation_id=parsed.operation_id, snapshot=_revision_snapshot(parsed))
        receipt = await record_operation_receipt(
            db, app_user_id=actor, space_id=personal.id, generation=personal.generation,
            operation_id=parsed.operation_id, operation_kind="create", fingerprint=parsed.request_fingerprint,
            record_id=original.id, lifecycle_id=association.lifecycle_id, result_revision=original.revision)
    return LaborCheckCreated("created", original, association, receipt)
