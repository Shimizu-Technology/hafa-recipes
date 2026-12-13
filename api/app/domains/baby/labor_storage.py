"""Isolated storage models and helpers for Håfa Baby labor groundwork (#1114).

Migration 074 creates three additive tables that are intentionally excluded from
``BABY_TABLES`` so the existing startup schema check passes before 074 is applied,
after it is applied, and after a rollback.

Contract invariants:
- Author-only personal journal originals stay in ``baby_records`` under the author's
  personal space with ``child_id = NULL`` when pointing at a family child.
- ``baby_labor_associations`` holds the separate author-scoped association projection
  (child_id, child_space_id, child_generation, nullable immutable shared arrival
  visit_id, phase, time_precision) and is never merged into generic ``data`` or
  family payloads.
- ``baby_labor_revisions`` holds append-only immutable revision snapshots with actor,
  source revision, audience, lifecycle_id, operation_id, and canonical content digest.
- ``baby_labor_receipts`` holds content-free operation replay receipts keyed uniquely
  by ``(app_user_id, generation, operation_id)`` with request fingerprint,
  lifecycle_id, and explicit retirement on delete/expire/purge.
"""

from __future__ import annotations

import hashlib
import hmac
import json
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Literal
from uuid import UUID, uuid4

from sqlalchemy import (
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
    delete,
    select,
    text,
    update,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PostgresUUID
from sqlalchemy.sql import func

from app.domains.baby.models import BabyMembership, BabyRecord, BabySpace, BabySpaceMember, Base

LABOR_CAPABILITY_HEADER = "X-Baby-Labor"
LABOR_CAPABILITY_VERSION = "1"

LABOR_PHASES = frozenset({"pre_delivery", "delivery", "postpartum", "unclassified"})
LABOR_TIME_PRECISIONS = frozenset({"exact", "approximate", "range", "unknown"})
LABOR_AUDIENCES = frozenset({"just_me", "parents", "revoked"})
LABOR_OPERATION_KINDS = frozenset({"create", "update", "delete", "restore", "share", "unshare"})

LABOR_TABLE_NAMES = (
    "baby_labor_associations",
    "baby_labor_revisions",
    "baby_labor_receipts",
)


class BabyLaborAssociation(Base):
    """Author-scoped index linking a private personal journal original to an accessible child/visit.

    Never mapped in ``BABY_TABLES`` and never stored in ``BabyRecord.data`` or family payloads.
    Hard deletion of the personal record, author account, personal space, family space, or child cascades
    this index row while leaving the personal journal original intact when family access is lost.
    Only hard deletion nulls the arrival FK. On soft deletion clear_visit_anchor must
    run explicitly. Readers must recheck live child, arrival and membership access.
    """

    __tablename__ = "baby_labor_associations"

    record_id = Column(
        PostgresUUID(as_uuid=True),
        ForeignKey("baby_records.id", ondelete="CASCADE"),
        primary_key=True,
    )
    app_user_id = Column(
        String(64),
        ForeignKey("app_users.id", ondelete="CASCADE"),
        nullable=False,
    )
    personal_space_id = Column(
        PostgresUUID(as_uuid=True),
        ForeignKey("baby_spaces.id", ondelete="CASCADE"),
        nullable=False,
    )
    personal_generation = Column(Integer, nullable=False)
    child_id = Column(
        PostgresUUID(as_uuid=True),
        ForeignKey("baby_children.id", ondelete="CASCADE"),
        nullable=False,
    )
    child_space_id = Column(
        PostgresUUID(as_uuid=True),
        ForeignKey("baby_spaces.id", ondelete="CASCADE"),
        nullable=False,
    )
    child_generation = Column(Integer, nullable=False)
    visit_id = Column(
        PostgresUUID(as_uuid=True),
        ForeignKey("baby_records.id", ondelete="SET NULL"),
        nullable=True,
    )
    phase = Column(String(24), nullable=False, default="unclassified")
    time_precision = Column(String(16), nullable=False, default="exact")
    lifecycle_id = Column(PostgresUUID(as_uuid=True), nullable=False)
    revision = Column(Integer, nullable=False, default=1)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())

    __table_args__ = (
        CheckConstraint("personal_generation > 0", name="ck_baby_labor_assoc_personal_gen"),
        CheckConstraint("child_generation > 0", name="ck_baby_labor_assoc_child_gen"),
        CheckConstraint("revision > 0", name="ck_baby_labor_assoc_revision"),
        CheckConstraint(
            "phase IN ('pre_delivery','delivery','postpartum','unclassified')",
            name="ck_baby_labor_assoc_phase",
        ),
        CheckConstraint(
            "time_precision IN ('exact','approximate','range','unknown')",
            name="ck_baby_labor_assoc_time_precision",
        ),
        CheckConstraint(
            "visit_id IS NULL OR visit_id <> record_id",
            name="ck_baby_labor_assoc_visit_not_self",
        ),
        Index(
            "ix_baby_labor_assoc_author_child",
            "app_user_id",
            "child_space_id",
            "child_generation",
            "child_id",
        ),
        Index(
            "ix_baby_labor_assoc_visit",
            "visit_id",
            postgresql_where=text("visit_id IS NOT NULL"),
        ),
        Index(
            "ix_baby_labor_assoc_personal",
            "app_user_id",
            "personal_space_id",
            "personal_generation",
        ),
    )


class BabyLaborRevision(Base):
    """Append-only immutable revision log for labor records.

    Purged automatically via ``ON DELETE CASCADE`` when the record, space, or owner account
    is physically removed. Trash expiry and Delete now leave soft-deleted records
    behind and must explicitly call purge_record_labor_state.
    """

    __tablename__ = "baby_labor_revisions"

    id = Column(PostgresUUID(as_uuid=True), primary_key=True, default=uuid4)
    record_id = Column(
        PostgresUUID(as_uuid=True),
        ForeignKey("baby_records.id", ondelete="CASCADE"),
        nullable=False,
    )
    app_user_id = Column(
        String(64),
        ForeignKey("app_users.id", ondelete="CASCADE"),
        nullable=False,
    )
    actor_user_id = Column(
        String(64),
        ForeignKey("app_users.id", ondelete="SET NULL"),
        nullable=True,
    )
    space_id = Column(
        PostgresUUID(as_uuid=True),
        ForeignKey("baby_spaces.id", ondelete="CASCADE"),
        nullable=False,
    )
    generation = Column(Integer, nullable=False)
    lifecycle_id = Column(PostgresUUID(as_uuid=True), nullable=False)
    revision = Column(Integer, nullable=False)
    source_revision = Column(Integer, nullable=True)
    audience = Column(String(24), nullable=False, default="just_me")
    operation_id = Column(String(128), nullable=False)
    content_digest = Column(String(64), nullable=False)
    snapshot = Column(JSONB, nullable=False)
    attachment_ids = Column(JSONB, nullable=False, default=list)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())

    __table_args__ = (
        UniqueConstraint("record_id", "lifecycle_id", "revision", name="uq_baby_labor_revisions_record_rev"),
        CheckConstraint("generation > 0", name="ck_baby_labor_rev_generation"),
        CheckConstraint("revision > 0", name="ck_baby_labor_rev_revision"),
        CheckConstraint("source_revision IS NULL OR source_revision > 0", name="ck_baby_labor_rev_source_rev"),
        CheckConstraint("audience IN ('just_me','parents','revoked')", name="ck_baby_labor_rev_audience"),
        CheckConstraint("length(trim(operation_id)) > 0", name="ck_baby_labor_rev_operation_id"),
        CheckConstraint("length(content_digest) = 64", name="ck_baby_labor_rev_digest_len"),
        Index("ix_baby_labor_revisions_record_latest", "record_id", "revision"),
        Index("ix_baby_labor_revisions_owner", "app_user_id", "space_id", "generation"),
    )


class BabyLaborReceipt(Base):
    """Content-free operation replay receipt for idempotent labor mutations.

    Stores only references and canonical request fingerprints—never medical text or clinical
    payloads. Uniqueness on ``(app_user_id, generation, operation_id)`` prevents
    duplicate mutations on retry or process death while enabling altered-retry rejection.
    """

    __tablename__ = "baby_labor_receipts"

    id = Column(PostgresUUID(as_uuid=True), primary_key=True, default=uuid4)
    app_user_id = Column(
        String(64),
        ForeignKey("app_users.id", ondelete="CASCADE"),
        nullable=False,
    )
    space_id = Column(
        PostgresUUID(as_uuid=True),
        ForeignKey("baby_spaces.id", ondelete="CASCADE"),
        nullable=False,
    )
    generation = Column(Integer, nullable=False)
    operation_id = Column(String(128), nullable=False)
    operation_kind = Column(String(24), nullable=False)
    request_fingerprint = Column(String(64), nullable=False)
    record_id = Column(
        PostgresUUID(as_uuid=True),
        ForeignKey("baby_records.id", ondelete="CASCADE"),
        nullable=False,
    )
    lifecycle_id = Column(PostgresUUID(as_uuid=True), nullable=False)
    source_revision = Column(Integer, nullable=True)
    result_revision = Column(Integer, nullable=False)
    audience = Column(String(24), nullable=False, default="just_me")
    status_code = Column(Integer, nullable=False, default=200)
    retired_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())

    __table_args__ = (
        UniqueConstraint(
            "app_user_id",
            "generation",
            "operation_id",
            name="uq_baby_labor_receipts_op",
        ),
        CheckConstraint("generation > 0", name="ck_baby_labor_receipt_generation"),
        CheckConstraint("length(trim(operation_id)) > 0", name="ck_baby_labor_receipt_operation_id"),
        CheckConstraint(
            "operation_kind IN ('create','update','delete','restore','share','unshare')",
            name="ck_baby_labor_receipt_kind",
        ),
        CheckConstraint("length(request_fingerprint) = 64", name="ck_baby_labor_receipt_fingerprint_len"),
        CheckConstraint(
            "source_revision IS NULL OR source_revision > 0",
            name="ck_baby_labor_receipt_source_rev",
        ),
        CheckConstraint("result_revision > 0", name="ck_baby_labor_receipt_result_rev"),
        CheckConstraint("audience IN ('just_me','parents','revoked')", name="ck_baby_labor_receipt_audience"),
        CheckConstraint("status_code BETWEEN 200 AND 299", name="ck_baby_labor_receipt_status"),
        Index("ix_baby_labor_receipts_record", "record_id", "lifecycle_id"),
        Index("ix_baby_labor_receipts_owner", "app_user_id", "space_id", "generation", "created_at"),
    )


LABOR_TABLES = (
    BabyLaborAssociation.__table__,
    BabyLaborRevision.__table__,
    BabyLaborReceipt.__table__,
)


@dataclass(frozen=True)
class LaborAssociationProjection:
    """Separate author-only projection returned alongside a private labor record."""

    child_id: UUID
    child_space_id: UUID
    child_generation: int
    access_version: int
    revision: int
    visit_id: UUID | None
    phase: str
    time_precision: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "child_id": str(self.child_id),
            "child_space_id": str(self.child_space_id),
            "child_generation": self.child_generation,
            "access_version": self.access_version,
            "revision": self.revision,
            "visit_id": str(self.visit_id) if self.visit_id is not None else None,
            "phase": self.phase,
            "time_precision": self.time_precision,
        }


@dataclass(frozen=True)
class ReplayDecision:
    """Outcome of checking a retry against an existing operation receipt."""

    outcome: Literal["new", "replay", "conflict", "retired"]
    receipt: BabyLaborReceipt | None = None
    reason: str | None = None


def labor_capability_requested(headers: Mapping[str, str] | None) -> bool:
    """Return True when additive ``X-Baby-Labor: 1`` is sent.

    Representation selector only; this header never grants access or bypasses authorization. A repeated header
    counts only when every copy agrees, so an ambiguous request gets the legacy answer.
    """
    if not headers:
        return False
    values = [value for key, value in headers.items() if key.lower() == LABOR_CAPABILITY_HEADER.lower()]
    return bool(values) and all(value.strip() == LABOR_CAPABILITY_VERSION for value in values)


def canonical_digest(payload: Mapping[str, Any]) -> str:
    """Return a deterministic 64-character SHA-256 hex digest for canonical JSON payloads."""
    def encode_extra(value):
        return dict(value) if isinstance(value, Mapping) else str(value)

    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":"), default=encode_extra).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def request_fingerprint(payload: Mapping[str, Any], *, key: bytes, space_id: UUID) -> str:
    """Bind a retry to its original space and payload using a server-held secret."""
    if not key:
        raise ValueError("A server fingerprint key is required")
    digest = canonical_digest(payload)
    return hmac.new(key, f"baby-labor-v1:{space_id}:{digest}".encode(), hashlib.sha256).hexdigest()


def normalize_operation_id(operation_id: str) -> str:
    """Validate and normalize a client/server operation ID."""
    cleaned = operation_id.strip()
    if not cleaned or len(cleaned) > 128:
        raise ValueError("operation_id must be 1..128 non-whitespace characters")
    return cleaned


def validate_association_fields(
    *,
    phase: str,
    time_precision: str,
    personal_generation: int,
    child_generation: int,
    revision: int = 1,
) -> None:
    if phase not in LABOR_PHASES:
        raise ValueError(f"Unsupported labor phase: {phase!r}")
    if time_precision not in LABOR_TIME_PRECISIONS:
        raise ValueError(f"Unsupported labor time_precision: {time_precision!r}")
    if personal_generation <= 0 or child_generation <= 0 or revision <= 0:
        raise ValueError("Generations and revision must be positive integers")


def project_association(row: BabyLaborAssociation, *, access_version: int) -> dict[str, Any]:
    """Build the separate optional ``labor_association`` projection for an authorized author."""
    return LaborAssociationProjection(
        child_id=row.child_id,
        child_space_id=row.child_space_id,
        child_generation=row.child_generation,
        access_version=access_version,
        revision=row.revision,
        visit_id=row.visit_id,
        phase=row.phase,
        time_precision=row.time_precision,
    ).to_dict()


def classify_receipt_replay(
    existing: BabyLaborReceipt | None,
    *,
    request_fingerprint: str,
    operation_kind: str,
    active_lifecycle_id: UUID,
    record_deleted: bool,
) -> ReplayDecision:
    """Evaluate a retry against an existing operation receipt.

    Callers must check live actor access and record deletion state before replaying a receipt.
    Retire earlier receipts before recording a successful delete. Only that delete
    can replay while the record is deleted, subject to the same lifecycle check.
    """
    if operation_kind not in LABOR_OPERATION_KINDS or not isinstance(active_lifecycle_id, UUID):
        raise ValueError("A known operation and current lifecycle are required")
    if existing is None:
        if record_deleted != (operation_kind == "restore"):
            return ReplayDecision(outcome="retired")
        return ReplayDecision(outcome="new")
    if existing.retired_at is not None or (record_deleted and existing.operation_kind != "delete"):
        return ReplayDecision(outcome="retired", receipt=existing, reason="receipt_retired")
    if existing.lifecycle_id != active_lifecycle_id or (existing.operation_kind == "delete" and not record_deleted):
        return ReplayDecision(
            outcome="retired",
            receipt=existing,
            reason="lifecycle_superseded",
        )
    if existing.operation_kind != operation_kind or not hmac.compare_digest(existing.request_fingerprint, request_fingerprint):
        return ReplayDecision(outcome="conflict", receipt=existing, reason="operation_id_fingerprint_mismatch")
    return ReplayDecision(outcome="replay", receipt=existing)


async def labor_storage_available(db) -> bool:
    """Return True only when all three migration 074 tables exist in ``public``."""
    for table_name in LABOR_TABLE_NAMES:
        present = await db.scalar(
            text("SELECT to_regclass(:qualified) IS NOT NULL"),
            {"qualified": f"public.{table_name}"},
        )
        if not present:
            return False
    return True


async def find_operation_receipt(
    db,
    *,
    app_user_id: str,
    generation: int,
    operation_id: str,
) -> BabyLaborReceipt | None:
    """Look up across spaces. Compare the space-bound fingerprint before replay."""
    cleaned = normalize_operation_id(operation_id)
    return await db.scalar(
        select(BabyLaborReceipt).where(
            BabyLaborReceipt.app_user_id == app_user_id,
            BabyLaborReceipt.generation == generation,
            BabyLaborReceipt.operation_id == cleaned,
        )
    )


async def record_operation_receipt(
    db,
    *,
    app_user_id: str,
    space_id: UUID,
    generation: int,
    operation_id: str,
    operation_kind: str,
    fingerprint: str,
    record_id: UUID,
    lifecycle_id: UUID,
    result_revision: int,
    source_revision: int | None = None,
    audience: str = "just_me",
    status_code: int = 200,
) -> BabyLaborReceipt:
    """Insert a content-free operation receipt within the caller's write transaction."""
    cleaned = normalize_operation_id(operation_id)
    if operation_kind not in LABOR_OPERATION_KINDS:
        raise ValueError(f"Unsupported operation_kind: {operation_kind!r}")
    if audience not in LABOR_AUDIENCES:
        raise ValueError(f"Unsupported audience: {audience!r}")
    if len(fingerprint) != 64:
        raise ValueError("request_fingerprint must be a 64-character hex digest")
    if generation <= 0 or result_revision <= 0 or (source_revision is not None and source_revision <= 0):
        raise ValueError("generation and revisions must be positive integers")
    if not 200 <= status_code <= 299:
        raise ValueError("status_code must be a 2xx HTTP status")

    receipt = BabyLaborReceipt(
        app_user_id=app_user_id,
        space_id=space_id,
        generation=generation,
        operation_id=cleaned,
        operation_kind=operation_kind,
        request_fingerprint=fingerprint,
        record_id=record_id,
        lifecycle_id=lifecycle_id,
        source_revision=source_revision,
        result_revision=result_revision,
        audience=audience,
        status_code=status_code,
    )
    db.add(receipt)
    await db.flush()
    return receipt


async def append_labor_revision(
    db,
    *,
    record_id: UUID,
    app_user_id: str,
    actor_user_id: str | None,
    space_id: UUID,
    generation: int,
    lifecycle_id: UUID,
    revision: int,
    operation_id: str,
    snapshot: Mapping[str, Any],
    attachment_ids: Sequence[str] = (),
    source_revision: int | None = None,
    audience: str = "just_me",
) -> BabyLaborRevision:
    """Append an immutable revision row; never mutates prior revisions."""
    cleaned = normalize_operation_id(operation_id)
    if audience not in LABOR_AUDIENCES:
        raise ValueError(f"Unsupported audience: {audience!r}")
    if generation <= 0 or revision <= 0 or (source_revision is not None and source_revision <= 0):
        raise ValueError("generation and revisions must be positive integers")

    normalized_attachments = [str(item) for item in attachment_ids]
    snapshot_dict = dict(snapshot)
    row = BabyLaborRevision(
        record_id=record_id,
        app_user_id=app_user_id,
        actor_user_id=actor_user_id,
        space_id=space_id,
        generation=generation,
        lifecycle_id=lifecycle_id,
        revision=revision,
        source_revision=source_revision,
        audience=audience,
        operation_id=cleaned,
        content_digest=canonical_digest(
            {"snapshot": snapshot_dict, "attachment_ids": normalized_attachments, "audience": audience}
        ),
        snapshot=snapshot_dict,
        attachment_ids=normalized_attachments,
    )
    db.add(row)
    await db.flush()
    return row


async def upsert_labor_association(
    db,
    *,
    record_id: UUID,
    app_user_id: str,
    personal_space_id: UUID,
    personal_generation: int,
    child_id: UUID,
    child_space_id: UUID,
    child_generation: int,
    visit_id: UUID | None,
    phase: str,
    time_precision: str,
    expected_lifecycle_id: UUID | None,
    expected_revision: int | None,
) -> BabyLaborAssociation:
    """Allocate a fresh lifecycle on every attach, including after detachment.

    Use the returned lifecycle for the receipt and revision log. Edits must
    present both values captured before the edit, never a freshly read pair.
    """
    if (expected_revision is None) != (expected_lifecycle_id is None):
        raise ValueError("Expected both lifecycle and revision for edits")
    if expected_revision is not None and expected_revision < 1:
        raise ValueError("Invalid association base revision")
    revision = 1 if expected_revision is None else expected_revision + 1
    validate_association_fields(
        phase=phase,
        time_precision=time_precision,
        personal_generation=personal_generation,
        child_generation=child_generation,
        revision=revision,
    )
    # A cached ORM instance may predate an unlink committed by another session.
    existing = await db.get(BabyLaborAssociation, record_id, with_for_update=True, populate_existing=True)
    timestamp = datetime.now(UTC)
    if existing is None:
        if expected_revision is not None:
            raise ValueError("Detached association or stale revision")
        existing = BabyLaborAssociation(
            record_id=record_id,
            app_user_id=app_user_id,
            personal_space_id=personal_space_id,
            personal_generation=personal_generation,
            child_id=child_id,
            child_space_id=child_space_id,
            child_generation=child_generation,
            visit_id=visit_id,
            phase=phase,
            time_precision=time_precision,
            lifecycle_id=uuid4(),
            revision=revision,
            created_at=timestamp,
            updated_at=timestamp,
        )
        db.add(existing)
    else:
        if (existing.app_user_id != app_user_id or expected_revision != existing.revision
                or existing.lifecycle_id != expected_lifecycle_id):
            raise ValueError("Invalid association owner or stale revision")
        existing.personal_space_id = personal_space_id
        existing.personal_generation = personal_generation
        existing.child_id = child_id
        existing.child_space_id = child_space_id
        existing.child_generation = child_generation
        existing.visit_id = visit_id
        existing.phase = phase
        existing.time_precision = time_precision
        existing.revision = revision
        existing.updated_at = timestamp
    await db.flush()
    return existing


async def visit_anchor_holders(db, arrival) -> list[tuple[UUID, UUID]]:
    """Only live originals whose authors can still see this arrival. Recomputed after relocking."""
    from sqlalchemy.orm import aliased

    from app.domains.baby.access import is_labor_record

    link = BabyLaborAssociation
    personal = aliased(BabySpaceMember)
    rows = await db.scalars(
        select(BabyRecord)
        .join(link, link.record_id == BabyRecord.id)
        .join(BabySpaceMember, (BabySpaceMember.space_id == link.child_space_id)
              & (BabySpaceMember.app_user_id == link.app_user_id))
        .join(personal, (personal.space_id == link.personal_space_id) & (personal.app_user_id == link.app_user_id))
        .join(BabyMembership, BabyMembership.app_user_id == link.app_user_id)
        .join(BabySpace, BabySpace.id == link.personal_space_id)
        .where(
            link.visit_id == arrival.id, link.child_id == arrival.child_id,
            BabyRecord.child_id.is_(None) | ((link.personal_space_id == link.child_space_id)
                                            & (BabyRecord.child_id == link.child_id)),
            link.child_space_id == arrival.space_id, link.child_generation == arrival.generation,
            BabySpaceMember.status == "active", BabySpaceMember.role == "parent",
            personal.status == "active", personal.role == "parent",
            BabyMembership.status == "active", BabyMembership.personal_space_id == link.personal_space_id,
            BabyMembership.generation == link.personal_generation,
            BabySpace.status == "active", BabySpace.kind == "personal", BabySpace.created_by == link.app_user_id,
            BabySpace.generation == link.personal_generation,
            BabyRecord.app_user_id == link.app_user_id, BabyRecord.space_id == link.personal_space_id,
            BabyRecord.generation == link.personal_generation, BabyRecord.deleted_at.is_(None),
        ).execution_options(populate_existing=True)
    )
    return [(row.id, row.space_id) for row in rows if is_labor_record(row)]


async def clear_visit_anchor(db, *, visit_id: UUID) -> int:
    """Remove a disappeared shared arrival anchor without reassigning another visit."""
    result = await db.execute(
        update(BabyLaborAssociation)
        .where(BabyLaborAssociation.visit_id == visit_id)
        .values(visit_id=None, revision=BabyLaborAssociation.revision + 1, updated_at=datetime.now(UTC))
    )
    return int(result.rowcount or 0)


async def detach_space_associations(
    db,
    *,
    app_user_id: str,
    child_space_id: UUID,
    child_generation: int | None = None,
) -> int:
    """Drop author associations for a revoked family space while keeping personal originals."""
    stmt = delete(BabyLaborAssociation).where(
        BabyLaborAssociation.app_user_id == app_user_id,
        BabyLaborAssociation.child_space_id == child_space_id,
    )
    if child_generation is not None:
        stmt = stmt.where(BabyLaborAssociation.child_generation == child_generation)
    result = await db.execute(stmt)
    return int(result.rowcount or 0)


async def retire_record_receipts(
    db,
    *,
    record_id: UUID,
    retired_at: datetime | None = None,
) -> int:
    """Retire prior receipts before inserting a delete receipt or changing lifecycle."""
    result = await db.execute(
        update(BabyLaborReceipt)
        .where(BabyLaborReceipt.record_id == record_id, BabyLaborReceipt.retired_at.is_(None))
        .values(retired_at=retired_at or datetime.now(UTC))
    )
    return int(result.rowcount or 0)


async def purge_record_labor_state(db, *, record_id: UUID) -> None:
    """Purge content at trash expiry, retaining retired operation IDs against retries."""
    await retire_record_receipts(db, record_id=record_id)
    await db.execute(delete(BabyLaborRevision).where(BabyLaborRevision.record_id == record_id))
    await db.execute(delete(BabyLaborAssociation).where(BabyLaborAssociation.record_id == record_id))


async def purge_user_labor_state(db, *, app_user_id: str) -> None:
    """Explicitly purge all labor storage rows owned by an erased application user."""
    await db.execute(delete(BabyLaborReceipt).where(BabyLaborReceipt.app_user_id == app_user_id))
    await db.execute(delete(BabyLaborRevision).where(BabyLaborRevision.app_user_id == app_user_id))
    await db.execute(delete(BabyLaborAssociation).where(BabyLaborAssociation.app_user_id == app_user_id))
