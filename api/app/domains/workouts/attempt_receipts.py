"""Content-free admissions shared across Workouts generations and API replicas."""

from datetime import timedelta

from fastapi import HTTPException
from sqlalchemy import (
    CheckConstraint,
    Column,
    DateTime,
    Index,
    String,
    delete,
    func,
    literal,
    select,
    union_all,
)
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
        CheckConstraint("kind IN ('import', 'coach')", name="ck_workouts_attempt_kind"),
        Index("ix_workouts_attempt_owner_kind_time", "app_user_id", "kind", "admitted_at"),
        Index("ix_workouts_attempt_expiry", "admitted_at"),
    )


SOURCES = {"import": WorkoutImport, "coach": WorkoutCoachMessage}


async def attempt_schema_present(db):
    return await optional_table_exists(db, WorkoutAttemptReceipt.__tablename__)


async def reject_erased_attempt(db, owner, kind, request_id):
    if await attempt_schema_present(db) and await db.scalar(
        select(WorkoutAttemptReceipt.request_id).where(
            WorkoutAttemptReceipt.app_user_id == owner,
            WorkoutAttemptReceipt.kind == kind,
            WorkoutAttemptReceipt.request_id == request_id,
            WorkoutAttemptReceipt.admitted_at > now() - RETENTION,
        )
    ):
        raise HTTPException(410, "This request has expired; use a new request ID")


async def record_attempt(db, owner, kind, request_id, admitted_at):
    """Stage beside the job/message while holding the AppUser lock."""
    if await attempt_schema_present(db):
        statement = insert(WorkoutAttemptReceipt).values(
            app_user_id=owner, kind=kind, request_id=request_id, admitted_at=admitted_at
        )
        await db.execute(statement.on_conflict_do_update(
            index_elements=list(WorkoutAttemptReceipt.__table__.primary_key.columns),
            set_={"admitted_at": statement.excluded.admitted_at},
            where=WorkoutAttemptReceipt.admitted_at <= admitted_at - RETENTION,
        ))


async def count_attempts(db, owner, kind, cutoff, legacy=None):
    model = SOURCES[kind]
    sources = [
        select(model.request_id.cast(String).label("request_id"),
               model.created_at.label("at"), literal(1).label("priority"))
        .where(model.app_user_id == owner)
    ]
    if await attempt_schema_present(db):
        sources.append(select(
            WorkoutAttemptReceipt.request_id.cast(String), WorkoutAttemptReceipt.admitted_at, literal(2)
        ).where(
            WorkoutAttemptReceipt.app_user_id == owner, WorkoutAttemptReceipt.kind == kind,
            WorkoutAttemptReceipt.admitted_at > now() - RETENTION,
        ))
    if legacy is not None:
        sources.append(legacy.add_columns(literal(3)))
    requests = union_all(*sources).subquery()
    # Choose the admission source before applying the window. Legacy charges
    # or provider invocations can fall on either side of the real admission.
    admitted_at = func.coalesce(*(
        func.min(requests.c.at).filter(requests.c.priority == priority)
        for priority in (1, 2, 3)
    ))
    admitted = select(admitted_at).group_by(requests.c.request_id).having(admitted_at > cutoff)
    return await db.scalar(select(func.count()).select_from(admitted.subquery()))


async def preserve_attempts(db, owner, kind):
    """Copy pre-expansion rows before destructive writes, under the owner lock."""
    if not await attempt_schema_present(db):
        return
    model = SOURCES[kind]
    cutoff = now() - RETENTION
    statement = insert(WorkoutAttemptReceipt).from_select(
        ["app_user_id", "kind", "request_id", "admitted_at"],
        select(literal(owner), literal(kind), model.request_id, func.min(model.created_at))
        .where(model.app_user_id == owner, model.created_at > cutoff)
        .group_by(model.request_id),
    )
    await db.execute(statement.on_conflict_do_update(
        index_elements=list(WorkoutAttemptReceipt.__table__.primary_key.columns),
        set_={"admitted_at": statement.excluded.admitted_at},
        where=(WorkoutAttemptReceipt.admitted_at <= cutoff) | (statement.excluded.admitted_at < WorkoutAttemptReceipt.admitted_at),
    ))


async def purge_attempts(db):
    if await attempt_schema_present(db):
        await db.execute(delete(WorkoutAttemptReceipt).where(WorkoutAttemptReceipt.admitted_at <= now() - RETENTION))
