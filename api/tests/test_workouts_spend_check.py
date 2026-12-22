"""Exercise the internal endpoint with PostgreSQL and a fake Resend transport."""
# ruff: noqa: F811 -- imported PostgreSQL fixture

import asyncio
import json
from datetime import datetime, timedelta
from importlib import import_module
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
from pydantic import SecretStr
from sqlalchemy import text

from app.ai_governance import current_ai_context
from app.domains.workouts import spend, spend_check, spend_sentry
from app.routers import workouts_spend
from tests.test_workouts_data_integration import DATABASE_URL, data_api, settings  # noqa: F401
from tests.test_workouts_spend import DISPATCH, migration

PATH = "/internal/workouts-ai-spend/check"
AUTH = {"Authorization": "Bearer test-spend"}
HTTP_CLIENT = httpx.AsyncClient
SENTRY_CHECK = spend_sentry.check
delivery_migration = import_module("migrations.067_add_workouts_spend_delivery")


@pytest.fixture
async def monitor(data_api, monkeypatch):
    config = settings(
        workouts_spend_check_token="test-spend",
        workouts_spend_resend_key="fake-resend",
        workouts_spend_email_from="send@example.test",
        workouts_spend_email_to="receive@example.test",
        workouts_spend_coverage_start=DISPATCH - timedelta(days=60),
    )
    await migration.run_migration(configured=config, migration_engine=data_api.engine)
    await delivery_migration.run_migration(configured=config, migration_engine=data_api.engine)
    # The active chain must still recognize the expanded ledger on future releases.
    await migration.run_migration(configured=config, migration_engine=data_api.engine)
    await delivery_migration.run_migration(configured=config, migration_engine=data_api.engine)
    data_api.app.include_router(workouts_spend.router)
    monkeypatch.setattr(workouts_spend, "AsyncSessionLocal", data_api.sessions)
    monkeypatch.setattr(workouts_spend, "get_settings", lambda: config)
    async def reconciled(*_):
        return {"status": "ok", "through": None, "alert_filter": "ok"}

    monkeypatch.setattr(spend_sentry, "check", reconciled)
    fixture = SimpleNamespace(api=data_api, config=config, now=DISPATCH)
    monkeypatch.setattr(spend, "now", lambda: fixture.now)

    def transport(handler):
        monkeypatch.setattr(spend_check.httpx, "AsyncClient", lambda **kwargs: HTTP_CLIENT(
            transport=httpx.MockTransport(handler), **kwargs,
        ))

    fixture.transport = transport
    return fixture


@pytest.mark.skipif(not DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize(("secret", "authorization", "path", "body", "status"), [
    (None, AUTH, PATH, None, 503),
    ("  ", AUTH, PATH, None, 503),
    ("test-spend", {}, PATH, None, 401),
    ("test-spend", {"Authorization": "Bearer wrong"}, PATH, None, 401),
    ("test-spend", AUTH, PATH + "?x", None, 400),
    ("test-spend", AUTH, PATH, b"{}", 400),
])
async def test_endpoint_rejects_invalid_auth_or_input(monitor, monkeypatch, secret, authorization, path, body, status):
    async def unexpected_check(*args):
        pytest.fail("Rejected requests must not reach the spend check")

    monkeypatch.setattr(spend_check, "check", unexpected_check)
    monitor.config.workouts_spend_check_token = None if secret is None else SecretStr(secret)
    response = await monitor.api.client.post(path, headers=authorization, content=body)
    assert (response.status_code, response.headers["Cache-Control"]) == (status, "no-store")
    assert PATH not in monitor.api.app.openapi()["paths"]


@pytest.mark.skipif(not DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_overlap_and_a_gap_during_sending(monitor):
    day = monitor.now.date()
    async with monitor.api.sessions.begin() as db:
        db.add(spend.SpendDay(chst_day=day, priced_microusd=5_000_001))
    started, release = asyncio.Event(), asyncio.Event()
    sends = []

    async def send(request):
        sends.append(request)
        started.set()
        await release.wait()
        return httpx.Response(200, json={"id": "provider-id"})

    monitor.transport(send)
    initial = asyncio.create_task(monitor.api.client.post(PATH, headers=AUTH))
    try:
        await asyncio.wait_for(started.wait(), 2)
        async with monitor.api.sessions.begin() as db:
            record = await db.get(spend.SpendDay, day, with_for_update={"nowait": True})
            record.unpriced_count = 1
            db.add(spend.SpendAttempt(
                attempt_id=uuid4(), chst_day=day, dispatched_at=monitor.now - timedelta(minutes=5),
                lease_until=monitor.now - timedelta(minutes=1), capability="coach", model="test",
            ))
        overlap = await asyncio.wait_for(monitor.api.client.post(PATH, headers=AUTH), 7)
        snapshot = overlap.json()["days"][0]
        assert overlap.status_code == 200
        assert snapshot["delivery"] == "sending"
        assert snapshot["failed_or_overdue"] == snapshot["unpriced"] == 1
        assert snapshot["incomplete"] is True
    finally:
        release.set()
        completed = await asyncio.wait_for(initial, 7)
    assert completed.headers["Cache-Control"] == "no-store"
    report = completed.json()["days"][0]
    assert report["delivery"] == "sent"
    assert report.keys() == {
        "chst_day", "estimated_usd", "unpriced", "pending", "failed_or_overdue",
        "marker_gap", "partial_coverage", "incomplete", "delivery",
    }
    assert all(value not in completed.text for value in (
        "provider-id", "send@example.test", "receive@example.test", "test-spend", "fake-resend",
    ))
    assert json.loads(sends[0].content)["text"].find("5.000001") >= 0
    assert len(sends) == 1
    async with monitor.api.sessions() as db:
        assert (await db.get(spend_check.SpendDelivery, day)).provider_id == "provider-id"


@pytest.mark.skipif(not DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_missed_checks_old_late_crossing_and_bounded_catchup(monitor, monkeypatch):
    monkeypatch.setattr(spend_check, "BATCH_SIZE", 1)
    old, later = monitor.now.date() - timedelta(days=12), monitor.now.date() - timedelta(days=5)
    after_later = later + timedelta(days=1)
    async with monitor.api.sessions.begin() as db:
        db.add_all([
            spend.SpendDay(chst_day=old, priced_microusd=5_000_000, unpriced_count=1),
            spend.SpendDay(chst_day=later, priced_microusd=5_000_001),
            spend.SpendDay(chst_day=after_later, priced_microusd=5_000_001),
        ])

    sends = []

    def send(request):
        sends.append(request.headers["Idempotency-Key"])
        if len(sends) == 1:
            return httpx.Response(422, text="private details")
        return httpx.Response(200, json={"id": "provider-id"})

    monitor.transport(send)
    first = (await monitor.api.client.post(PATH, headers=AUTH)).json()
    assert first["days"][0]["incomplete"] is True
    assert first["mail_failures"] == [{"chst_day": later.isoformat(), "code": "MAIL_FAILED"}]
    async with monitor.api.sessions.begin() as db:
        rejected = await db.get(spend_check.SpendDelivery, later)
        assert rejected.available_at == monitor.now + timedelta(hours=3)
        (await db.get(spend.SpendDay, old)).priced_microusd += 1
    second = (await monitor.api.client.post(PATH, headers=AUTH)).json()
    assert second["backlog"]["retry_wait"] == 1
    assert second["previous_successful_check"] is None
    prior_success = monitor.now
    monitor.now += timedelta(days=3)
    middle = monitor.now.date() - timedelta(days=2)
    async with monitor.api.sessions.begin() as db:
        db.add(spend.SpendDay(chst_day=middle, priced_microusd=5_001_000))
    third = (await monitor.api.client.post(PATH, headers=AUTH)).json()
    assert datetime.fromisoformat(third["previous_successful_check"]) == prior_success
    assert third["backlog"]["due"] == 2
    assert (await monitor.api.client.post(PATH, headers=AUTH)).json()["backlog"]["due"] == 1
    last = (await monitor.api.client.post(PATH, headers=AUTH)).json()
    assert last["backlog"] == {"due": 0, "retry_wait": 0, "sending": 0}
    assert sends == [f"spend:{day}:crossed" for day in (later, old, later, after_later, middle)]


@pytest.mark.skipif(not DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_expired_ambiguous_delivery_reuses_frozen_payload(monitor):
    day = monitor.now.date()
    async with monitor.api.sessions.begin() as db:
        db.add(spend.SpendDay(chst_day=day, priced_microusd=5_500_000))
    sends = []

    def accepted_then_interrupted(request):
        sends.append((request.headers["Idempotency-Key"], request.content))
        raise asyncio.CancelledError()

    monitor.transport(accepted_then_interrupted)
    with pytest.raises(asyncio.CancelledError):
        await monitor.api.client.post(PATH, headers=AUTH)
    monitor.now += spend_check.SEND_LEASE
    async with monitor.api.sessions.begin() as db:
        (await db.get(spend.SpendDay, day)).priced_microusd = 9_500_000

    def replay(request):
        sends.append((request.headers["Idempotency-Key"], request.content))
        return httpx.Response(200, json={"id": "original-id"})

    original_sender = monitor.config.workouts_spend_email_from
    monitor.config.workouts_spend_email_from = "new-sender@example.test"
    monitor.transport(replay)
    assert (await monitor.api.client.post(PATH, headers=AUTH)).status_code == 200
    assert sends[0] == sends[1]
    assert json.loads(sends[1][1])["from"] == original_sender
    assert sends[0][0] == f"spend:{day}:crossed"


@pytest.mark.skipif(not DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_attempt_expiring_during_delivery_is_reported_as_overdue(monitor):
    day = monitor.now.date()
    async with monitor.api.sessions.begin() as db:
        db.add(spend.SpendDay(chst_day=day, priced_microusd=5_000_001))
        await db.flush()
        db.add(spend.SpendAttempt(
            attempt_id=uuid4(), chst_day=day, dispatched_at=monitor.now,
            lease_until=monitor.now + timedelta(seconds=1), capability="coach", model="test",
        ))

    def send(request):
        assert current_ai_context().route == PATH
        monitor.now += timedelta(seconds=1)
        return httpx.Response(200, json={"id": "provider-id"})

    monitor.transport(send)
    response = await monitor.api.client.post(PATH, headers=AUTH)
    assert response.status_code == 200
    report = response.json()["days"][0]
    assert report["pending"] == 0
    assert report["failed_or_overdue"] == 1
    assert report["incomplete"] is True


@pytest.mark.skipif(not DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize("hold_until_timeout", [False, True])
async def test_locked_crossed_day_delivers_or_reports_timeout(monitor, hold_until_timeout):
    day = monitor.now.date() - timedelta(days=1)
    async with monitor.api.sessions.begin() as db:
        db.add(spend.SpendDay(chst_day=day, priced_microusd=5_000_001))
    sends = []

    def send(request):
        sends.append(request.headers["Idempotency-Key"])
        return httpx.Response(200, json={"id": "provider-id"})

    monitor.transport(send)
    # Drain the request before fixture teardown even if observing the lock fails.
    async with asyncio.TaskGroup() as tasks:
        async with monitor.api.sessions.begin() as dispatch:
            await dispatch.get(spend.SpendDay, day, with_for_update=True)
            blocker = await dispatch.scalar(text("SELECT pg_backend_pid()"))
            request = tasks.create_task(monitor.api.client.post(PATH, headers=AUTH))
            blocked = False
            async with asyncio.timeout(3):
                while not request.done():
                    # End each probe transaction so newly connected backends are visible.
                    async with monitor.api.sessions() as probe:
                        blocked = await probe.scalar(text("""
                            SELECT EXISTS (
                                SELECT 1 FROM pg_stat_activity WHERE :blocker = ANY(pg_blocking_pids(pid))
                            )
                        """), {"blocker": blocker})
                    if blocked:
                        break
                    await asyncio.sleep(0.01)
            assert blocked, "Spend check did not wait on the locked day"
            if hold_until_timeout:
                response = await asyncio.wait_for(request, 7)
        if not hold_until_timeout:
            response = await asyncio.wait_for(request, 3)
    if hold_until_timeout:
        assert response.status_code == 503
        assert response.json()["mail_failures"] == [{"chst_day": day.isoformat(), "code": "CLAIM_LOCK_TIMEOUT"}]
        assert not sends
    else:
        assert response.status_code == 200
        assert response.json()["days"][0]["delivery"] == "sent"
        assert sends == [f"spend:{day}:crossed"]
    async with monitor.api.sessions() as db:
        assert await db.get(spend.SpendDay, day, with_for_update={"nowait": True}) is not None
        if hold_until_timeout:
            assert await db.get(spend.SpendCheckState, spend_check.LAST_SUCCESS) is None


@pytest.mark.skipif(not DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_delivery_migration_previous_schema(data_api, monkeypatch, capsys):
    engine = data_api.engine
    config = settings(
        workouts_spend_check_token="test-spend",
        workouts_spend_resend_key="fake-resend",
        workouts_spend_email_from="send@example.test",
        workouts_spend_email_to="receive@example.test",
        workouts_spend_coverage_start=DISPATCH - timedelta(hours=1),
    )
    with pytest.raises(RuntimeError, match="Apply migration065"):
        await delivery_migration.run_migration(dry_run=True, migration_engine=engine)
    await migration.run_migration(migration_engine=engine)
    inspect_expansion = delivery_migration._inspect_expansion

    def inspect_with_limits(connection):
        assert connection.scalar(text("SHOW transaction_read_only")) == "on"
        assert connection.scalar(text("SHOW lock_timeout")) == "5s"
        assert connection.scalar(text("SHOW statement_timeout")) == "1min"
        return inspect_expansion(connection)

    with monkeypatch.context() as probe:
        probe.setattr(delivery_migration, "_inspect_expansion", inspect_with_limits)
        await delivery_migration.run_migration(dry_run=True, migration_engine=engine)
    assert "0/3" in capsys.readouterr().out
    async with engine.connect() as db:
        assert await db.scalar(text("SELECT name FROM schema_migrations WHERE version=67")) is None
        assert await db.run_sync(inspect_expansion) == 0
        assert await spend.supports_spend(db)
    monkeypatch.setattr(spend, "now", lambda: DISPATCH)
    await spend.maintain_spend(data_api.sessions, config.workouts_spend_coverage_start)
    async with data_api.sessions() as db:
        assert await db.get(spend.SpendDay, DISPATCH.date()) is not None
    data_api.app.include_router(workouts_spend.router)
    monkeypatch.setattr(workouts_spend, "AsyncSessionLocal", data_api.sessions)
    monkeypatch.setattr(workouts_spend, "get_settings", lambda: config)
    response = await data_api.client.post(PATH, headers=AUTH)
    assert response.status_code == 503
    assert response.headers["Cache-Control"] == "no-store"
    assert response.json() == {"status": "failed", "error_code": "CHECK_FAILED"}


@pytest.mark.skipif(not DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_delivery_migration_production_restore_point_and_markerless_retry(data_api, monkeypatch):
    engine = data_api.engine
    production = settings().model_copy(update={"environment": "production"})
    monkeypatch.delenv("MIGRATION_067_RESTORE_POINT", raising=False)
    await migration.run_migration(migration_engine=engine)
    with pytest.raises(RuntimeError, match="MIGRATION_067_RESTORE_POINT"):
        await delivery_migration.run_migration(configured=production, migration_engine=engine)
    monkeypatch.setenv("MIGRATION_067_RESTORE_POINT", "synthetic-restore-point")
    await delivery_migration.run_migration(configured=production, migration_engine=engine)
    async with engine.begin() as db:
        await db.execute(text("DELETE FROM schema_migrations WHERE version=67"))
    await delivery_migration.run_migration(configured=production, migration_engine=engine)
    monkeypatch.delenv("MIGRATION_067_RESTORE_POINT")
    await delivery_migration.run_migration(configured=production, migration_engine=engine)
    async with engine.connect() as db:
        assert await db.scalar(text("SELECT name FROM schema_migrations WHERE version=67")) == delivery_migration.NAME


@pytest.mark.skipif(not DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize(("sql", "error"), [
    (("DROP TABLE workouts_ai_spend_deliveries",), "schema drift"),
    (("DROP INDEX ix_workouts_ai_spend_days_unsent_crossed",
      "CREATE UNIQUE INDEX ix_workouts_ai_spend_days_unsent_crossed ON workouts_ai_spend_days(priced_microusd)"),
     "schema drift"),
    (("DROP INDEX ix_workouts_ai_spend_days_unsent_crossed",
      "CREATE INDEX ix_workouts_ai_spend_days_unsent_crossed ON workouts_ai_spend_days(chst_day) WHERE priced_microusd > 1"),
     "schema drift"),
    (("DELETE FROM schema_migrations WHERE version=67", "DROP TABLE workouts_ai_spend_check_state"), "schema drift"),
    (("UPDATE schema_migrations SET name='other' WHERE version=67",), "version 67 is already assigned"),
    (("DELETE FROM schema_migrations WHERE version=65",), "Apply migration065"),
])
async def test_delivery_migration_detects_drift(monitor, sql, error):
    engine = monitor.api.engine
    async with engine.begin() as db:
        for statement in sql:
            await db.execute(text(statement))
    for dry_run in (False, True):
        with pytest.raises(RuntimeError, match=error):
            await delivery_migration.run_migration(dry_run=dry_run, migration_engine=engine)


@pytest.mark.skipif(not DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_sentry_pagination_late_marker_on_sent_day_and_failed_query(monitor, monkeypatch):
    monkeypatch.setattr(spend_sentry, "check", SENTRY_CHECK)
    monitor.config.environment = "production"
    monitor.config.workouts_spend_sentry_token = SecretStr("fake-sentry")
    monitor.config.workouts_spend_sentry_org = "fixture-org"
    monitor.config.workouts_spend_sentry_project = "123"
    monitor.config.workouts_spend_coverage_start = monitor.now - timedelta(days=3)
    day = monitor.now.date() - timedelta(days=2)
    async with monitor.api.sessions.begin() as db:
        db.add(spend.SpendDay(chst_day=day, threshold_delivered_at=monitor.now, priced_microusd=6_000_000))
    events, phase = [], "initial"

    def sentry(request):
        assert request.url.host == "sentry.io"  # Any extra Resend delivery fails the test.
        assert request.url.params["project"] == "123"
        assert request.headers["Authorization"] == "Bearer fake-sentry"
        if request.url.path.endswith("/events/"):
            assert request.url.params["query"] == "monitor:workouts-spend-marker"
            assert request.url.params["environment"] == "production"
            events.append(request.url.params)
            if phase == "initial":
                return httpx.Response(200, json={"data": []})
            if "cursor" not in request.url.params:
                return httpx.Response(200, json={"data": [{"chst_day": day.isoformat()}]}, headers={
                    "Link": '<https://elsewhere.test/events>; rel="next"; results="true"; cursor="next-page"',
                })
            assert request.url.params["cursor"] == "next-page"
            if phase == "page_failure":
                return httpx.Response(502)
            return httpx.Response(200, json={"data": [{spend_sentry.DAY_FIELD: day.isoformat()}]})
        if request.url.path.endswith("/workflows/"):
            return httpx.Response(200, json=[{"enabled": True, "id": "1", "actionFilters": [{
                "logicType": "any-short" if phase == "filter_missing" else "all",
                "conditions": [{"type": "tagged_event", "conditionResult": True, "comparison": {
                    "key": "monitor", "match": "ne", "value": spend.MARKER_MONITOR,
                }}],
                "actions": [{"type": "email", "status": "active"}],
            }]}])
        assert request.url.path.endswith("/detectors/")
        return httpx.Response(200, json=[{"type": "error", "projectId": "123", "workflowIds": ["1"]}])

    monitor.transport(sentry)
    assert (await monitor.api.client.post(PATH, headers=AUTH)).status_code == 200
    initial = monitor.now
    monitor.now += timedelta(hours=1)
    phase = "page_failure"
    failed = await monitor.api.client.post(PATH, headers=AUTH)
    assert failed.status_code == 503
    assert failed.json()["warnings"] == []
    assert failed.json()["sentry"]["status"] == "SENTRY_QUERY_FAILED"
    assert failed.json()["days"][0]["marker_gap"] is False
    assert datetime.fromisoformat(failed.json()["sentry"]["through"]) == initial
    assert datetime.fromisoformat(events[-1]["start"]) == initial - spend_sentry.OVERLAP
    phase = "filter_missing"
    marked = await monitor.api.client.post(PATH, headers=AUTH)
    report = marked.json()
    assert marked.status_code == 503
    assert report["warnings"] == []
    assert report["sentry"]["alert_filter"] == "SENTRY_ALERT_FILTER_MISSING"
    assert report["days"][0]["incomplete"] is True
    assert report["days"][0]["marker_gap"] is True
    assert report["days"][0]["delivery"] == "sent"
    assert report["days"][0]["failed_or_overdue"] == 0
    phase = "fixed"
    fixed = await monitor.api.client.post(PATH, headers=AUTH)
    assert fixed.status_code == 200
    assert fixed.json()["warnings"] == []


@pytest.mark.skipif(not DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_locked_sentry_marker_day_keeps_checkpoint_and_other_due_day_sends(monitor, monkeypatch):
    monkeypatch.setattr(spend_sentry, "check", SENTRY_CHECK)
    monitor.config.workouts_spend_sentry_token = SecretStr("fake-sentry")
    monitor.config.workouts_spend_sentry_org = "fixture-org"
    monitor.config.workouts_spend_sentry_project = "123"
    checkpoint = monitor.now - timedelta(days=2)
    locked = checkpoint.date()
    healthy = locked + timedelta(days=1)
    async with monitor.api.sessions.begin() as db:
        await spend.record_checkpoint(db, spend_sentry.CHECKPOINT, checkpoint)
        await spend.record_checkpoint(db, spend_check.LAST_SUCCESS, checkpoint)
        db.add_all([
            spend.SpendDay(chst_day=day, priced_microusd=6_000_000)
            for day in (locked, healthy)
        ])

    sends = []

    def provider(request):
        if request.url.host == "api.resend.com":
            sends.append(request.headers["Idempotency-Key"])
            return httpx.Response(200, json={"id": "healthy-delivery"})
        if request.url.path.endswith("/events/"):
            return httpx.Response(200, json={"data": [{"chst_day": locked.isoformat()}]})
        assert request.url.path.endswith("/workflows/")
        return httpx.Response(200, json=[])

    monitor.transport(provider)
    async with monitor.api.sessions.begin() as db:
        await db.get(spend.SpendDay, locked, with_for_update=True)
        response = await asyncio.wait_for(monitor.api.client.post(PATH, headers=AUTH), timeout=15)

    assert response.status_code == 503
    report = response.json()
    assert report["sentry"]["status"] == "SENTRY_RECONCILE_FAILED"
    assert datetime.fromisoformat(report["sentry"]["through"]) == checkpoint
    assert report["mail_failures"] == [{"chst_day": locked.isoformat(), "code": "CLAIM_LOCK_TIMEOUT"}]
    assert sends == [f"spend:{healthy}:crossed"]
    days = {day["chst_day"]: day for day in report["days"]}
    assert days[locked.isoformat()]["marker_gap"] is False
    assert days[healthy.isoformat()]["delivery"] == "sent"
    async with monitor.api.sessions() as db:
        assert await db.get(spend.SpendDay, locked, with_for_update={"nowait": True}) is not None
        for name in (spend_sentry.CHECKPOINT, spend_check.LAST_SUCCESS):
            assert (await db.get(spend.SpendCheckState, name)).recorded_at == checkpoint
        assert (await db.get(spend_check.SpendDelivery, healthy)).provider_id == "healthy-delivery"


@pytest.mark.skipif(not DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_unconfigured_sentry_skips_with_warning_delivers_mail_and_keeps_checkpoints(monitor, monkeypatch):
    monkeypatch.setattr(spend_sentry, "check", SENTRY_CHECK)
    day = monitor.now.date()
    async with monitor.api.sessions.begin() as db:
        db.add(spend.SpendDay(chst_day=day, priced_microusd=5_000_001))
    sends = []

    def resend_only(request):
        assert request.url.host == "api.resend.com"
        sends.append(request.headers["Idempotency-Key"])
        return httpx.Response(200, json={"id": "provider-id"})

    monitor.transport(resend_only)

    response = await monitor.api.client.post(PATH, headers=AUTH)

    assert response.status_code == 200
    report = response.json()
    assert report["status"] == "ok"
    assert report["warnings"] == ["SENTRY_NOT_CONFIGURED"]
    assert report["sentry"] == {
        "status": "SENTRY_NOT_CONFIGURED", "through": None, "alert_filter": "SENTRY_NOT_CONFIGURED",
    }
    assert report["days"][0]["delivery"] == "sent"
    assert sends == [f"spend:{day}:crossed"]
    async with monitor.api.sessions() as db:
        assert await db.get(spend.SpendCheckState, spend_check.LAST_SUCCESS) is None
        assert await db.get(spend.SpendCheckState, spend_sentry.CHECKPOINT) is None


@pytest.mark.skipif(not DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_unconfigured_sentry_fails_closed_when_markers_enabled_or_mail_fails(monitor, monkeypatch):
    monkeypatch.setattr(spend_sentry, "check", SENTRY_CHECK)
    monitor.config.workouts_spend_marker_enabled = True
    monitor.transport(lambda request: pytest.fail("No provider calls expected when no day crossed"))

    markers_on = await monitor.api.client.post(PATH, headers=AUTH)

    assert markers_on.status_code == 503
    assert markers_on.json()["status"] == "failed"
    assert markers_on.json()["warnings"] == []
    assert markers_on.json()["sentry"]["status"] == "SENTRY_NOT_CONFIGURED"

    monitor.config.workouts_spend_marker_enabled = False
    day = monitor.now.date()
    async with monitor.api.sessions.begin() as db:
        (await db.get(spend.SpendDay, day)).priced_microusd = 5_000_001
    monitor.transport(lambda request: httpx.Response(502))

    mail_failed = await monitor.api.client.post(PATH, headers=AUTH)

    assert mail_failed.status_code == 503
    assert mail_failed.json()["status"] == "failed"
    assert mail_failed.json()["warnings"] == ["SENTRY_NOT_CONFIGURED"]
    assert mail_failed.json()["mail_failures"] == [{"chst_day": day.isoformat(), "code": "MAIL_FAILED"}]
    async with monitor.api.sessions() as db:
        assert await db.get(spend.SpendCheckState, spend_check.LAST_SUCCESS) is None
        assert await db.get(spend.SpendCheckState, spend_sentry.CHECKPOINT) is None


@pytest.mark.skipif(not DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_catch_up_moves_sentry_checkpoint_in_weekly_steps_in_canary(monitor, monkeypatch):
    monkeypatch.setattr(spend_sentry, "check", SENTRY_CHECK)
    monitor.config.environment = "canary"
    monitor.config.workouts_spend_sentry_token = SecretStr("fake-sentry")
    monitor.config.workouts_spend_sentry_org = "fixture-org"
    monitor.config.workouts_spend_sentry_project = "123"
    coverage = monitor.now - timedelta(days=15)
    monitor.config.workouts_spend_coverage_start = coverage
    day = coverage.date()
    prior_success = coverage + timedelta(hours=1)
    async with monitor.api.sessions.begin() as db:
        await spend.record_checkpoint(db, spend_check.LAST_SUCCESS, prior_success)
    windows = []

    def sentry(request):
        if request.url.path.endswith("/workflows/"):
            return httpx.Response(200, json=[])
        assert request.url.path.endswith("/events/")
        assert request.url.params["environment"] == "canary"
        windows.append(tuple(datetime.fromisoformat(request.url.params[key]) for key in ("start", "end")))
        return httpx.Response(200, json={"data": [{"chst_day": day.isoformat()}] if len(windows) == 1 else []})

    monitor.transport(sentry)
    for elapsed in (7, 14, 15):
        result = await monitor.api.client.post(PATH, headers=AUTH)
        caught_up = elapsed == 15
        assert result.status_code == (200 if caught_up else 503)
        report = result.json()
        through = coverage + timedelta(days=elapsed)
        assert report["sentry"]["status"] == ("ok" if caught_up else "CATCH_UP")
        assert datetime.fromisoformat(report["sentry"]["through"]) == through
        assert datetime.fromisoformat(report["previous_successful_check"]) == prior_success
        assert report["days"][0]["chst_day"] == day.isoformat()
        assert report["days"][0]["marker_gap"] is report["days"][0]["partial_coverage"] is True
        async with monitor.api.sessions() as db:
            assert (await db.get(spend.SpendCheckState, spend_sentry.CHECKPOINT)).recorded_at == through
            assert (await db.get(spend.SpendCheckState, spend_check.LAST_SUCCESS)).recorded_at == (
                monitor.now if caught_up else prior_success
            )
    assert windows == [
        (coverage, coverage + timedelta(days=7)),
        (coverage + timedelta(days=5), coverage + timedelta(days=14)),
        (coverage + timedelta(days=12), monitor.now),
    ]
