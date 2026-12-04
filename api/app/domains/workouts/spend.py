"""Account-independent Workouts provider spend and dispatch evidence."""

import asyncio
import logging
from datetime import date, datetime, timedelta, timezone
from uuid import uuid4
from zoneinfo import ZoneInfo

import sentry_sdk
from sqlalchemy import (
    BigInteger,
    Boolean,
    Column,
    Date,
    DateTime,
    Double,
    ForeignKey,
    Index,
    String,
    Uuid,
    delete,
    func,
    or_,
    select,
    text,
    update,
)
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import declarative_base

from app import db as database

SpendBase = declarative_base()
CHST = ZoneInfo("Pacific/Guam")
# The longest provider operation is bounded to 130s. Leave room for finalization.
LEASE = timedelta(seconds=160)
RETENTION = timedelta(days=2)
WRITE_TIMEOUT = 3
MARKER_WARNING = "Workouts spend dispatch marker unavailable"
MARKER_MONITOR = "workouts-spend-marker"
logger = logging.getLogger("hafa.ai")


class SpendDay(SpendBase):
    __tablename__ = "workouts_ai_spend_days"

    chst_day = Column(Date, primary_key=True)
    priced_microusd = Column(BigInteger, nullable=False, server_default=text("0"))
    unpriced_count = Column(BigInteger, nullable=False, server_default=text("0"))
    incident_count = Column(BigInteger, nullable=False, server_default=text("0"))
    marker_gap = Column(Boolean, nullable=False, server_default=text("false"))
    partial_coverage = Column(Boolean, nullable=False, server_default=text("false"))
    threshold_claimed_at = Column(DateTime(timezone=True))
    threshold_delivered_at = Column(DateTime(timezone=True))
    last_checked_at = Column(DateTime(timezone=True))


class SpendAttempt(SpendBase):
    __tablename__ = "workouts_ai_spend_attempts"

    attempt_id = Column(Uuid, primary_key=True)
    chst_day = Column(Date, ForeignKey(SpendDay.chst_day), nullable=False)
    dispatched_at = Column(DateTime(timezone=True), nullable=False)
    capability = Column(String(32), nullable=False)
    model = Column(String(96), nullable=False)
    audio_seconds = Column(Double)
    lease_until = Column(DateTime(timezone=True), nullable=False)
    settled_at = Column(DateTime(timezone=True))
    incident = Column(Boolean, nullable=False, server_default=text("false"))

    __table_args__ = (Index("ix_workouts_ai_spend_attempts_day_lease", "chst_day", "lease_until"),)


class SpendCheckState(SpendBase):
    __tablename__ = "workouts_ai_spend_check_state"

    name = Column(String, primary_key=True)
    recorded_at = Column(DateTime(timezone=True), nullable=False)


async def record_checkpoint(db, name, when):
    entry = insert(SpendCheckState).values(name=name, recorded_at=when)
    await db.execute(entry.on_conflict_do_update(
        index_elements=[SpendCheckState.name],
        set_={"recorded_at": func.greatest(SpendCheckState.recorded_at, entry.excluded.recorded_at)},
    ))


def parse_chst_day(value):
    if not isinstance(value, str) or len(value) != 10:
        return None
    try:
        day = date.fromisoformat(value)
    except ValueError:
        return None
    return day if day.isoformat() == value else None


def now():
    return datetime.now(timezone.utc)


async def supports_spend(db):
    if "workouts_spend_supported" not in db.info:
        db.info["workouts_spend_supported"] = await db.scalar(text("""
            SELECT to_regclass('workouts_ai_spend_days') IS NOT NULL
               AND to_regclass('workouts_ai_spend_attempts') IS NOT NULL
        """))
    return db.info["workouts_spend_supported"]


async def lock_day(db, day, coverage_start):
    start = coverage_start.astimezone(CHST)
    await db.execute(insert(SpendDay).values(
        chst_day=day, partial_coverage=day == start.date() and start.time() != datetime.min.time(),
    ).on_conflict_do_nothing())
    # Refresh from the locked row; a session that loaded this day earlier would otherwise keep stale counts.
    return await db.get(SpendDay, day, with_for_update=True, populate_existing=True)


class Dispatch:
    def __init__(self, capability, model, audio_seconds, dispatched_at, coverage_start, *, emit_marker=False):
        self.emit_marker = emit_marker
        self.coverage_start = coverage_start
        self.marker = dict(
            attempt_id=uuid4(), chst_day=dispatched_at.astimezone(CHST).date(),
            dispatched_at=dispatched_at, capability=capability, model=model,
            audio_seconds=audio_seconds, lease_until=dispatched_at + LEASE,
        )
        self.available = True

    async def mark(self):
        try:
            async with asyncio.timeout(WRITE_TIMEOUT), database.AsyncSessionLocal.begin() as db:
                self.available = await supports_spend(db)
                if self.available:
                    await lock_day(db, self.marker["chst_day"], self.coverage_start)
                    await db.execute(insert(SpendAttempt).values(**self.marker).on_conflict_do_nothing())
        except Exception:
            logger.warning(MARKER_WARNING)
            if self.emit_marker:
                try:
                    sentry_sdk.capture_event({
                        "message": MARKER_WARNING, "level": "error",
                        "tags": {"monitor": MARKER_MONITOR, "chst_day": self.marker["chst_day"].isoformat()},
                    })
                except Exception:
                    pass  # SDK failure or a dropped event cannot affect dispatch.

    async def retire(self):
        """Discard evidence when cancellation prevented returning from the request hook."""
        if not self.available:
            return
        try:
            async with asyncio.timeout(WRITE_TIMEOUT), database.AsyncSessionLocal.begin() as db:
                if await supports_spend(db):
                    day = await lock_day(db, self.marker["chst_day"], self.coverage_start)
                    incident = await db.scalar(delete(SpendAttempt).where(
                        SpendAttempt.attempt_id == self.marker["attempt_id"],
                    ).returning(SpendAttempt.incident))
                    day.incident_count -= int(bool(incident))
        except Exception:
            logger.warning("Workouts spend marker retirement unavailable")

    async def settle(self, cost, *, provenance_saved):
        if not self.available:
            return
        try:
            await self._finish(cost, incident=not provenance_saved, settle=True)
        except Exception:
            logger.warning("Workouts spend settlement unavailable")
            try:
                await self._finish(None, incident=True, settle=False)
            except Exception:
                logger.warning("Workouts spend incident write unavailable")

    async def _finish(self, cost, *, incident, settle):
        async with asyncio.timeout(WRITE_TIMEOUT), database.AsyncSessionLocal.begin() as db:
            if not await supports_spend(db):
                return
            day = await lock_day(db, self.marker["chst_day"], self.coverage_start)
            attempt = await db.get(SpendAttempt, self.marker["attempt_id"], with_for_update=True)
            current = now()
            if attempt is None:
                if self.marker["lease_until"] <= current - RETENTION:
                    return  # A replay beyond journal retention cannot recreate a pruned marker.
                attempt = SpendAttempt(**self.marker, incident=False)
                db.add(attempt)
                day.marker_gap = True
                incident = True
            if attempt.settled_at is not None:
                return  # Also covers a commit whose acknowledgement was lost.
            if not attempt.incident and (incident or attempt.lease_until <= current):
                attempt.incident = True
                day.incident_count += 1
            if settle:
                attempt.settled_at = current
                day.priced_microusd += cost or 0
                day.unpriced_count += int(cost is None)


def overdue_attempt(current):
    return (
        (SpendAttempt.lease_until <= current) & SpendAttempt.settled_at.is_(None)
        & SpendAttempt.incident.is_(False)
    )


def requires_maintenance(current):
    return or_(SpendAttempt.lease_until <= current - RETENTION, overdue_attempt(current))


async def check_day(db, day, coverage_start, current):
    """Fold expiring evidence under the day lock and return the day and live pending count."""
    record = await lock_day(db, day, coverage_start)
    attempts = SpendAttempt.chst_day == day
    pending = SpendAttempt.settled_at.is_(None)
    expired = await db.execute(update(SpendAttempt).where(
        attempts, overdue_attempt(current),
    ).values(incident=True))
    record.incident_count += expired.rowcount
    await db.execute(delete(SpendAttempt).where(
        attempts, SpendAttempt.lease_until <= current - RETENTION,
    ))
    record.last_checked_at = max(record.last_checked_at or current, current)
    live = await db.scalar(select(func.count()).select_from(SpendAttempt).where(
        attempts, pending, SpendAttempt.lease_until > current,
    ))
    return record, live


async def maintain_spend(sessions, coverage_start):
    if coverage_start is None or (current := now()) < coverage_start:
        return
    async with asyncio.timeout(WRITE_TIMEOUT), sessions.begin() as db:
        if not await supports_spend(db):
            return
        days = (await db.scalars(select(SpendAttempt.chst_day).where(requires_maintenance(current)).distinct().order_by(SpendAttempt.chst_day).limit(7))).all()
        await lock_day(db, current.astimezone(CHST).date(), coverage_start)
    for day in days:
        async with asyncio.timeout(WRITE_TIMEOUT), sessions.begin() as db:
            await check_day(db, day, coverage_start, current)
