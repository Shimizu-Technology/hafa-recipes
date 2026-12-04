"""Exercise previous-schema and expanded Workouts admission against PostgreSQL."""

# ruff: noqa: F401, F811 -- imported fixtures are registered by pytest
import asyncio
from datetime import timedelta
from importlib import import_module
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import func, select, text

from app.auth import ClerkUser
from app.domains.workouts import coach, coach_control, coach_router, import_usage_service
from app.domains.workouts.attempt_receipts import WorkoutAttemptReceipt, purge_attempts
from app.domains.workouts.automation_models import WorkoutCoachMessage, WorkoutImport
from app.domains.workouts.import_usage_models import WorkoutImportUsage
from app.domains.workouts.lifecycle import membership_for, now
from app.domains.workouts.measurement_service import reset_measurement_context
from app.models.ai import AIInvocation
from app.models.identity import AppUser
from app.rate_limit import QuotaWindow, UserRateLimiter, ai_rate_limiter
from tests.test_workouts_automation_integration import (
    automation_api,
    enqueue,
    native_share_api,
    ready_profile,
)
from tests.test_workouts_coach_integration import coach_api, consent, send, stop
from tests.test_workouts_data_integration import (
    DATABASE_URL,
    GENERATION,
    data_api,
    enroll,
    settings,
)
from tests.test_workouts_export_snapshots import snapshots

usage_migration = import_module("migrations.042_add_workouts_import_usage")
migration = import_module("migrations.066_add_workouts_attempt_receipts")
pytestmark = pytest.mark.skipif(not DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")


async def apply(api, **options):
    await migration.run_migration(
        configured=settings(**options), migration_engine=api.engine
    )


async def test_import_switches_away_from_process_quota_after_migration(native_share_api, monkeypatch):
    api = native_share_api
    limiter = UserRateLimiter(clock=lambda: 0)
    windows = (QuotaWindow(seconds=3600, limit=30), QuotaWindow(seconds=86400, limit=100))
    for _ in range(30):
        await limiter.consume_quota(user_id="owner", capability="workout_import", windows=windows)
    consume = AsyncMock(wraps=limiter.consume_quota)
    monkeypatch.setattr(ai_rate_limiter, "consume_quota", consume)

    response = await enqueue(api)
    assert response.status_code == 429 and response.headers["Retry-After"] == "3600"
    consume.assert_awaited_once_with(user_id="owner", capability="workout_import", windows=windows)

    await apply(api)
    consume.reset_mock()
    assert (await enqueue(api)).status_code == 202
    consume.assert_not_called()
    async with api.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(WorkoutAttemptReceipt)) == 1


async def erase_and_reenroll(api):
    assert (await api.client.delete("/api/v1/workouts/data", headers=GENERATION)).status_code == 200
    await enroll(api, generation=2)
    headers = {"X-Workouts-Generation": "2"}
    response = await api.client.put(
        "/api/v1/workouts/ai-consent", headers=headers,
        json={"accepted": True, "disclosure_version": 1},
    )
    assert response.status_code == 200, response.text
    return headers


@pytest.mark.parametrize(("limit", "age_hours", "retry_after"), [(30, 0, "3600"), (100, 2, "86400")])
async def test_import_receipts_limit_parallel_admissions_after_erasure(
    native_share_api, limit, age_hours, retry_after, monkeypatch,
):
    api = native_share_api
    await apply(api)
    assert (await enqueue(api)).status_code == 202
    async with api.sessions.begin() as db:
        admitted_at = now() - timedelta(hours=age_hours)
        job = await db.scalar(select(WorkoutImport))
        job.created_at = admitted_at
        receipt = await db.get(WorkoutAttemptReceipt, ("owner", "import", job.request_id))
        receipt.admitted_at = admitted_at
        db.add_all(
            WorkoutAttemptReceipt(app_user_id="owner", kind="import", request_id=uuid4(), admitted_at=admitted_at)
            for _ in range(limit - 2)
        )
    headers = await erase_and_reenroll(api)

    async def enqueue_after_erase():
        return await api.client.post("/api/v1/workouts/imports", headers=headers, json={
            "request_id": str(uuid4()),
            "source": {"kind": "text", "text": "Squats 3 sets of 10", "ai_consent": True},
        })

    responses = await asyncio.gather(enqueue_after_erase(), enqueue_after_erase())
    assert sorted(response.status_code for response in responses) == [202, 429]
    monkeypatch.setattr("app.rate_limit.ai_rate_limiter", UserRateLimiter())
    response = await enqueue_after_erase()
    assert response.status_code == 429 and response.headers["Retry-After"] == retry_after
    async with api.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(WorkoutImport)) == 1
        assert await db.scalar(select(func.count()).select_from(WorkoutAttemptReceipt)) == limit


async def test_coach_receipts_limit_parallel_admissions_after_erasure(coach_api, monkeypatch):
    api = coach_api
    await apply(api)
    assert (await send(api)).status_code == 200
    async with api.sessions.begin() as db:
        admitted_at = now()
        db.add_all(
            WorkoutAttemptReceipt(app_user_id="owner", kind="coach", request_id=uuid4(), admitted_at=admitted_at)
            for _ in range(48)
        )
    headers = await erase_and_reenroll(api)
    await ready_profile(api, headers=headers)

    async def send_after_erase():
        return await api.client.post("/api/v1/workouts/coach/messages", headers=headers, json={
            "request_id": str(uuid4()), "message": "Please help me train",
        })

    responses = await asyncio.gather(send_after_erase(), send_after_erase())
    assert sorted(response.status_code for response in responses) == [200, 429], [r.text for r in responses]
    restarted = coach.WorkoutCoach(api.provider, session_factory=api.sessions)
    monkeypatch.setattr(coach_router, "workout_coach", restarted)
    response = await send_after_erase()
    assert response.status_code == 429
    assert response.json()["detail"] == "The beta coach allows 50 messages per rolling day"
    assert len(api.provider.sent) == 2
    async with api.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(WorkoutCoachMessage)) == 1
        assert await db.scalar(select(func.count()).select_from(WorkoutAttemptReceipt)) == 50


async def test_expand_preserves_legacy_imports_at_purge_and_erase(native_share_api, monkeypatch):
    api = native_share_api
    # Seed through both routes while the previous schema is still installed.
    foreground_id, share_id = uuid4(), uuid4()
    body = {"capture_id": str(share_id), "url": "https://www.instagram.com/reel/legacy/"}

    async def share(payload):
        return await api.client.post("/api/v1/workouts/share/imports", headers=api.share_headers,
                                     json=payload)

    foreground, shared = await asyncio.gather(enqueue(api, foreground_id), share(body))
    assert foreground.status_code == shared.status_code == 202
    async with api.engine.connect() as db:
        assert not await db.run_sync(migration.schema_present)
    await migration.run_migration(dry_run=True, configured=settings(), migration_engine=api.engine)
    monkeypatch.delenv(migration.RESTORE_POINT_ENV, raising=False)
    with pytest.raises(RuntimeError, match=migration.RESTORE_POINT_ENV):
        await migration.run_migration(
            configured=settings().model_copy(update={"environment": "production"}),
            migration_engine=api.engine,
        )
    monkeypatch.setenv(migration.RESTORE_POINT_ENV, "verified-restore")
    await apply(api, app_release_id="pr809-test")
    async with api.engine.connect() as db:
        ledger = await db.execute(text(
            "SELECT restore_point, release_id FROM workouts_schema_migrations WHERE version=66"
        ))
        assert ledger.one() == ("verified-restore", "pr809-test")
        assert not await db.scalar(text("SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version=66)"))
    assert (await share(body)).json()["replayed"]
    new = await share(body | {"capture_id": str(uuid4())})
    assert new.status_code == 202
    async with api.sessions.begin() as db:
        failed = await db.get(WorkoutImport, UUID(foreground.json()["id"]))
        failed.status = "failed"
        failed.expires_at = now() - timedelta(seconds=1)
        assert await db.scalar(select(func.count()).select_from(WorkoutAttemptReceipt)) == 1

    await api.worker.purge_expired()
    assert (await enqueue(api, foreground_id)).status_code == 410
    assert (await api.client.delete("/api/v1/workouts/data", headers=GENERATION)).status_code == 200
    await enroll(api, generation=2)
    headers = {"X-Workouts-Generation": "2"}
    replay = await api.client.post("/api/v1/workouts/imports", headers=headers, json={
        "request_id": str(foreground_id),
        "source": {"kind": "text", "text": "Squats 3 sets of 10", "ai_consent": True},
    })
    assert replay.status_code == 403
    assert (await api.client.put("/api/v1/workouts/ai-consent", headers=headers,
                                 json={"accepted": True, "disclosure_version": 1})).status_code == 200
    ai_rate_limiter.reset()
    async with api.sessions() as db:
        with pytest.raises(HTTPException) as quota:
            await import_usage_service.enforce_attempt_allowance(db, "owner", limit=3)
        assert quota.value.status_code == 429
    exported = (await api.client.get("/api/v1/workouts/export")).json()
    assert exported["totals"]["ai_attempt_receipts"] == 3
    assert {row["kind"] for row in exported["datasets"]["ai_attempt_receipts"]} == {"import"}
    async with api.sessions.begin() as db:
        await db.delete(await db.get(AppUser, "owner"))
    async with api.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(WorkoutAttemptReceipt)) == 0
    for statement in (
        "ALTER TABLE workouts_ai_attempt_receipts ALTER COLUMN admitted_at SET DEFAULT now()",
        "ALTER TABLE workouts_ai_attempt_receipts ADD UNIQUE (app_user_id, request_id)",
        "ALTER TABLE workouts_ai_attempt_receipts ADD CHECK (kind <> '')",
        "CREATE INDEX unexpected_attempt_idx ON workouts_ai_attempt_receipts(kind)",
        "DROP INDEX ix_workouts_attempt_owner_kind_time",
    ):
        async with api.engine.connect() as db:
            await db.execute(text(statement))
            with pytest.raises(RuntimeError, match="schema drift"):
                await db.run_sync(migration.schema_present)


async def test_coach_backfill_and_measurement_reset_keep_terminal_request(coach_api, monkeypatch):
    api = coach_api
    monkeypatch.setattr(coach, "get_settings", lambda: settings(workouts_ai_enabled=True))
    monkeypatch.setattr(ClerkUser, "is_admin", property(lambda _: True))
    monkeypatch.setattr(import_usage_service, "get_settings",
                        lambda: settings(workouts_tester_user_ids="owner"))
    stopped_id, sent_id = uuid4(), uuid4()
    assert (await stop(api, stopped_id)).status_code == 200
    await apply(api)
    await migration.backfill(api.engine)
    await migration.backfill(api.engine)
    sent = await send(api, request_id=sent_id)
    assert sent.status_code == 200
    assert (await stream_message(api, sent_id))["receipt"] == sent.json()
    assert (await send(api, request_id=stopped_id)).json()["cancelled"]
    monkeypatch.setattr(coach, "MAX_MESSAGES_PER_DAY", 2)
    assert (await send(api)).status_code == 429
    assert (await stop(api, sent_id)).status_code == 200
    assert (await stop(api, uuid4())).status_code == 429
    async with api.sessions.begin() as db:
        await membership_for(db, "owner", generation=1, write=True)
        await reset_measurement_context(db, "owner", 1)
    await consent(api, False)
    assert (await send(api, request_id=sent_id)).status_code == 403
    assert (await stream_message(api, sent_id))["status"] == 403
    await consent(api)
    assert (await stop(api, stopped_id)).status_code == 410
    assert (await send(api, request_id=sent_id)).status_code == 410
    assert (await stream_message(api, sent_id))["status"] == 410
    assert len(api.provider.sent) == 1
    async with api.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(WorkoutAttemptReceipt)) == 2
    async with api.sessions.begin() as db:
        receipt = await db.get(WorkoutAttemptReceipt, ("owner", "coach", stopped_id))
        receipt.admitted_at = now() - timedelta(hours=48)
    assert (await send(api, request_id=stopped_id)).status_code == 200
    assert len(api.provider.sent) == 2


async def test_import_attempt_cap_is_shared_and_exemptions_are_import_only(native_share_api, monkeypatch):
    api = native_share_api
    await usage_migration.run_migration(configured=settings(), migration_engine=api.engine)
    legacy_id = uuid4()
    legacy = await enqueue(api, legacy_id)
    assert legacy.status_code == 202
    async with api.sessions.begin() as db:
        job = await db.get(WorkoutImport, UUID(legacy.json()["id"]))
        job.created_at = now() - timedelta(hours=2)
        db.add(WorkoutImportUsage(app_user_id="owner", request_id=legacy_id, charged_at=now()))
    await apply(api)

    async def share():
        return await api.client.post("/api/v1/workouts/share/imports", headers=api.share_headers,
            json={"capture_id": str(uuid4()), "url": "https://www.instagram.com/reel/legacy/"})

    async with api.sessions.begin() as db:
        db.add_all([WorkoutAttemptReceipt(app_user_id="owner", kind="import",
                    request_id=uuid4(), admitted_at=now()) for _ in range(29)])
    responses = await asyncio.gather(enqueue(api), share())
    assert sorted(response.status_code for response in responses) == [202, 429]
    ai_rate_limiter.reset()
    assert (await enqueue(api)).status_code == (await share()).status_code == 429
    monkeypatch.setattr(ClerkUser, "is_admin", property(lambda _: True))
    assert (await enqueue(api)).status_code == 202
    assert (await share()).status_code == 429
    monkeypatch.setattr(import_usage_service, "get_settings",
                        lambda: settings(workouts_tester_user_ids="owner"))
    assert (await share()).status_code == 202


async def stream_message(api, request_id):
    response = await api.client.post(
        "/api/v1/workouts/coach/messages/stream", headers=GENERATION,
        json={"message": "Please help me train", "request_id": str(request_id)},
    )
    return response.json()


async def test_legacy_import_charges_enforce_hourly_cap_after_erasure(native_share_api):
    api = native_share_api
    await usage_migration.run_migration(configured=settings(), migration_engine=api.engine)
    request_ids = [uuid4() for _ in range(30)]
    job = await enqueue(api, request_ids[0])
    assert job.status_code == 202
    assert await api.worker.tick()  # A real usable charge overlaps the job.
    async with api.sessions() as db:
        assert await db.get(WorkoutImportUsage, ("owner", request_ids[0])) is not None
    async with api.sessions.begin() as db:
        db.add_all(WorkoutImportUsage(app_user_id="owner", request_id=request_id, charged_at=now())
                   for request_id in request_ids[1:])
        # A late charge for this older job must not move it into the hourly window.
        older = await db.get(WorkoutImport, UUID(job.json()["id"]))
        older.created_at = now() - timedelta(hours=2)
    async with api.sessions() as db:
        await import_usage_service.enforce_attempt_allowance(db, "owner", limit=30, window=timedelta(hours=1))
    assert (await api.client.delete("/api/v1/workouts/data", headers=GENERATION)).status_code == 200
    await apply(api)
    await migration.backfill(api.engine)
    await enroll(api, generation=2)
    headers = {"X-Workouts-Generation": "2"}
    body = {"request_id": str(uuid4()),
            "source": {"kind": "text", "text": "Squats 3 sets of 10", "ai_consent": True}}
    ai_rate_limiter.reset()
    assert (await api.client.put("/api/v1/workouts/ai-consent", headers=headers,
                                json={"accepted": True, "disclosure_version": 1})).status_code == 200
    response = await api.client.post("/api/v1/workouts/imports", headers=headers, json=body)
    assert response.status_code == 429 and response.headers["Retry-After"] == "3600"


async def test_coach_legacy_admission_takes_precedence_over_invocation_time(coach_api):
    api = coach_api
    await apply(api)
    request_id, continued_id, legacy_id = uuid4(), uuid4(), uuid4()
    current = now()
    old, recent = current - timedelta(hours=25), current - timedelta(hours=23)
    assert (await stop(api, request_id)).status_code == 200
    async with api.sessions.begin() as db:
        row = await db.scalar(select(WorkoutCoachMessage).where(WorkoutCoachMessage.request_id == request_id))
        row.created_at = recent
        for identifier, created_at in ((request_id, old), (continued_id, old), (continued_id, recent),
                                       (legacy_id, recent), (legacy_id, current)):
            db.add(AIInvocation(user_id="owner", request_id=str(identifier), capability="workout_coach",
                                model="test", prompt_version="test", status="completed", latency_ms=1,
                                created_at=created_at))
    async with api.sessions() as db:
        assert await coach_control.message_quota_count(db, "owner") == 2
        # An earlier invocation cannot age out the associated recent message.
        await db.execute(text("DELETE FROM ai_invocations WHERE request_id = :id"), {"id": str(legacy_id)})
        assert await coach_control.message_quota_count(db, "owner") == 1
        await db.execute(text("DELETE FROM ai_invocations WHERE request_id = :id"), {"id": str(continued_id)})
        assert await coach_control.message_quota_count(db, "owner") == 1


async def test_stop_cancels_pending_attempt_after_consent_and_provider_disable(coach_api):
    api = coach_api
    await apply(api)
    entered = asyncio.Event()
    request_id = uuid4()

    async def block_reply():
        entered.set()
        await asyncio.Future()

    api.provider.before_response = block_reply
    task = asyncio.create_task(send(api, request_id=request_id))
    try:
        await asyncio.wait_for(entered.wait(), timeout=30)
        await consent(api, False)
        assert (await send(api)).status_code == 403
        api.provider.enabled = False
        assert (await send(api)).status_code == 503
        cancelled = await stop(api, request_id)
        assert cancelled.status_code == 200 and cancelled.json()["cancelled"]
        async with api.sessions() as db:
            assert await db.scalar(select(func.count()).select_from(WorkoutAttemptReceipt)) == 1
        assert len(api.provider.sent) == 1
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


async def test_expired_attempts_are_hidden_in_both_exports(snapshots):
    api = snapshots
    await apply(api)
    expired_id, current_id, other_id = uuid4(), uuid4(), uuid4()
    current = now()
    async with api.sessions.begin() as db:
        db.add_all(WorkoutAttemptReceipt(app_user_id=owner, kind="coach", request_id=identifier,
                                        admitted_at=at) for owner, identifier, at in (
            ("owner", expired_id, current - timedelta(hours=48)),
            ("owner", current_id, current),
            ("other", other_id, current),
        ))
    path = "/api/v1/workouts/export"
    legacy = await api.client.get(path)
    snapshot = await api.client.post(path + "/snapshots", headers=GENERATION)
    assert snapshot.status_code == 201, snapshot.text
    page = await api.client.get(path + f'/snapshots/{snapshot.json()["id"]}/pages/0', headers=GENERATION)
    for export in (legacy.json(), page.json()["export"]):
        receipts = export["datasets"]["ai_attempt_receipts"]
        assert export["totals"]["ai_attempt_receipts"] == len(receipts) == 1
        assert receipts[0]["request_id"] == str(current_id)
    async with api.sessions.begin() as db:
        await purge_attempts(db)
        assert set(await db.scalars(select(WorkoutAttemptReceipt.request_id))) == {current_id, other_id}
