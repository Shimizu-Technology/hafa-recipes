"""Exercise previous-schema and expanded Workouts admission against PostgreSQL."""

# ruff: noqa: F401, F811 -- imported fixtures are registered by pytest
import asyncio
from datetime import timedelta
from importlib import import_module
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import func, select, text

from app.auth import ClerkUser
from app.domains.workouts import coach, import_usage_service
from app.domains.workouts.attempt_receipts import WorkoutAttemptReceipt
from app.domains.workouts.automation_models import WorkoutImport
from app.domains.workouts.lifecycle import membership_for, now
from app.domains.workouts.measurement_service import reset_measurement_context
from app.models.identity import AppUser
from app.rate_limit import ai_rate_limiter
from tests.test_workouts_automation_integration import automation_api, enqueue, native_share_api
from tests.test_workouts_coach_integration import coach_api, send, stop
from tests.test_workouts_data_integration import (
    DATABASE_URL,
    GENERATION,
    data_api,
    enroll,
    settings,
)

migration = import_module("migrations.066_add_workouts_attempt_receipts")
pytestmark = pytest.mark.skipif(not DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")


async def apply(api, **options):
    await migration.run_migration(
        configured=settings(**options), migration_engine=api.engine
    )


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
    await apply(api)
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
    headers = {next(iter(GENERATION)): "2"}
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
    async with api.engine.begin() as db:
        await db.execute(text("DROP INDEX ix_workouts_attempt_owner_kind_time"))
    with pytest.raises(RuntimeError, match="schema drift"):
        await apply(api)


async def test_coach_backfill_and_measurement_reset_keep_terminal_request(coach_api, monkeypatch):
    api = coach_api
    monkeypatch.setattr(ClerkUser, "is_admin", property(lambda _: True))
    monkeypatch.setattr(import_usage_service, "get_settings",
                        lambda: settings(workouts_tester_user_ids="owner"))
    stopped_id, sent_id = uuid4(), uuid4()
    assert (await stop(api, stopped_id)).status_code == 200
    await apply(api)
    await migration.backfill(api.engine)
    await migration.backfill(api.engine)
    assert (await send(api, request_id=sent_id)).status_code == 200
    assert (await send(api, request_id=stopped_id)).json()["cancelled"]
    monkeypatch.setattr(coach, "MAX_MESSAGES_PER_DAY", 2)
    assert (await send(api)).status_code == 429
    assert (await stop(api, sent_id)).status_code == 200
    assert (await stop(api, uuid4())).status_code == 429
    async with api.sessions.begin() as db:
        await membership_for(db, "owner", generation=1, write=True)
        await reset_measurement_context(db, "owner", 1)
    assert (await stop(api, stopped_id)).status_code == 410
    assert (await send(api, request_id=sent_id)).status_code == 410
    stream = await api.client.post("/api/v1/workouts/coach/messages/stream", headers=GENERATION,
                                   json={"message": "Please help me train", "request_id": str(sent_id)})
    assert stream.json()["status"] == 410
    assert len(api.provider.sent) == 1
    async with api.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(WorkoutAttemptReceipt)) == 2


async def test_import_attempt_cap_is_shared_and_exemptions_are_import_only(native_share_api, monkeypatch):
    api = native_share_api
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
