"""Content-free admissions shared across Workouts generations and API replicas."""

from datetime import timedelta

from fastapi import HTTPException
from sqlalchemy import Column, DateTime, Index, String, delete, func, literal, select, union_all
from sqlalchemy.dialects.postgresql import UUID, insert

from app.domains.workouts.automation_models import WorkoutCoachMessage, WorkoutImport
from app.domains.workouts.lifecycle import now, optional_table_exists
from app.domains.workouts.models import Base, owner_column

RETENTION = timedelta(hours=48)


class WorkoutAttemptReceipt(Base):
    __tablename__ = "workouts_ai_attempt_receipts"
    app_user_id = owner_column(primary_key=True)
    kind = Column(String(16), primary_key=True)
    request_id = Column(UUID(as_uuid=True), primary_key=True)
    admitted_at = Column(DateTime(timezone=True), nullable=False)
    __table_args__ = (
        Index("ix_workouts_attempt_owner_kind_time", "app_user_id", "kind", "admitted_at"),
        Index("ix_workouts_attempt_expiry", "admitted_at"),
    )


receipt = WorkoutAttemptReceipt
SOURCES = {"import": WorkoutImport, "coach": WorkoutCoachMessage}


async def attempt_schema_present(db):
    return await optional_table_exists(db, receipt.__tablename__)


async def reject_erased_attempt(db, owner, kind, request_id):
    if await attempt_schema_present(db) and await db.scalar(
        select(receipt.request_id).where(
            receipt.app_user_id == owner,
            receipt.kind == kind,
            receipt.request_id == request_id,
            receipt.admitted_at > now() - RETENTION,
        )
    ):
        raise HTTPException(410, "This request has expired; use a new request ID")


async def record_attempt(db, owner, kind, request_id, admitted_at):
    """Stage beside the job/message while holding the AppUser lock."""
    if await attempt_schema_present(db):
        statement = insert(receipt).values(
            app_user_id=owner, kind=kind, request_id=request_id, admitted_at=admitted_at
        )
        await db.execute(statement.on_conflict_do_update(
            index_elements=list(receipt.__table__.primary_key.columns),
            set_={"admitted_at": statement.excluded.admitted_at},
            where=receipt.admitted_at <= admitted_at - RETENTION,
        ))


async def count_attempts(db, owner, kind, cutoff, *legacy):
    model = SOURCES[kind]
    retained_since = now() - RETENTION
    # Group before the rolling-window filter. A charge or a second provider
    # call must not move a request with a known admission into a newer window.
    requests = union_all(
        select(model.request_id.cast(String).label("request_id"), model.created_at.label("at"))
        .where(model.app_user_id == owner, model.created_at > retained_since),
        select(receipt.request_id.cast(String), receipt.admitted_at)
        .where(receipt.app_user_id == owner, receipt.kind == kind, receipt.admitted_at > retained_since),
        *legacy,
    ).subquery()
    admitted = select(func.min(requests.c.at).label("at")).group_by(requests.c.request_id).subquery()
    return await db.scalar(select(func.count()).select_from(admitted).where(admitted.c.at > cutoff))


async def preserve_attempts(db, owner, kind):
    """Copy pre-expansion rows before destructive writes, under the owner lock."""
    if not await attempt_schema_present(db):
        return
    model = SOURCES[kind]
    cutoff = now() - RETENTION
    statement = insert(receipt).from_select(
        ["app_user_id", "kind", "request_id", "admitted_at"],
        select(literal(owner), literal(kind), model.request_id, func.min(model.created_at))
        .where(model.app_user_id == owner, model.created_at > cutoff)
        .group_by(model.request_id),
    )
    await db.execute(statement.on_conflict_do_update(
        index_elements=list(receipt.__table__.primary_key.columns),
        set_={"admitted_at": statement.excluded.admitted_at},
        where=(receipt.admitted_at <= cutoff) | (statement.excluded.admitted_at < receipt.admitted_at),
    ))


async def purge_attempts(db):
    if await attempt_schema_present(db):
        await db.execute(delete(receipt).where(receipt.admitted_at <= now() - RETENTION))
