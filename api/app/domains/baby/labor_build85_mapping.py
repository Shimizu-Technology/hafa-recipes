"""Isolated ORM model and locked helpers for Build 85 private check mappings (#1114).

Migration 075 creates one additive table intentionally excluded from ``BABY_TABLES`` so
existing startup schema checks pass before 075 is applied, after it is applied, and after
a rollback.

Contract invariants:
- Keyed by ``(app_user_id, family_space_id, family_generation, record_id)`` to the same-ID
  personal record and personal space/generation.
- Strictly content-free: stores only IDs, generations, lifecycle_id, wire/personal
  revisions, a 64-char create request HMAC, and timestamps.
- Deletion sets an irreversible ``deleted_at`` tombstone. ``personal_record_id`` uses
  ``ON DELETE SET NULL`` plus a DB guard trigger so physical removal of the personal
  ``baby_records`` row preserves the tombstone against stale Build 85 create replays.
- A Journal soft delete retires every active mapping for its record in the same transaction
  (``retire_build85_mappings_for_record()``), whatever personal revision a newer phone left,
  and restore never revives it.
- Once the personal entry or space is gone (Baby-only erasure, or a purge from Recently Deleted),
  migration 076 keeps only the retry fence: the key and ``deleted_at``. It clears the request
  HMAC, lifecycle, revisions and personal pointers, and sets both timestamps to ``deleted_at``.
  Nothing here reads those on a tombstone, so it works before and after 076.
- Account erase removes rows via ``app_user_id`` ``ON DELETE CASCADE`` and
  ``purge_user_build85_mappings()``.
- Updates and deletes verify actor, scope, active state, expected lifecycle, and both
  expected wire/personal revisions under row lock (``FOR UPDATE``) so stale overwrites
  are rejected.
"""

from __future__ import annotations

import hashlib
import hmac
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Literal
from uuid import UUID, uuid5

from sqlalchemy import (
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    delete,
    select,
    text,
)
from sqlalchemy.dialects.postgresql import UUID as PostgresUUID
from sqlalchemy.sql import func

from app.domains.baby.access import is_labor_record
from app.domains.baby.labor_storage import canonical_digest
from app.domains.baby.models import BabyRecord, BabySpace, Base

BUILD85_MAPPING_TABLE_NAME = "baby_labor_build85_mappings"


class BabyLaborBuild85Mapping(Base):
    """Durable content-free Build 85 compatibility mapping and deletion tombstone.

    Never mapped in ``BABY_TABLES``. Preserves tombstones if the underlying personal
    ``baby_records`` row is physically removed, and cascades on ``app_users`` erasure.
    """

    __tablename__ = BUILD85_MAPPING_TABLE_NAME

    app_user_id = Column(
        String(64),
        ForeignKey("app_users.id", ondelete="CASCADE"),
        primary_key=True,
    )
    family_space_id = Column(
        PostgresUUID(as_uuid=True),
        ForeignKey("baby_spaces.id", ondelete="CASCADE"),
        primary_key=True,
    )
    family_generation = Column(Integer, primary_key=True)
    record_id = Column(PostgresUUID(as_uuid=True), primary_key=True)
    personal_record_id = Column(
        PostgresUUID(as_uuid=True),
        ForeignKey("baby_records.id", ondelete="SET NULL"),
        nullable=True,
    )
    personal_space_id = Column(
        PostgresUUID(as_uuid=True),
        ForeignKey("baby_spaces.id", ondelete="SET NULL"),
        nullable=True,
    )
    # Required while the row points at an entry (``ck_baby_b85_map_live_metadata``); cleared on an erased marker.
    personal_generation = Column(Integer, nullable=True)
    lifecycle_id = Column(PostgresUUID(as_uuid=True), nullable=True)
    wire_revision = Column(Integer, nullable=True, default=1)
    personal_revision = Column(Integer, nullable=True, default=1)
    create_request_hmac = Column(String(64), nullable=True)
    deleted_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())

    __table_args__ = (
        CheckConstraint("family_generation > 0", name="ck_baby_b85_map_family_gen"),
        CheckConstraint("personal_generation > 0", name="ck_baby_b85_map_personal_gen"),
        CheckConstraint("personal_space_id <> family_space_id", name="ck_baby_b85_map_distinct_spaces"),
        CheckConstraint(
            "personal_record_id IS NULL OR personal_record_id = record_id",
            name="ck_baby_b85_map_same_record_id",
        ),
        CheckConstraint(
            "(personal_record_id IS NOT NULL AND personal_space_id IS NOT NULL) OR deleted_at IS NOT NULL",
            name="ck_baby_b85_map_tombstone_on_missing_record",
        ),
        CheckConstraint("wire_revision > 0", name="ck_baby_b85_map_wire_rev"),
        CheckConstraint("personal_revision > 0", name="ck_baby_b85_map_personal_rev"),
        CheckConstraint("create_request_hmac ~ '^[0-9a-f]{64}$'", name="ck_baby_b85_map_hmac_len"),
        CheckConstraint(
            "(personal_record_id IS NULL AND personal_space_id IS NULL) OR (personal_generation IS NOT NULL"
            " AND lifecycle_id IS NOT NULL AND wire_revision IS NOT NULL AND personal_revision IS NOT NULL"
            " AND create_request_hmac IS NOT NULL)",
            name="ck_baby_b85_map_live_metadata",
        ),
        Index(
            "ix_baby_b85_map_personal",
            "app_user_id",
            "personal_space_id",
            "personal_generation",
            "record_id",
        ),
        Index(
            "ix_baby_b85_map_personal_record",
            "personal_record_id",
            postgresql_where=text("personal_record_id IS NOT NULL"),
        ),
    )


BUILD85_MAPPING_TABLES = (BabyLaborBuild85Mapping.__table__,)


@dataclass(frozen=True)
class Build85CreateDecision:
    """Outcome of checking a Build 85 create retry against an existing mapping."""

    outcome: Literal["new", "replay", "conflict", "tombstoned"]
    mapping: BabyLaborBuild85Mapping | None = None
    reason: str | None = None


def _validate_actor_and_generations(
    *,
    app_user_id: str,
    family_generation: int,
    personal_generation: int | None = None,
) -> str:
    actor = app_user_id.strip()
    if not actor or actor != app_user_id or len(actor) > 64:
        raise ValueError("app_user_id must be a normalized 1..64 character stable ID")
    if family_generation <= 0:
        raise ValueError("family_generation must be a positive integer")
    if personal_generation is not None and personal_generation <= 0:
        raise ValueError("personal_generation must be a positive integer")
    return actor


def _validate_hmac(value: str) -> str:
    if len(value) != 64 or any(ch not in "0123456789abcdef" for ch in value):
        raise ValueError("create_request_hmac must be a 64-character hex digest")
    return value


def build85_create_request_hmac(
    payload: Mapping[str, Any],
    *,
    key: bytes,
    app_user_id: str,
    family_space_id: UUID,
    family_generation: int,
    record_id: UUID,
) -> str:
    """Bind a Build 85 create retry to its actor, original family scope, record ID, and payload."""
    if not key:
        raise ValueError("A server HMAC key is required")
    actor = _validate_actor_and_generations(app_user_id=app_user_id, family_generation=family_generation)
    digest = canonical_digest(payload)
    message = f"baby-labor-build85-create-v1:{actor}:{family_space_id}:{family_generation}:{record_id}:{digest}"
    return hmac.new(key, message.encode("utf-8"), hashlib.sha256).hexdigest()


def is_mapping_tombstoned(row: BabyLaborBuild85Mapping) -> bool:
    """Return True when the mapping is tombstoned or its personal record was physically removed."""
    return row.deleted_at is not None or row.personal_record_id is None or row.personal_space_id is None


def classify_build85_create_retry(
    existing: BabyLaborBuild85Mapping | None,
    *,
    create_request_hmac: str,
    expected_app_user_id: str,
    expected_family_space_id: UUID,
    expected_family_generation: int,
    expected_record_id: UUID,
) -> Build85CreateDecision:
    """Classify a Build 85 create retry; tombstones always block recreation."""
    _validate_hmac(create_request_hmac)
    _validate_actor_and_generations(
        app_user_id=expected_app_user_id,
        family_generation=expected_family_generation,
    )
    if existing is None:
        return Build85CreateDecision(outcome="new")
    if (
        existing.app_user_id != expected_app_user_id
        or existing.family_space_id != expected_family_space_id
        or existing.family_generation != expected_family_generation
        or existing.record_id != expected_record_id
    ):
        raise ValueError("Build 85 mapping scope mismatch")
    if is_mapping_tombstoned(existing):
        return Build85CreateDecision(
            outcome="tombstoned",
            mapping=existing,
            reason="mapping_tombstoned",
        )
    if hmac.compare_digest(existing.create_request_hmac, create_request_hmac):
        return Build85CreateDecision(outcome="replay", mapping=existing)
    return Build85CreateDecision(
        outcome="conflict",
        mapping=existing,
        reason="create_request_hmac_mismatch",
    )


async def build85_mapping_storage_available(db) -> bool:
    """Return True only when migration 075's table exists in ``public``."""
    present = await db.scalar(
        text("SELECT to_regclass(:qualified) IS NOT NULL"),
        {"qualified": f"public.{BUILD85_MAPPING_TABLE_NAME}"},
    )
    return bool(present)


async def get_build85_mapping(
    db,
    *,
    app_user_id: str,
    family_space_id: UUID,
    family_generation: int,
    record_id: UUID,
    for_update: bool = False,
) -> BabyLaborBuild85Mapping | None:
    """Fetch a Build 85 mapping by natural composite key, optionally under FOR UPDATE lock."""
    actor = _validate_actor_and_generations(app_user_id=app_user_id, family_generation=family_generation)
    return await db.get(
        BabyLaborBuild85Mapping,
        (actor, family_space_id, family_generation, record_id),
        with_for_update=for_update,
        populate_existing=True,
    )


def _check_original(original, actor, personal_space_id, personal_generation, personal_revision):
    if (original is None or original.app_user_id != actor or original.space_id != personal_space_id
            or original.generation != personal_generation or original.revision != personal_revision
            or original.deleted_at is not None or original.child_id is not None
            or not is_labor_record(original) or original.data.get("just_me") is not True):
        raise ValueError("Build 85 private original mismatch")


def unlinked_lifecycle(record_id: UUID, family_space_id: UUID, personal_space_id: UUID) -> UUID:
    """Recognize a mapping created without a child even if an association later disappears.

    Association lifecycles use random UUIDv4. This scoped UUIDv5 is only for never-linked
    creates. A mapping key cannot be reused after retirement.
    """
    return uuid5(record_id, f"baby:build85:unlinked:{family_space_id}:{personal_space_id}")


async def create_build85_mapping(
    db,
    *,
    app_user_id: str,
    family_space_id: UUID,
    family_generation: int,
    record_id: UUID,
    personal_space_id: UUID,
    personal_generation: int,
    create_request_hmac: str,
    lifecycle_id: UUID | None = None,
    wire_revision: int = 1,
    personal_revision: int = 1,
) -> BabyLaborBuild85Mapping:
    """Persist an active Build 85 mapping within the create transaction.

    Refuses to overwrite an existing active mapping or resurrect an irreversible tombstone.
    """
    actor = _validate_actor_and_generations(
        app_user_id=app_user_id,
        family_generation=family_generation,
        personal_generation=personal_generation,
    )
    _validate_hmac(create_request_hmac)
    if personal_space_id == family_space_id:
        raise ValueError("personal_space_id must differ from family_space_id")
    if wire_revision <= 0 or personal_revision <= 0:
        raise ValueError("wire_revision and personal_revision must be positive integers")

    # The caller holds the ordered grant locks. Verify the actual target before binding a retry.
    space = await db.get(BabySpace, personal_space_id, with_for_update=True, populate_existing=True)
    if (space is None or space.kind != "personal" or space.created_by != actor
            or space.status != "active" or space.generation != personal_generation):
        raise ValueError("Build 85 personal space mismatch")
    original = await db.get(BabyRecord, record_id, with_for_update=True, populate_existing=True)
    _check_original(original, actor, personal_space_id, personal_generation, personal_revision)

    existing = await get_build85_mapping(
        db,
        app_user_id=actor,
        family_space_id=family_space_id,
        family_generation=family_generation,
        record_id=record_id,
        for_update=True,
    )
    if existing is not None:
        raise ValueError("Build 85 mapping already exists or is tombstoned")

    now = datetime.now(UTC)
    row = BabyLaborBuild85Mapping(
        app_user_id=actor,
        family_space_id=family_space_id,
        family_generation=family_generation,
        record_id=record_id,
        personal_record_id=record_id,
        personal_space_id=personal_space_id,
        personal_generation=personal_generation,
        lifecycle_id=lifecycle_id or unlinked_lifecycle(record_id, family_space_id, personal_space_id),
        wire_revision=wire_revision,
        personal_revision=personal_revision,
        create_request_hmac=create_request_hmac,
        deleted_at=None,
        created_at=now,
        updated_at=now,
    )
    db.add(row)
    await db.flush()
    return row


def _require_locked_active_match(
    existing: BabyLaborBuild85Mapping | None,
    *,
    app_user_id: str,
    family_space_id: UUID,
    family_generation: int,
    record_id: UUID,
    personal_space_id: UUID,
    personal_generation: int,
    expected_lifecycle_id: UUID,
    expected_wire_revision: int,
    expected_personal_revision: int,
) -> BabyLaborBuild85Mapping:
    if existing is None:
        raise ValueError("Build 85 mapping not found")
    if is_mapping_tombstoned(existing) or existing.personal_record_id != record_id:
        raise ValueError("Build 85 mapping is tombstoned")
    if (
        existing.app_user_id != app_user_id
        or existing.family_space_id != family_space_id
        or existing.family_generation != family_generation
        or existing.record_id != record_id
        or existing.personal_space_id != personal_space_id
        or existing.personal_generation != personal_generation
    ):
        raise ValueError("Build 85 mapping actor or scope mismatch")
    if (
        existing.lifecycle_id != expected_lifecycle_id
        or existing.wire_revision != expected_wire_revision
        or existing.personal_revision != expected_personal_revision
    ):
        raise ValueError("Stale Build 85 mapping lifecycle or revision")
    return existing


def _validate_transition_inputs(
    *,
    app_user_id: str,
    family_space_id: UUID,
    family_generation: int,
    personal_space_id: UUID,
    personal_generation: int,
    expected_lifecycle_id: UUID,
    expected_wire_revision: int,
    expected_personal_revision: int,
    next_wire_revision: int | None,
    next_personal_revision: int | None,
) -> tuple[str, int, int]:
    actor = _validate_actor_and_generations(
        app_user_id=app_user_id,
        family_generation=family_generation,
        personal_generation=personal_generation,
    )
    if personal_space_id == family_space_id:
        raise ValueError("personal_space_id must differ from family_space_id")
    if not isinstance(expected_lifecycle_id, UUID):
        raise ValueError("expected_lifecycle_id must be a UUID")
    if expected_wire_revision <= 0 or expected_personal_revision <= 0:
        raise ValueError("Expected revisions must be positive integers")
    target_wire = expected_wire_revision + 1 if next_wire_revision is None else next_wire_revision
    target_personal = (
        expected_personal_revision + 1 if next_personal_revision is None else next_personal_revision
    )
    if target_wire <= expected_wire_revision or target_personal <= expected_personal_revision:
        raise ValueError("Next revisions must strictly advance expected revisions")
    return actor, target_wire, target_personal


async def advance_build85_mapping(
    db,
    *,
    app_user_id: str,
    family_space_id: UUID,
    family_generation: int,
    record_id: UUID,
    personal_space_id: UUID,
    personal_generation: int,
    expected_lifecycle_id: UUID,
    expected_wire_revision: int,
    expected_personal_revision: int,
    next_wire_revision: int | None = None,
    next_personal_revision: int | None = None,
) -> BabyLaborBuild85Mapping:
    """Atomically advance wire and personal revisions under row lock for a Build 85 PATCH."""
    return await _transition_mapping(
        db, app_user_id=app_user_id, family_space_id=family_space_id, family_generation=family_generation,
        record_id=record_id, personal_space_id=personal_space_id, personal_generation=personal_generation,
        expected_lifecycle_id=expected_lifecycle_id, expected_wire_revision=expected_wire_revision,
        expected_personal_revision=expected_personal_revision, next_wire_revision=next_wire_revision,
        next_personal_revision=next_personal_revision, deleted_at=None,
    )


async def tombstone_build85_mapping(
    db,
    *,
    app_user_id: str,
    family_space_id: UUID,
    family_generation: int,
    record_id: UUID,
    personal_space_id: UUID,
    personal_generation: int,
    expected_lifecycle_id: UUID,
    expected_wire_revision: int,
    expected_personal_revision: int,
    next_wire_revision: int | None = None,
    next_personal_revision: int | None = None,
    deleted_at: datetime | None = None,
) -> BabyLaborBuild85Mapping:
    """Irreversibly tombstone a Build 85 mapping under row lock so retries cannot recreate it."""
    return await _transition_mapping(
        db, app_user_id=app_user_id, family_space_id=family_space_id, family_generation=family_generation,
        record_id=record_id, personal_space_id=personal_space_id, personal_generation=personal_generation,
        expected_lifecycle_id=expected_lifecycle_id, expected_wire_revision=expected_wire_revision,
        expected_personal_revision=expected_personal_revision, next_wire_revision=next_wire_revision,
        next_personal_revision=next_personal_revision, deleted_at=deleted_at or datetime.now(UTC),
    )


async def _transition_mapping(
    db,
    *,
    app_user_id: str,
    family_space_id: UUID,
    family_generation: int,
    record_id: UUID,
    personal_space_id: UUID,
    personal_generation: int,
    expected_lifecycle_id: UUID,
    expected_wire_revision: int,
    expected_personal_revision: int,
    next_wire_revision: int | None = None,
    next_personal_revision: int | None = None,
    deleted_at: datetime | None = None,
) -> BabyLaborBuild85Mapping:
    """Call before changing the original, with both grant locks held in the same transaction."""
    actor, target_wire, target_personal = _validate_transition_inputs(
        app_user_id=app_user_id,
        family_space_id=family_space_id,
        family_generation=family_generation,
        personal_space_id=personal_space_id,
        personal_generation=personal_generation,
        expected_lifecycle_id=expected_lifecycle_id,
        expected_wire_revision=expected_wire_revision,
        expected_personal_revision=expected_personal_revision,
        next_wire_revision=next_wire_revision,
        next_personal_revision=next_personal_revision,
    )
    # Lock in create order before the caller mutates the original in this transaction.
    original = await db.get(BabyRecord, record_id, with_for_update=True, populate_existing=True)
    existing = await get_build85_mapping(
        db,
        app_user_id=actor,
        family_space_id=family_space_id,
        family_generation=family_generation,
        record_id=record_id,
        for_update=True,
    )
    row = _require_locked_active_match(
        existing,
        app_user_id=actor,
        family_space_id=family_space_id,
        family_generation=family_generation,
        record_id=record_id,
        personal_space_id=personal_space_id,
        personal_generation=personal_generation,
        expected_lifecycle_id=expected_lifecycle_id,
        expected_wire_revision=expected_wire_revision,
        expected_personal_revision=expected_personal_revision,
    )
    if original is None or original.revision != expected_personal_revision:
        raise ValueError("Stale or missing Build 85 personal record")
    _check_original(original, actor, personal_space_id, personal_generation, expected_personal_revision)
    now = datetime.now(UTC)
    row.wire_revision = target_wire
    row.personal_revision = target_personal
    row.deleted_at = deleted_at
    row.updated_at = now
    await db.flush()
    return row


async def retire_build85_mappings_for_record(db, record, *, at: datetime | None = None) -> int:
    """Retire a Journal entry's active mappings as it's soft deleted or restored, in the caller's transaction.

    The generic delete has already checked the entry's own revision, so this does not ask for the mapping's
    personal revision: a newer phone may have advanced only that. Build 85 writes still go through
    ``_transition_mapping`` and meet the tombstone. Lock order matches it: the record, then mappings by key.
    Before migration 075, and for anything but a Journal entry, there's nothing to retire.
    """
    if getattr(record, "kind", None) != "journal" or not await build85_mapping_storage_available(db):
        return 0
    await db.get(BabyRecord, record.id, with_for_update=True)
    rows = list(await db.scalars(
        select(BabyLaborBuild85Mapping)
        .where(BabyLaborBuild85Mapping.personal_record_id == record.id, BabyLaborBuild85Mapping.deleted_at.is_(None))
        .order_by(BabyLaborBuild85Mapping.app_user_id, BabyLaborBuild85Mapping.family_space_id,
                  BabyLaborBuild85Mapping.family_generation, BabyLaborBuild85Mapping.record_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ))
    stamp = at or datetime.now(UTC)
    for row in rows:
        row.deleted_at, row.updated_at = stamp, stamp
    if rows:
        await db.flush()
    return len(rows)


async def purge_user_build85_mappings(db, *, app_user_id: str) -> int:
    """Only for full account erasure. Baby-only erasure must retain family retry markers."""
    actor = app_user_id.strip()
    if not actor or actor != app_user_id or len(actor) > 64:
        raise ValueError("app_user_id must be a normalized 1..64 character stable ID")
    result = await db.execute(
        delete(BabyLaborBuild85Mapping).where(BabyLaborBuild85Mapping.app_user_id == actor)
    )
    return int(result.rowcount or 0)
