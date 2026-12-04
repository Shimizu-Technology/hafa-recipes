"""Exercise the production dispatch hook and ledger against disposable PostgreSQL."""
# ruff: noqa: F811 -- imported PostgreSQL fixtures

import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timedelta
from importlib import import_module

import httpx
import pytest
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai_governance import AIInvocationTracker, ai_request_context
from app.domains.workouts import spend
from app.domains.workouts.privacy import redact_workouts_event
from app.domains.workouts.spend import SpendAttempt, SpendDay
from app.models.ai import AIInvocation
from app.routers.users import delete_account
from app.services.video import video_service
from tests.test_workouts_data_integration import DATABASE_URL, data_api, user  # noqa: F401
from tests.test_workouts_provider_budgets import (  # noqa: F401
    ProductionCoachProvider,
    ProductionExtractionProvider,
    coach_response,
    mock_http_transport,
    provider_environment,
    usage_accounting,
)
from tests.workouts_provider_fakes import FakeBudget

pytestmark = pytest.mark.skipif(not DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
migration = import_module("migrations.065_add_workouts_spend")
DISPATCH = datetime(2030, 1, 2, 23, 59, 59, tzinfo=spend.CHST)
START = DISPATCH - timedelta(hours=1)


@pytest.fixture
def coverage(usage_accounting, provider_environment, monkeypatch):
    provider_environment.workouts_spend_coverage_start = START
    monkeypatch.setattr(spend, "now", lambda: DISPATCH)
    return usage_accounting


@pytest.fixture
async def ledger(coverage, data_api, provider_environment):
    await migration.run_migration(configured=provider_environment, migration_engine=data_api.engine)
    return coverage


async def call_coach(monkeypatch, at_transport=lambda: None):
    def respond(_):
        at_transport()
        return httpx.Response(200, json=coach_response())

    mock_http_transport(monkeypatch, respond)
    return await ProductionCoachProvider(development_api_key="fake", budget_guard=FakeBudget()).respond([], tools=[])


def fail_transaction(monkeypatch, sessions, number, error, *, committed=False):
    begin = sessions.begin
    calls = 0

    @asynccontextmanager
    async def transaction():
        nonlocal calls
        calls += 1
        fail = calls == number
        async with begin() as session:
            yield session
            if fail and not committed:
                raise error
        if fail and committed:
            raise error

    monkeypatch.setattr(sessions, "begin", transaction)


async def test_previous_schema_and_coverage_gate(coverage, data_api, provider_environment, monkeypatch, caplog):
    await migration.run_migration(dry_run=True, migration_engine=data_api.engine)
    await call_coach(monkeypatch)
    assert spend.MARKER_WARNING not in caplog.text
    async with coverage() as db:
        assert await db.scalar(select(func.count()).select_from(AIInvocation)) == 1
        assert not await spend.supports_spend(db)
    await migration.run_migration(configured=provider_environment, migration_engine=data_api.engine)
    monkeypatch.setattr(spend, "now", lambda: START - timedelta(seconds=1))
    await call_coach(monkeypatch)
    async with coverage() as db:
        assert await db.scalar(select(func.count()).select_from(SpendAttempt)) == 0


async def test_migration_detects_drift_and_requires_restore_point(coverage, data_api, monkeypatch, provider_environment):
    production = provider_environment.model_copy(update={"environment": "production"})
    monkeypatch.delenv("MIGRATION_065_RESTORE_POINT", raising=False)
    with pytest.raises(RuntimeError, match="MIGRATION_065_RESTORE_POINT"):
        await migration.run_migration(configured=production, migration_engine=data_api.engine)
    async with coverage.begin() as db:
        await db.execute(text("CREATE TABLE workouts_ai_spend_days (chst_day date PRIMARY KEY)"))
    with pytest.raises(RuntimeError, match="schema drift"):
        await migration.run_migration(dry_run=True, migration_engine=data_api.engine)


async def test_dispatch_failure_does_not_emit_sentry_marker_by_default(ledger, provider_environment, monkeypatch, caplog):
    assert provider_environment.workouts_spend_marker_enabled is False
    fail_transaction(monkeypatch, ledger, 1, RuntimeError("synthetic failure"))
    events = []
    monkeypatch.setattr(spend.sentry_sdk, "capture_event", events.append)

    await call_coach(monkeypatch)

    assert spend.MARKER_WARNING in caplog.text
    assert events == []
    async with ledger() as db:
        assert (await db.scalars(select(SpendDay))).one().marker_gap is True


@pytest.mark.parametrize("committed", [False, True])
@pytest.mark.parametrize("sdk_drops", [False, True])
async def test_dispatch_marker_failure_is_redacted_and_repairs_once(
    ledger, provider_environment, monkeypatch, caplog, committed, sdk_drops,
):
    provider_environment.workouts_spend_marker_enabled = True
    events, calls = [], []
    fail_transaction(monkeypatch, ledger, 1, RuntimeError("private SQL and parameters"), committed=committed)

    def capture(event):
        events.append(event)
        return None if sdk_drops else "synthetic-event-id"

    monkeypatch.setattr(spend.sentry_sdk, "capture_event", capture)
    await call_coach(monkeypatch, lambda: calls.append(True))
    assert calls == [True] and events == [{
        "message": spend.MARKER_WARNING, "level": "error",
        "tags": {"monitor": spend.MARKER_MONITOR, "chst_day": DISPATCH.date().isoformat()},
    }]
    assert spend.MARKER_WARNING in caplog.text and "private SQL" not in caplog.text
    event = events[0] | {"request": {"data": "private"}, "user": {"id": "private"},
                        "contexts": {"provider": "private"}, "breadcrumbs": ["private"]}
    assert redact_workouts_event(event) == events[0] | {"fingerprint": [spend.MARKER_MONITOR]}
    invalid = event | {"tags": {"monitor": spend.MARKER_MONITOR, "chst_day": "2030-02-31"}}
    assert redact_workouts_event(invalid) is None
    async with ledger() as db:
        day = (await db.scalars(select(SpendDay))).one()
        attempt = (await db.scalars(select(SpendAttempt))).one()
        assert (day.priced_microusd, day.marker_gap, day.incident_count) == (2, not committed, int(not committed))
        assert attempt.settled_at is not None


@pytest.mark.parametrize("committed", [False, True])
async def test_would_cross_settlement_failure_is_independent_of_provenance(ledger, monkeypatch, caplog, committed):
    async with ledger.begin() as db:
        db.add(SpendDay(chst_day=DISPATCH.date(), priced_microusd=4_999_999))
    fail_transaction(monkeypatch, ledger, 2, RuntimeError("private settlement SQL"), committed=committed)
    async def respond(_):
        async with ledger() as db:
            attempt = (await db.scalars(select(SpendAttempt))).one()
            assert attempt.settled_at is None
        return httpx.Response(200, json=coach_response())

    mock_http_transport(monkeypatch, respond)
    await ProductionCoachProvider(development_api_key="fake", budget_guard=FakeBudget()).respond([], tools=[])
    async with ledger() as db:
        day = (await db.scalars(select(SpendDay))).one()
        attempt = (await db.scalars(select(SpendAttempt))).one()
        assert (day.priced_microusd, day.incident_count) == ((5_000_001, 0) if committed else (4_999_999, 1))
        assert (attempt.settled_at is not None) == committed
        assert not day.marker_gap and not day.threshold_delivered_at
        assert (await db.scalars(select(AIInvocation))).one().estimated_cost_microusd == 2
    assert "Workouts spend settlement unavailable" in caplog.text
    assert spend.MARKER_WARNING not in caplog.text


async def test_known_usage_survives_provenance_failure(ledger, monkeypatch):
    async def fail_commit(self):
        raise RuntimeError("synthetic provenance write failure")

    monkeypatch.setattr(AsyncSession, "commit", fail_commit)
    await call_coach(monkeypatch)
    async with ledger() as db:
        day = (await db.scalars(select(SpendDay))).one()
        assert (day.priced_microusd, day.incident_count) == (2, 1)
        assert await db.scalar(select(func.count()).select_from(AIInvocation)) == 0


async def test_lease_retirement_and_pruning(ledger, monkeypatch):
    fail_transaction(monkeypatch, ledger, 1, asyncio.CancelledError(), committed=True)
    with pytest.raises(asyncio.CancelledError):
        await call_coach(monkeypatch, lambda: pytest.fail(" cancelled hook must not reach HTTP"))
    async with ledger() as db:
        assert await db.scalar(select(func.count()).select_from(SpendAttempt)) == 0

    dispatch = spend.Dispatch("workout_coach", "gpt-5.6-luna", None, DISPATCH, START)
    await dispatch.mark()
    deadline = DISPATCH + spend.LEASE
    for current, expected in [(DISPATCH, (1, 0)), (deadline, (0, 1))]:
        async with ledger.begin() as db:
            day, live = await spend.check_day(db, DISPATCH.date(), START, current)
            assert (live, day.incident_count) == expected
            assert await db.get(SpendAttempt, dispatch.marker["attempt_id"]) is not None
    monkeypatch.setattr(spend, "now", lambda: deadline + spend.RETENTION)
    await spend.maintain_spend(ledger, START)
    await dispatch.settle(2, provenance_saved=True)
    async with ledger() as db:
        day = await db.get(SpendDay, DISPATCH.date())
        assert (day.priced_microusd, day.incident_count) == (0, 1)
        assert await db.get(SpendAttempt, dispatch.marker["attempt_id"]) is None


async def test_audio_local_failure_and_mixed_pricing(ledger, provider_environment, monkeypatch, tmp_path):
    async def probe(_):
        return 61.25

    calls = []
    monkeypatch.setattr(video_service, "_get_media_duration", probe)
    mock_http_transport(monkeypatch, lambda _: calls.append(True) or httpx.Response(200, headers={"content-type": "text/plain"}, text="Transcript"))
    guard = FakeBudget()
    provider = ProductionExtractionProvider(development_api_key="fake", budget_guard=guard)
    audio = tmp_path / "test.mp3"
    from app.domains.workouts.extraction import ExtractionFailure

    with pytest.raises(ExtractionFailure, match="transcription_failed"):
        await provider.transcribe(str(audio))
    assert len(guard.reservations) == 1 and calls == []
    audio.write_bytes(b"synthetic audio")
    assert await provider.transcribe(str(audio))
    del provider_environment.ai_model_pricing["whisper-1"]
    assert await provider.transcribe(str(audio))
    async with ledger() as db:
        day = (await db.scalars(select(SpendDay))).one()
        assert (day.priced_microusd, day.unpriced_count, day.incident_count) == (6125, 1, 0)
        assert (await db.scalars(select(SpendAttempt.audio_seconds))).all() == [61.25, 61.25]


async def test_erasure_exclusion_and_late_midnight(ledger, monkeypatch):
    for capability in ("recipe_chat", "baby_ask"):
        async with AIInvocationTracker(capability=capability, primary_model="gpt-5.6-luna", prompt_version="test") as tracker:
            await tracker.mark_dispatched(None)
            tracker.succeed({"usage": {"prompt_tokens": 2, "completion_tokens": 1}})
    with ai_request_context(user_id="owner"):
        await call_coach(monkeypatch)
        async with AIInvocationTracker(
            capability="workout_coach", primary_model="gpt-5.6-luna", prompt_version="test",
            workouts_usage=True, require_dispatch=True,
        ) as tracker:
            await tracker.mark_dispatched(None)
            async with ledger() as db:
                await delete_account(db=db, user=user())
            monkeypatch.setattr(spend, "now", lambda: DISPATCH + timedelta(seconds=2))
            tracker.succeed({"usage": {"prompt_tokens": 2, "completion_tokens": 1}})

    async with ledger() as db:
        day = (await db.scalars(select(SpendDay))).one()
        assert (day.chst_day, day.priced_microusd, day.incident_count) == (DISPATCH.date(), 4, 0)
        assert day.partial_coverage
        rows = (await db.scalars(select(AIInvocation).where(AIInvocation.capability == "workout_coach"))).all()
        assert len(rows) == 1 and rows[0].user_id is None and rows[0].job_id is None
