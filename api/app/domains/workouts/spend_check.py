"""Operator-only threshold delivery and daily ledger status."""

import json
from datetime import timedelta
from decimal import Decimal
from uuid import uuid4

import httpx
from sqlalchemy import (
    Column,
    Date,
    DateTime,
    ForeignKey,
    String,
    Text,
    Uuid,
    func,
    or_,
    select,
    text,
)
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import DBAPIError

from app.domains.workouts import spend

THRESHOLD = 5_000_000
BATCH_SIZE = 8
SEND_LEASE = timedelta(minutes=3)
RETRY_DELAY = timedelta(hours=2)
LAST_SUCCESS = "last_success"


class SpendDelivery(spend.SpendBase):
    __tablename__ = "workouts_ai_spend_deliveries"

    chst_day = Column(Date, ForeignKey(spend.SpendDay.chst_day), primary_key=True)
    claim_token = Column(Uuid, nullable=False)
    available_at = Column(DateTime(timezone=True), nullable=False)
    payload = Column(Text, nullable=False)
    provider_id = Column(String)


class SpendCheckState(spend.SpendBase):
    __tablename__ = "workouts_ai_spend_check_state"

    name = Column(String, primary_key=True)
    recorded_at = Column(DateTime(timezone=True), nullable=False)


async def record_checkpoint(db, name, when):
    entry = insert(SpendCheckState).values(name=name, recorded_at=when)
    await db.execute(entry.on_conflict_do_update(
        index_elements=[SpendCheckState.name],
        set_={"recorded_at": func.greatest(SpendCheckState.recorded_at, entry.excluded.recorded_at)},
    ))


def crossed():
    # Keep the literal predicate in sync with the partial index, including for prepared statements.
    return text("workouts_ai_spend_days.priced_microusd > 5000000 AND "
                "workouts_ai_spend_days.threshold_delivered_at IS NULL")


async def due_days(db, current):
    day = spend.SpendDay
    return (await db.scalars(
        select(day.chst_day).outerjoin(SpendDelivery, SpendDelivery.chst_day == day.chst_day)
        .where(crossed(), or_(SpendDelivery.available_at.is_(None), SpendDelivery.available_at <= current))
        .order_by(day.chst_day).limit(BATCH_SIZE)
    )).all()


def delivery_status(day, delivery, current):
    if day.threshold_delivered_at is not None:
        return "sent"
    if delivery is None:
        return "due" if day.priced_microusd > THRESHOLD else "below_threshold"
    if day.threshold_claimed_at is None:
        return "retry_wait" if delivery.available_at > current else "due"
    return "sending" if delivery.available_at > current else "due"


async def day_reports(db, current):
    day, attempt = spend.SpendDay, spend.SpendAttempt
    unsettled = (
        select(
            attempt.chst_day,
            func.count().filter(attempt.lease_until > current).label("pending"),
            func.count().filter(spend.overdue_attempt(current)).label("overdue"),
        )
        .where(attempt.settled_at.is_(None))
        .group_by(attempt.chst_day).subquery()
    )
    incidents = day.incident_count + func.coalesce(unsettled.c.overdue, 0)
    rows = await db.execute(
        select(day, SpendDelivery, func.coalesce(unsettled.c.pending, 0), incidents)
        .outerjoin(unsettled, unsettled.c.chst_day == day.chst_day)
        .outerjoin(SpendDelivery, SpendDelivery.chst_day == day.chst_day)
        .order_by(day.chst_day)
    )
    return [{
        "chst_day": item.chst_day.isoformat(),
        "estimated_usd": f"{Decimal(item.priced_microusd) / 1_000_000:.6f}",
        "unpriced": item.unpriced_count,
        "pending": live,
        "failed_or_overdue": failed_or_overdue,
        "marker_gap": item.marker_gap,
        "partial_coverage": item.partial_coverage,
        "incomplete": bool(item.unpriced_count or live or failed_or_overdue
                           or item.marker_gap or item.partial_coverage),
        "delivery": delivery_status(item, delivery, current),
    } for item, delivery, live, failed_or_overdue in rows]


async def claim(sessions, day, settings):
    async with sessions.begin() as db:
        await db.execute(text("SET LOCAL lock_timeout = '5s'"))
        record = await db.get(spend.SpendDay, day, with_for_update=True)
        current = spend.now()
        if record is None or record.threshold_delivered_at is not None or record.priced_microusd <= THRESHOLD:
            return None
        delivery = await db.get(SpendDelivery, day)
        if delivery is not None and delivery.available_at > current:
            return None
        if delivery is None:
            payload = json.dumps({
                "from": settings.workouts_spend_email_from.strip(),
                "to": [settings.workouts_spend_email_to.strip()],
                "subject": f"Håfa Workouts AI spend crossed $5 for {day} ChST",
                "text": f"Estimated AI spend for {day} ChST reached "
                        f"${Decimal(record.priced_microusd) / 1_000_000:.6f}. "
                        "See the Workouts AI spend check for ledger completeness.",
            })
            delivery = SpendDelivery(chst_day=day, payload=payload)
            db.add(delivery)
        record.threshold_claimed_at = current
        delivery.claim_token = uuid4()
        delivery.available_at = current + SEND_LEASE
        return delivery.claim_token, delivery.payload


async def deliver(client, sessions, day, settings, retry_delay):
    try:
        claimed = await claim(sessions, day, settings)
    except DBAPIError as error:
        if getattr(error.orig, "sqlstate", None) != "55P03":  # lock_not_available
            raise
        return "CLAIM_LOCK_TIMEOUT"
    if claimed is None:
        return None
    token, payload = claimed
    provider_id = None
    try:
        response = await client.post("https://api.resend.com/emails", content=payload.encode(), headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {settings.workouts_spend_resend_key.get_secret_value().strip()}",
            "Idempotency-Key": f"spend:{day}:crossed",
        })
        response.raise_for_status()
        value = response.json()["id"]
        if isinstance(value, str) and value.strip():
            provider_id = value
    except (httpx.HTTPError, ValueError, KeyError, TypeError):
        pass  # Provider content and credentials stay out of diagnostics.

    async with sessions.begin() as db:
        record = await db.get(spend.SpendDay, day, with_for_update=True)
        delivery = await db.get(SpendDelivery, day)
        if delivery.claim_token != token:
            return "CLAIM_LOST"
        current = spend.now()
        if provider_id is None:
            delivery.available_at = current + retry_delay
            record.threshold_claimed_at = None
            return "MAIL_FAILED"
        delivery.provider_id = provider_id
        record.threshold_delivered_at = current
    return None


async def check(sessions, settings):
    from app.domains.workouts import spend_sentry

    current = spend.now()
    coverage = settings.workouts_spend_coverage_start
    async with sessions.begin() as db:
        previous = await db.get(SpendCheckState, LAST_SUCCESS)
        await spend.lock_day(db, current.astimezone(spend.CHST).date(), coverage)
        attempt = spend.SpendAttempt
        stale = (await db.scalars(select(attempt.chst_day).where(
            spend.requires_maintenance(current),
        ).distinct().order_by(attempt.chst_day))).all()
    reconciliation = await spend_sentry.check(sessions, settings, current)
    for day in stale:
        async with sessions.begin() as db:
            await spend.check_day(db, day, coverage, current)

    async with sessions() as db:
        due = await due_days(db, current)
        remaining = await db.scalar(select(func.count()).select_from(spend.SpendDay).where(crossed())) if due else 0
    # Leave room for the queued hourly batches before a rejected claim competes again.
    retry_delay = min(timedelta(hours=12), RETRY_DELAY + timedelta(hours=max(0, (remaining - 1) // BATCH_SIZE)))
    failures = []
    async with httpx.AsyncClient(timeout=8, follow_redirects=False) as client:
        for day in due:
            if error := await deliver(client, sessions, day, settings, retry_delay):
                failures.append({"chst_day": day.isoformat(), "code": error})

    async with sessions.begin() as db:
        finished = spend.now()
        reports = await day_reports(db, finished)
        backlog = {status: sum(day["delivery"] == status for day in reports)
                   for status in ("due", "retry_wait", "sending")}
        successful = not failures and reconciliation["status"] == reconciliation["alert_filter"] == "ok"
        if successful:
            await record_checkpoint(db, LAST_SUCCESS, finished)
    return {
        "status": "ok" if successful else "failed",
        "sentry": reconciliation,
        "previous_successful_check": previous.recorded_at.isoformat() if previous else None,
        "days": reports,
        "backlog": backlog,
        "mail_failures": failures,
    }
