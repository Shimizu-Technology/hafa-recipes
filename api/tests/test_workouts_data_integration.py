"""Real PostgreSQL ownership, optimistic concurrency, and erasure acceptance."""

import asyncio
import importlib
import json
import os
from datetime import date
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI, Request
from sqlalchemy import delete, func, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.auth import ClerkUser, get_current_user
from app.config import Settings
from app.db import get_db
from app.db.database import Base as RecipesBase
from app.domains.workouts import lifecycle, security
from app.domains.workouts.models import (
    WORKOUTS_TABLES,
    WorkoutRecord,
    WorkoutsMembership,
    WorkoutsSession,
    WorkoutVersion,
)
from app.domains.workouts.programming import build_program
from app.domains.workouts.router import router
from app.domains.workouts.runtime import verify_workouts_schema
from app.domains.workouts.schemas import TrainingProfile
from app.models.identity import AppUser, ClerkIdentity
from app.models.recipe import Recipe
from app.routers.users import delete_account
from tests.database_safety import require_disposable_test_database

DATABASE_URL = os.environ.get("TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(not DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
migration = importlib.import_module("migrations.034_add_workouts_domain")
ENROLL = {
    "adult_confirmed": True,
    "shared_account_deletion_acknowledged": True,
    "disclosure_version": 1,
}
GENERATION = {"X-Workouts-Generation": "1"}
WORKOUT = {
    "title": "Fixture strength",
    "blocks": [
        {
            "id": "strength",
            "label": "Strength",
            "exercises": [{"name": "Squat", "sets": 2, "reps_min": 8, "reps_max": 12}],
        }
    ],
}


def settings(**changes):
    return Settings(
        database_url="postgresql://test:test@localhost/hafa_workouts_test",
        openai_api_key="test",
        environment="test",
        workouts_api_enabled=True,
        workouts_public_access_enabled=True,
        **changes,
    )


def user(identifier="owner"):
    return ClerkUser(
        id=identifier,
        clerk_user_id="user_distinct_subject",
        clerk_issuer="https://example.test",
        clerk_environment="test",
    )


async def db_override(request: Request):
    # FastAPI caches dependency callables, so keep the session factory on the test app.
    async with request.app.state.test_sessions() as db:
        yield db


async def auth_override(request: Request):
    return user(request.headers.get("X-Test-User", "owner"))


@pytest.fixture
async def data_api(monkeypatch):
    require_disposable_test_database(DATABASE_URL)
    engine = create_async_engine(DATABASE_URL)
    async with engine.begin() as connection:
        await connection.execute(text("DROP SCHEMA public CASCADE"))
        await connection.execute(text("CREATE SCHEMA public"))
        await connection.run_sync(RecipesBase.metadata.create_all)
        await connection.execute(
            text("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT)")
        )
        await connection.execute(
            text("INSERT INTO schema_migrations VALUES (33,'fixture core baseline')")
        )
    await migration.run_migration(configured=settings(), migration_engine=engine)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with sessions() as db:
        db.add_all([AppUser(id="owner"), AppUser(id="other")])
        await db.commit()
    app = FastAPI()
    app.include_router(router)
    app.state.test_sessions = sessions
    app.dependency_overrides[get_db] = db_override
    app.dependency_overrides[get_current_user] = auth_override
    monkeypatch.setattr(security, "get_settings", settings)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        yield SimpleNamespace(client=client, sessions=sessions, engine=engine, app=app)
    async with engine.begin() as connection:
        await connection.execute(text("DROP SCHEMA public CASCADE"))
        await connection.execute(text("CREATE SCHEMA public"))
    await engine.dispose()


async def enroll(api, *, other=False, generation=None):
    payload = dict(ENROLL)
    if generation:
        payload["expected_generation"] = generation
    response = await api.client.post(
        "/api/v1/workouts/enrollment",
        json=payload,
        headers={"X-Test-User": "other"} if other else {},
    )
    assert response.status_code == 200, response.text
    return response.json()


async def workout(api):
    await enroll(api)
    response = await api.client.post("/api/v1/workouts/library", json=WORKOUT, headers=GENERATION)
    assert response.status_code == 201, response.text
    return response.json()


@pytest.mark.parametrize("near_limit", [False, True])
async def test_session_omits_raw_acquisition_text_but_keeps_original_prescription(data_api, near_limit):
    import json

    from app.domains.workouts.extraction import SourceBundle, SourceMetadata, SourcePart
    from app.domains.workouts.router import SessionRequest, bounded_content
    from app.domains.workouts.schemas import WorkoutContent
    from app.domains.workouts.source_context import retain_source_context

    await enroll(data_api)
    authored = {**WORKOUT, "instructions": ["Keep the creator instruction"],
                "notes": ["PRIVATE OWNER NOTE"] + (["x" * 4000] * 58 if near_limit else []),
                "source_url": "https://example.test/source", "source_title": "Creator title",
                "source_creator": "Creator", "blocks": [{**WORKOUT["blocks"][0], "exercises": [
                    {**WORKOUT["blocks"][0]["exercises"][0], "sets": 20, "instructions": "Keep heels down"}]}]}
    created = await data_api.client.post("/api/v1/workouts/library", json=authored, headers=GENERATION)
    assert created.status_code == 201, created.text
    row = created.json()
    # Model the server's successful acquisition, without allowing a client to forge it.
    acquired = retain_source_context(WorkoutContent.model_validate(row["content"]), SourceBundle(
        metadata=SourceMetadata(platform="web", url=authored["source_url"]),
        parts=[SourcePart("caption", "PRIVATE RAW SESSION SOURCE " * (1500 if near_limit else 1))]))
    original = acquired.model_dump(mode="json")
    bounded_content(original)
    from app.domains.workouts.automation_router import store_workout

    async with data_api.sessions.begin() as db:
        saved = store_workout(db, "owner", 1, original)
        original = saved.content
        row = {"id": str(saved.id), "revision": saved.revision}
    payload = session_payload(row)
    payload["actuals"] = [{**payload["actuals"][0], "set_index": index} for index in range(1, 21)]
    if near_limit:
        unprojected = {**SessionRequest.model_validate(payload).model_dump(mode="json"),
                       "prescription_snapshot": original}
        assert len(json.dumps(unprojected, ensure_ascii=False).encode()) > 240 * 1024
    recorded = await data_api.client.post("/api/v1/workouts/sessions", json=payload, headers=GENERATION)
    assert recorded.status_code == 201, recorded.text
    snapshot = recorded.json()["content"]["prescription_snapshot"]
    assert snapshot == {key: value for key, value in original.items() if key != "source_context"}
    assert "PRIVATE RAW SESSION SOURCE" not in recorded.text
    assert snapshot["source_url"] == authored["source_url"]
    assert snapshot["instructions"] == authored["instructions"]
    assert snapshot["notes"] == authored["notes"] and snapshot["blocks"] == original["blocks"]
    assert snapshot["blocks"][0]["exercises"][0]["instructions"] == "Keep heels down"
    replay = await data_api.client.post("/api/v1/workouts/sessions", json=payload, headers=GENERATION)
    assert replay.status_code == 200 and replay.json() == recorded.json()
    async with data_api.sessions() as db:
        assert (await db.get(WorkoutRecord, row["id"])).content == original
        assert (await db.scalar(select(WorkoutVersion).where(WorkoutVersion.workout_id == row["id"]))).content == original


def session_payload(row, **changes):
    payload = {
        "client_session_id": str(uuid4()),
        "workout_id": row["id"],
        "workout_revision": row["revision"],
        "started_at": "2026-10-10T10:00:00+10:00",
        "finished_at": "2026-10-10T10:20:00+10:00",
        "status": "completed",
        "actuals": [
            {
                "block_id": "strength",
                "exercise_index": 0,
                "set_index": 1,
                "reps": 10,
                "completed": True,
            }
        ],
    }
    payload.update(changes)
    return payload


async def test_disabled_product_is_404_before_auth_database_or_json_parsing(data_api, monkeypatch):
    monkeypatch.setattr(
        security,
        "get_settings",
        lambda: Settings(
            database_url="postgresql://localhost/test", openai_api_key="test", environment="test"
        ),
    )

    def forbidden():
        raise AssertionError("Disabled product must not authenticate or use the database")

    data_api.app.dependency_overrides[get_current_user] = forbidden
    data_api.app.dependency_overrides[get_db] = forbidden
    assert (await data_api.client.get("/api/v1/workouts/profile")).status_code == 404
    assert (
        await data_api.client.post("/api/v1/workouts/enrollment", content="not json")
    ).status_code == 404


async def test_allowlist_uses_stable_identity_and_public_flag(data_api, monkeypatch):
    configured = Settings(
        database_url="postgresql://localhost/test",
        openai_api_key="test",
        environment="test",
        workouts_api_enabled=True,
        workouts_tester_user_ids=" owner ,owner ",
    )
    monkeypatch.setattr(security, "get_settings", lambda: configured)
    assert (await data_api.client.get("/api/v1/workouts/enrollment")).status_code == 200
    assert (
        await data_api.client.get("/api/v1/workouts/enrollment", headers={"X-Test-User": "other"})
    ).status_code == 403
    assert "user_distinct_subject" not in configured.workouts_testers


async def test_anonymous_cannot_access_product_data(data_api):
    del data_api.app.dependency_overrides[get_current_user]
    response = await data_api.client.get("/api/v1/workouts/profile")
    assert response.status_code == 401


@pytest.mark.parametrize(
    "path",
    ["profile", "library", "programs", "sessions", "activities", "export", "grants", "ai-consent"],
)
async def test_enrollment_precedes_all_private_datasets(data_api, path):
    assert (await data_api.client.get(f"/api/v1/workouts/{path}")).status_code == 409


@pytest.mark.parametrize(
    "changes",
    [
        {"adult_confirmed": False},
        {"shared_account_deletion_acknowledged": False},
        {"disclosure_version": 2},
        {"adult_confirmed": "true"},
        {"user_id": "other"},
    ],
)
async def test_enrollment_rejects_missing_disclosure_and_untrusted_owner_fields(data_api, changes):
    assert (
        await data_api.client.post("/api/v1/workouts/enrollment", json={**ENROLL, **changes})
    ).status_code == 422
    async with data_api.sessions() as db:
        assert await db.get(WorkoutsMembership, "owner") is None


async def test_enrollment_and_profile_are_persisted_with_optimistic_revision(data_api):
    initial = (await data_api.client.get("/api/v1/workouts/enrollment")).json()
    assert initial["generation"] is None and not initial["enrolled"]
    assert (await enroll(data_api))["generation"] == 1
    empty = await data_api.client.get("/api/v1/workouts/profile")
    assert empty.json() is None and empty.headers["X-Workouts-Revision"] == "0"
    headers = {**GENERATION, "If-Match": '"0"'}
    first = await data_api.client.put(
        "/api/v1/workouts/profile",
        headers=headers,
        json={"weight_kg": 80, "equipment": [], "available_days": [0, 2]},
    )
    assert first.status_code == 200 and first.json()["adult_confirmed"] is True
    assert first.headers["X-Workouts-Revision"] == "1"
    stale = await data_api.client.put(
        "/api/v1/workouts/profile", headers=headers, json={"weight_kg": 90}
    )
    assert stale.status_code == 409
    assert (await data_api.client.get("/api/v1/workouts/profile")).json()["weight_kg"] == 80
    assert (
        await data_api.client.put("/api/v1/workouts/profile", headers=GENERATION, json={})
    ).status_code == 428
    assert (
        await data_api.client.put(
            "/api/v1/workouts/profile",
            headers={**GENERATION, "If-Match": "1"},
            json={"user_id": "other"},
        )
    ).status_code == 422


async def test_concurrent_profile_saves_conflict_instead_of_overwrite(data_api):
    await enroll(data_api)
    responses = await asyncio.gather(
        *(
            data_api.client.put(
                "/api/v1/workouts/profile",
                json={"weight_kg": weight},
                headers={**GENERATION, "If-Match": "0"},
            )
            for weight in (80, 90)
        )
    )
    assert sorted(response.status_code for response in responses) == [200, 409]


async def test_library_versions_preserve_original_and_hide_other_owners(data_api):
    row = await workout(data_api)
    await enroll(data_api, other=True)
    assert (
        await data_api.client.get("/api/v1/workouts/library", headers={"X-Test-User": "other"})
    ).json() == []
    assert (
        await data_api.client.get(
            f"/api/v1/workouts/library/{row['id']}", headers={"X-Test-User": "other"}
        )
    ).status_code == 404
    changed = await data_api.client.put(
        f"/api/v1/workouts/library/{row['id']}?expected_revision=1",
        json={**WORKOUT, "title": "Edited"},
        headers=GENERATION,
    )
    assert changed.status_code == 200 and changed.json()["revision"] == 2
    versions = (await data_api.client.get(f"/api/v1/workouts/library/{row['id']}/versions")).json()
    assert [version["content"]["title"] for version in versions] == ["Edited", "Fixture strength"]
    assert versions[0]["content"]["parent_version_id"] == versions[1]["id"]
    assert (
        await data_api.client.put(
            f"/api/v1/workouts/library/{row['id']}?expected_revision=1",
            json=WORKOUT,
            headers=GENERATION,
        )
    ).status_code == 409


@pytest.mark.parametrize(
    "changes",
    [
        {"id": "forged"},
        {"version": 2},
        {"parent_version_id": "forged"},
        {"app_user_id": "other"},
        {"source_url": "file:///tmp/secret"},
        {"source_url": "https://name:password@example.test"},
        {"provenance": "made_up"},
        {"provenance": "source"},
        {"provenance": "suggestion"},
        {"title": " "},
    ],
)
async def test_library_rejects_untrusted_metadata_and_source_claims(data_api, changes):
    await enroll(data_api)
    assert (
        await data_api.client.post(
            "/api/v1/workouts/library", json={**WORKOUT, **changes}, headers=GENERATION
        )
    ).status_code == 422


async def test_concurrent_workout_updates_allocate_only_one_next_version(data_api):
    row = await workout(data_api)
    responses = await asyncio.gather(
        *(
            data_api.client.put(
                f"/api/v1/workouts/library/{row['id']}?expected_revision=1",
                json={**WORKOUT, "title": title},
                headers=GENERATION,
            )
            for title in ("First", "Second")
        )
    )
    assert sorted(response.status_code for response in responses) == [200, 409]
    async with data_api.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(WorkoutVersion)) == 2


@pytest.mark.parametrize("instructions", [None, [], ["Rest after each round"]])
async def test_restore_appends_snapshot_without_rewriting_versions_or_recorded_actuals(data_api, monkeypatch, instructions):
    row = await workout(data_api)
    session = await data_api.client.post("/api/v1/workouts/sessions", json=session_payload(row), headers=GENERATION)
    versions_url = f"/api/v1/workouts/library/{row['id']}/versions"
    first = (await data_api.client.get(versions_url)).json()[0]
    # Generated prescriptions and forward-compatible fields are trusted only
    # because this fixture inserts them as immutable server-owned snapshots.
    async with data_api.sessions() as db:
        saved = await db.get(WorkoutRecord, row["id"])
        trusted = {**saved.content, "provenance": "suggestion", "notes": ["Private note"],
                   "future_instructions": ["Rest after each round"], "version": 2,
                   "parent_version_id": first["id"]}
        if instructions is not None:
            trusted["instructions"] = instructions
        trusted["blocks"][0]["exercises"][0]["instructions"] = "Keep heels down."
        saved.content, saved.revision = trusted, 2
        original = WorkoutVersion(app_user_id="owner", generation=1, workout_id=saved.id, revision=2, content=trusted)
        db.add(original)
        await db.commit()
        original_id = str(original.id)
    changed = await data_api.client.put(f"/api/v1/workouts/library/{row['id']}?expected_revision=2", json={**WORKOUT, "title": "Later edit"}, headers=GENERATION)
    assert changed.status_code == 200
    before = (await data_api.client.get(versions_url)).json()
    from unittest.mock import AsyncMock

    from app.domains.workouts import export_service, source_media
    invalidated, retained = AsyncMock(), AsyncMock()
    monkeypatch.setattr(export_service, "invalidate_export_snapshots", invalidated)
    monkeypatch.setattr(source_media, "retain_source_cover", retained)
    result = await data_api.client.post(f"{versions_url}/{original_id}/restore?expected_revision=3", headers=GENERATION)
    assert result.status_code == 200, result.text
    restored = result.json()
    assert restored["revision"] == 4
    assert restored["content"] == {**trusted, "version": 4, "parent_version_id": before[0]["id"]}
    assert (await data_api.client.get(versions_url)).json()[1:] == before
    assert (await data_api.client.get("/api/v1/workouts/sessions")).json()[0] == session.json()
    invalidated.assert_awaited_once()
    retained.assert_awaited_once()
    # A lost acknowledgement retried with the same frozen revision cannot append twice.
    assert (await data_api.client.post(f"{versions_url}/{original_id}/restore?expected_revision=3", headers=GENERATION)).status_code == 409


async def test_restore_rejects_other_workouts_owners_and_stale_generations(data_api):
    row, another = await workout(data_api), await workout(data_api)
    version = (await data_api.client.get(f"/api/v1/workouts/library/{row['id']}/versions")).json()[0]
    url = f"/api/v1/workouts/library/{row['id']}/versions/{version['id']}/restore?expected_revision=1"
    await enroll(data_api, other=True)
    assert (await data_api.client.post(url, headers={**GENERATION, "X-Test-User": "other"})).status_code == 404
    assert (await data_api.client.post(url.replace(row['id'], another['id']), headers=GENERATION)).status_code == 404
    assert (await data_api.client.post(url, headers={"X-Workouts-Generation": "2"})).status_code == 409
    responses = await asyncio.gather(*(data_api.client.post(url, headers=GENERATION) for _ in range(2)))
    assert sorted(response.status_code for response in responses) == [200, 409]


async def test_restore_bounds_complete_version_before_any_side_effect(data_api, monkeypatch):
    import json
    import math
    from unittest.mock import AsyncMock

    from app.domains.workouts import export_service, source_media
    from app.domains.workouts.router import bounded_content

    template = await workout(data_api)
    candidate = {**template["content"], "notes": []}
    target = 240 * 1024 - 8

    def size():
        return len(json.dumps(candidate, ensure_ascii=False).encode())

    candidate["notes"] = [""] * math.ceil((target - size() + 2) / 4004)
    remaining = target - size()
    for index in range(len(candidate["notes"])):
        count = min(4000, remaining)
        candidate["notes"][index] = "x" * count
        remaining -= count
    assert remaining == 0 and size() == target
    bounded_content(candidate)
    created = await data_api.client.post("/api/v1/workouts/library",
        json={**WORKOUT, "notes": candidate["notes"]}, headers=GENERATION)
    assert created.status_code == 201, created.text
    row = created.json()
    assert len(json.dumps(row["content"], ensure_ascii=False).encode()) == target
    path = f"/api/v1/workouts/library/{row['id']}"
    versions = (await data_api.client.get(f"{path}/versions")).json()
    invalidated, retained = AsyncMock(), AsyncMock()
    monkeypatch.setattr(export_service, "invalidate_export_snapshots", invalidated)
    monkeypatch.setattr(source_media, "retain_source_cover", retained)

    restored = await data_api.client.post(
        f"{path}/versions/{versions[0]['id']}/restore?expected_revision=1", headers=GENERATION)

    assert restored.status_code == 422 and "saved-record limit" in restored.text
    assert (await data_api.client.get(path)).json() == row
    assert (await data_api.client.get(f"{path}/versions")).json() == versions
    invalidated.assert_not_awaited()
    retained.assert_not_awaited()


async def test_finalized_sessions_are_idempotent_and_snapshot_old_prescription(data_api):
    row = await workout(data_api)
    payload = session_payload(row)
    first = await data_api.client.post(
        "/api/v1/workouts/sessions", json=payload, headers=GENERATION
    )
    assert first.status_code == 201, first.text
    await data_api.client.put(
        f"/api/v1/workouts/library/{row['id']}?expected_revision=1",
        json={**WORKOUT, "title": "Later edit"},
        headers=GENERATION,
    )
    retry = await data_api.client.post(
        "/api/v1/workouts/sessions", json=payload, headers=GENERATION
    )
    assert retry.status_code == 200 and retry.json() == first.json()
    assert retry.json()["content"]["prescription_snapshot"]["title"] == "Fixture strength"
    assert (
        await data_api.client.post(
            "/api/v1/workouts/sessions", json={**payload, "status": "partial"}, headers=GENERATION
        )
    ).status_code == 409
    async with data_api.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(WorkoutsSession)) == 1


async def test_session_foreign_workout_and_invalid_actual_reference_fail(data_api):
    row = await workout(data_api)
    await enroll(data_api, other=True)
    assert (
        await data_api.client.post(
            "/api/v1/workouts/sessions",
            json=session_payload(row),
            headers={**GENERATION, "X-Test-User": "other"},
        )
    ).status_code == 404
    bad = session_payload(
        row, actuals=[{"block_id": "unknown", "exercise_index": 0, "set_index": 1}]
    )
    assert (
        await data_api.client.post("/api/v1/workouts/sessions", json=bad, headers=GENERATION)
    ).status_code == 422


async def test_corrections_append_actuals_and_do_not_rewrite_original(data_api):
    row = await workout(data_api)
    original = (
        await data_api.client.post(
            "/api/v1/workouts/sessions", json=session_payload(row), headers=GENERATION
        )
    ).json()
    correction = session_payload(
        row,
        supersedes_session_id=original["id"],
        actuals=[
            {
                "block_id": "strength",
                "exercise_index": 0,
                "set_index": 1,
                "reps": 9,
                "completed": True,
            }
        ],
    )
    updated = await data_api.client.post(
        "/api/v1/workouts/sessions", json=correction, headers=GENERATION
    )
    assert updated.status_code == 201
    assert (
        await data_api.client.get(f"/api/v1/workouts/sessions/{original['id']}")
    ).json() == original
    assert len((await data_api.client.get("/api/v1/workouts/sessions")).json()) == 1
    assert (
        len((await data_api.client.get("/api/v1/workouts/sessions?include_superseded=true")).json())
        == 2
    )
    assert (
        await data_api.client.post(
            "/api/v1/workouts/sessions",
            json=session_payload(row, supersedes_session_id=original["id"]),
            headers=GENERATION,
        )
    ).status_code == 409


async def test_database_rejects_rewriting_versions_or_recorded_actuals(data_api):
    row = await workout(data_api)
    await data_api.client.post(
        "/api/v1/workouts/sessions", json=session_payload(row), headers=GENERATION
    )
    for table in ("workouts_library_versions", "workouts_sessions"):
        async with data_api.sessions() as db:
            with pytest.raises(DBAPIError, match="immutable"):
                await db.execute(text(f"UPDATE {table} SET content='{{}}'::jsonb"))
            await db.rollback()


async def test_program_persistence_validates_provenance_and_records_session_snapshot(data_api):
    await enroll(data_api)
    proposal = build_program(
        TrainingProfile(
            adult_confirmed=True,
            equipment=[],
            available_days=[0, 2, 4],
            session_minutes=30,
            readiness="ready",
        ),
        date(2026, 10, 12),
        weeks=1,
    )
    assert proposal.status == "ready"
    payload = {"title": "Fixture program", "proposal": proposal.model_dump(mode="json")}
    first = await data_api.client.post(
        "/api/v1/workouts/programs", json=payload, headers=GENERATION
    )
    assert first.status_code == 201, first.text
    row = first.json()
    scheduled = payload["proposal"]["sessions"][0]
    completed = {
        "client_session_id": str(uuid4()),
        "program_id": row["id"],
        "program_revision": 1,
        "program_session_id": scheduled["id"],
        "started_at": "2026-10-12T00:00:00Z",
        "finished_at": "2026-10-12T00:20:00Z",
        "status": "partial",
        "actuals": [],
    }
    session = await data_api.client.post(
        "/api/v1/workouts/sessions", json=completed, headers=GENERATION
    )
    assert session.status_code == 201
    assert session.json()["content"]["prescription_snapshot"] == scheduled["workout"]
    changed = await data_api.client.put(
        f"/api/v1/workouts/programs/{row['id']}?expected_revision=1",
        json={**payload, "title": "Revised program"},
        headers=GENERATION,
    )
    assert changed.status_code == 200 and changed.json()["revision"] == 2
    versions = (await data_api.client.get(f"/api/v1/workouts/programs/{row['id']}/versions")).json()
    assert [item["content"]["title"] for item in versions] == ["Revised program", "Fixture program"]
    reread = await data_api.client.get(f"/api/v1/workouts/sessions/{session.json()['id']}")
    assert reread.json()["content"]["prescription_snapshot"] == scheduled["workout"]
    bad = {**payload, "proposal": {**payload["proposal"], "rule_version": "invented"}}
    assert (
        await data_api.client.post("/api/v1/workouts/programs", json=bad, headers=GENERATION)
    ).status_code == 422


async def test_ai_and_cross_app_permissions_are_opt_in_and_owner_scoped(data_api):
    await enroll(data_api)
    assert (await data_api.client.get("/api/v1/workouts/grants")).json() == []
    assert (await data_api.client.get("/api/v1/workouts/ai-consent")).json()["accepted"] is False
    saved = await data_api.client.put(
        "/api/v1/workouts/grants",
        json={"scopes": ["recipes_library_context", "health_activity_read"]},
        headers=GENERATION,
    )
    assert saved.status_code == 200 and len(saved.json()) == 2
    assert (
        await data_api.client.put(
            "/api/v1/workouts/grants", json={"scopes": ["recipes_all_health"]}, headers=GENERATION
        )
    ).status_code == 422
    consent = await data_api.client.put(
        "/api/v1/workouts/ai-consent",
        json={"accepted": True, "disclosure_version": 1},
        headers=GENERATION,
    )
    assert consent.json()["accepted"] is True
    await enroll(data_api, other=True)
    assert (
        await data_api.client.get("/api/v1/workouts/grants", headers={"X-Test-User": "other"})
    ).json() == []
    assert (
        await data_api.client.get("/api/v1/workouts/ai-consent", headers={"X-Test-User": "other"})
    ).json()["accepted"] is False
    revoked = await data_api.client.put(
        "/api/v1/workouts/ai-consent",
        json={"accepted": False, "disclosure_version": 1},
        headers=GENERATION,
    )
    assert revoked.json()["accepted"] is False and revoked.json()["accepted_at"] is None


async def test_product_deletion_preserves_recipes_and_fences_stale_replays(data_api):
    row = await workout(data_api)
    await data_api.client.post(
        "/api/v1/workouts/sessions", json=session_payload(row), headers=GENERATION
    )
    async with data_api.sessions() as db:
        recipe = Recipe(
            source_url="manual://fixture",
            source_type="manual",
            extracted={"title": "Preserved"},
            user_id="owner",
        )
        identity = ClerkIdentity(
            app_user_id="owner",
            issuer="https://example.test",
            clerk_user_id="user_distinct_subject",
        )
        db.add_all([recipe, identity])
        await db.commit()
        recipe_id = recipe.id
    deleted = await data_api.client.delete("/api/v1/workouts/data", headers=GENERATION)
    assert (
        deleted.status_code == 200
        and deleted.json()["generation"] == 2
        and not deleted.json()["enrolled"]
    )
    assert (
        await data_api.client.delete("/api/v1/workouts/data", headers=GENERATION)
    ).json() == deleted.json()
    assert (
        await data_api.client.post("/api/v1/workouts/enrollment", json=ENROLL)
    ).status_code == 409
    await enroll(data_api, generation=2)
    assert (
        await data_api.client.post("/api/v1/workouts/library", json=WORKOUT, headers=GENERATION)
    ).status_code == 409
    assert (
        await data_api.client.delete("/api/v1/workouts/data", headers=GENERATION)
    ).status_code == 409
    assert (await data_api.client.get("/api/v1/workouts/library")).json() == []
    async with data_api.sessions() as db:
        assert await db.get(AppUser, "owner") is not None
        assert await db.get(Recipe, recipe_id) is not None
        assert await db.scalar(select(func.count()).select_from(ClerkIdentity)) == 1
        assert await db.scalar(select(func.count()).select_from(WorkoutsSession)) == 0


async def test_waiting_write_observes_product_deletion_tombstone(data_api, monkeypatch):
    await enroll(data_api)
    entered = asyncio.Event()
    original = lifecycle.lock_owner

    async def observed_lock(db, identifier):
        entered.set()
        await original(db, identifier)

    async with data_api.sessions() as deletion_db:
        await original(deletion_db, "owner")
        membership = await deletion_db.get(WorkoutsMembership, "owner")
        monkeypatch.setattr(lifecycle, "lock_owner", observed_lock)
        waiting = asyncio.create_task(
            data_api.client.post("/api/v1/workouts/library", json=WORKOUT, headers=GENERATION)
        )
        await asyncio.wait_for(entered.wait(), timeout=5)
        await lifecycle.erase_product_data(deletion_db, membership, 1)
        await deletion_db.commit()
        assert (await asyncio.wait_for(waiting, timeout=5)).status_code == 409


async def test_legacy_whole_account_delete_cascades_workouts_and_blocks_late_writes(
    data_api, monkeypatch
):
    row = await workout(data_api)
    await data_api.client.post(
        "/api/v1/workouts/sessions", json=session_payload(row), headers=GENERATION
    )
    entered = asyncio.Event()
    original = lifecycle.lock_owner

    async def observed_lock(db, identifier):
        entered.set()
        await original(db, identifier)

    async with data_api.sessions() as deletion_db:
        await original(deletion_db, "owner")
        monkeypatch.setattr(lifecycle, "lock_owner", observed_lock)
        waiting = asyncio.create_task(
            data_api.client.post("/api/v1/workouts/library", json=WORKOUT, headers=GENERATION)
        )
        await asyncio.wait_for(entered.wait(), timeout=5)
        await delete_account(db=deletion_db, user=user())
        assert (await asyncio.wait_for(waiting, timeout=5)).status_code == 404
    async with data_api.sessions() as db:
        assert await db.get(AppUser, "owner") is None
        for table in WORKOUTS_TABLES:
            assert await db.scalar(select(func.count()).select_from(table)) == 0
        assert await db.get(AppUser, "other") is not None


async def test_export_is_paginated_owner_only_and_includes_versions(data_api):
    await workout(data_api)
    await data_api.client.post(
        "/api/v1/workouts/library", json={**WORKOUT, "title": "Second"}, headers=GENERATION
    )
    exported = await data_api.client.get("/api/v1/workouts/export?limit=1")
    assert exported.status_code == 200 and exported.headers["Cache-Control"] == "no-store"
    content = exported.json()
    assert content["totals"]["workouts"] == 2 and content["has_more"]["workouts"] is True
    next_page = (await data_api.client.get("/api/v1/workouts/export?limit=1&offset=1")).json()
    assert next_page["datasets"]["workouts"][0]["id"] != content["datasets"]["workouts"][0]["id"]
    assert content["totals"]["workout_versions"] == 2
    assert content["datasets"]["workout_versions"][0]["workout_id"] is not None
    assert "app_user_id" not in exported.text and "user_distinct_subject" not in exported.text


async def test_manual_activity_cannot_forge_provider_origin(data_api):
    await enroll(data_api)
    assert (
        await data_api.client.post(
            "/api/v1/workouts/activities",
            json={"date": "2026-10-10", "name": "Basketball", "duration_minutes": 45},
            headers=GENERATION,
        )
    ).status_code == 201
    assert (
        await data_api.client.post(
            "/api/v1/workouts/activities",
            json={"date": "2026-10-10", "name": "Basketball", "origin_id": "healthkit:fake"},
            headers=GENERATION,
        )
    ).status_code == 422


async def test_saved_requests_and_read_pages_are_bounded(data_api):
    await enroll(data_api)
    assert (await data_api.client.get("/api/v1/workouts/library?limit=10000")).status_code == 422
    assert (await data_api.client.get("/api/v1/workouts/export?limit=11")).status_code == 422
    assert (
        await data_api.client.put(
            "/api/v1/workouts/profile",
            json={"limitations": ["x" * 5000]},
            headers={**GENERATION, "If-Match": "0"},
        )
    ).status_code == 422
    assert (
        await data_api.client.post(
            "/api/v1/workouts/library", content=b"x" * (256 * 1024 + 1), headers=GENERATION
        )
    ).status_code == 413


async def test_optional_readiness_and_migration_are_noops_when_disabled():
    class ForbiddenEngine:
        def begin(self):
            raise AssertionError("Disabled optional migration must not touch the database")

    class ForbiddenFactory:
        def __call__(self):
            raise AssertionError("Disabled optional readiness must not touch the database")

    configured = Settings(
        database_url="postgresql://localhost/test", openai_api_key="test", environment="test"
    )
    await migration.run_migration(configured=configured, migration_engine=ForbiddenEngine())
    await verify_workouts_schema(ForbiddenFactory(), settings=configured)


async def test_optional_schema_is_verified_and_separate_from_recipes_metadata(data_api):
    assert not any(name.startswith("workouts_") for name in RecipesBase.metadata.tables)
    await verify_workouts_schema(data_api.sessions, settings=settings())
    async with data_api.engine.begin() as connection:
        assert await connection.scalar(text("SELECT MAX(version) FROM schema_migrations")) == 33
        await connection.execute(
            text("ALTER TABLE workouts_sessions DISABLE TRIGGER immutable_workouts_snapshot")
        )
    with pytest.raises(RuntimeError, match="immutable snapshot"):
        await verify_workouts_schema(data_api.sessions, settings=settings())


async def test_production_migration_requires_restore_point_and_is_idempotent(data_api, monkeypatch):
    async with data_api.engine.begin() as connection:
        await connection.execute(text("DELETE FROM workouts_schema_migrations"))
    monkeypatch.delenv("MIGRATION_034_RESTORE_POINT", raising=False)
    configured = Settings(
        database_url="postgresql://localhost/test",
        openai_api_key="test",
        environment="production",
        workouts_api_enabled=True,
    )
    with pytest.raises(RuntimeError, match="MIGRATION_034_RESTORE_POINT"):
        await migration.run_migration(configured=configured, migration_engine=data_api.engine)
    monkeypatch.setenv("MIGRATION_034_RESTORE_POINT", "verified-fixture-restore-point")
    await migration.run_migration(configured=configured, migration_engine=data_api.engine)
    monkeypatch.delenv("MIGRATION_034_RESTORE_POINT")
    await migration.run_migration(configured=configured, migration_engine=data_api.engine)
    async with data_api.sessions() as db:
        assert (
            await db.scalar(
                text("SELECT restore_point FROM workouts_schema_migrations WHERE version=34")
            )
            == "verified-fixture-restore-point"
        )


async def test_database_cascade_is_not_dependent_on_router_cleanup(data_api):
    await workout(data_api)
    async with data_api.sessions() as db:
        await db.execute(delete(AppUser).where(AppUser.id == "owner"))
        await db.commit()
        assert await db.get(WorkoutsMembership, "owner") is None
        assert await db.scalar(select(func.count()).select_from(WorkoutRecord)) == 0


async def test_library_creation_retry_is_idempotent_owner_and_generation_scoped(data_api):
    await enroll(data_api)
    key = str(uuid4())
    headers = {**GENERATION, "Idempotency-Key": key}
    first, second = await asyncio.gather(
        *(
            data_api.client.post("/api/v1/workouts/library", json=WORKOUT, headers=headers)
            for _ in range(2)
        )
    )
    assert sorted([first.status_code, second.status_code]) == [200, 201]
    assert first.json()["id"] == second.json()["id"]
    assert (
        await data_api.client.post(
            "/api/v1/workouts/library", json={**WORKOUT, "title": "Different"}, headers=headers
        )
    ).status_code == 409
    await enroll(data_api, other=True)
    assert (
        await data_api.client.post(
            "/api/v1/workouts/library", json=WORKOUT, headers={**headers, "X-Test-User": "other"}
        )
    ).status_code == 201
    async with data_api.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(WorkoutRecord)) == 2


async def test_program_creation_retry_does_not_duplicate_schedule(data_api):
    await enroll(data_api)
    proposal = build_program(
        TrainingProfile(
            adult_confirmed=True,
            equipment=[],
            available_days=[0, 2, 4],
            session_minutes=30,
            readiness="ready",
        ),
        date(2026, 10, 12),
        weeks=1,
    )
    payload = {"title": "Fixture", "proposal": proposal.model_dump(mode="json")}
    headers = {**GENERATION, "Idempotency-Key": str(uuid4())}
    first = await data_api.client.post("/api/v1/workouts/programs", json=payload, headers=headers)
    second = await data_api.client.post("/api/v1/workouts/programs", json=payload, headers=headers)
    assert first.status_code == 201 and second.status_code == 200
    assert first.json() == second.json()


@pytest.mark.parametrize("global_delete", [False, True])
async def test_every_populated_product_dataset_is_erased(data_api, global_delete):
    row = await workout(data_api)
    await data_api.client.put(
        "/api/v1/workouts/profile", json={"weight_kg": 80}, headers={**GENERATION, "If-Match": "0"}
    )
    await data_api.client.put(
        "/api/v1/workouts/ai-consent",
        json={"accepted": True, "disclosure_version": 1},
        headers=GENERATION,
    )
    await data_api.client.put(
        "/api/v1/workouts/grants",
        json={"scopes": ["recipes_library_context", "ai_health_context"]},
        headers=GENERATION,
    )
    await data_api.client.post(
        "/api/v1/workouts/activities",
        json={"date": "2026-10-10", "name": "Basketball"},
        headers=GENERATION,
    )
    proposal = build_program(
        TrainingProfile(
            adult_confirmed=True,
            equipment=[],
            available_days=[0, 2, 4],
            session_minutes=30,
            readiness="ready",
        ),
        date(2026, 10, 12),
        weeks=1,
    )
    saved_program = await data_api.client.post(
        "/api/v1/workouts/programs",
        json={"title": "Fixture", "proposal": proposal.model_dump(mode="json")},
        headers=GENERATION,
    )
    assert saved_program.status_code == 201
    await data_api.client.post(
        "/api/v1/workouts/sessions", json=session_payload(row), headers=GENERATION
    )
    async with data_api.sessions() as db:
        for table in WORKOUTS_TABLES:
            assert await db.scalar(select(func.count()).select_from(table)) > 0, table.name
    if global_delete:
        async with data_api.sessions() as db:
            await delete_account(db=db, user=user())
    else:
        assert (
            await data_api.client.delete("/api/v1/workouts/data", headers=GENERATION)
        ).status_code == 200
    async with data_api.sessions() as db:
        for table in WORKOUTS_TABLES:
            expected = 1 if table.name == "workouts_memberships" and not global_delete else 0
            assert await db.scalar(select(func.count()).select_from(table)) == expected, table.name


async def test_chunked_request_without_content_length_is_still_bounded(data_api):
    async def chunks():
        for _ in range(4):
            yield b"x" * 100000

    response = await data_api.client.post(
        "/api/v1/workouts/library", content=chunks(), headers=GENERATION
    )
    assert response.status_code == 413


@pytest.mark.parametrize("value", [True, "10", 10.0])
async def test_actual_repetitions_are_numbers_not_coerced_booleans_or_strings(data_api, value):
    row = await workout(data_api)
    payload = session_payload(
        row,
        actuals=[
            {
                "block_id": "strength",
                "exercise_index": 0,
                "set_index": 1,
                "reps": value,
                "completed": True,
            }
        ],
    )
    assert (
        await data_api.client.post("/api/v1/workouts/sessions", json=payload, headers=GENERATION)
    ).status_code == 422


async def test_circuit_rounds_and_unilateral_sides_are_distinct_actuals(data_api):
    row = await workout(data_api)
    actuals = [
        {
            "block_id": "strength",
            "exercise_index": 0,
            "set_index": 1,
            "round_index": round_index,
            "side": side,
            "reps": 10,
            "effort": 7,
            "completed": True,
        }
        for round_index in (1, 2)
        for side in ("left", "right")
    ]
    response = await data_api.client.post(
        "/api/v1/workouts/sessions", json=session_payload(row, actuals=actuals), headers=GENERATION
    )
    assert response.status_code == 201
    assert len(response.json()["content"]["actuals"]) == 4
    duplicate = await data_api.client.post(
        "/api/v1/workouts/sessions",
        json=session_payload(row, actuals=actuals + [actuals[0]]),
        headers=GENERATION,
    )
    assert duplicate.status_code == 422


async def test_older_edit_preserves_instructions_and_new_client_can_clear_them(data_api):
    await enroll(data_api)
    original = {"title": "Cues", "instructions": ["Rest after rounds"], "notes": ["Private"],
        "blocks": [{"id": "flow", "label": "Flow", "exercises": [
            {"name": "Row", "reps_min": 5, "instructions": "Keep back steady"},
            {"name": "Squat", "reps_min": 10, "instructions": "Keep heels down"}]}]}
    created = await data_api.client.post("/api/v1/workouts/library", json=original, headers=GENERATION)
    assert created.status_code == 201, created.text
    identifier = created.json()["id"]
    legacy = {"title": "Edited", "notes": ["Still private"], "blocks": [{"id": "flow", "label": "Flow",
        "exercises": [{"name": "Squat", "reps_min": 12}, {"name": "Row", "reps_min": 5}]}]}
    edited = await data_api.client.put(f"/api/v1/workouts/library/{identifier}?expected_revision=1",
        json=legacy, headers=GENERATION)
    assert edited.status_code == 200, edited.text
    content = edited.json()["content"]
    assert content["instructions"] == ["Rest after rounds"]
    assert [ex["instructions"] for ex in content["blocks"][0]["exercises"]] == ["Keep heels down", "Keep back steady"]
    legacy["instructions"] = []
    legacy["blocks"][0]["exercises"][0]["instructions"] = None
    cleared = await data_api.client.put(f"/api/v1/workouts/library/{identifier}?expected_revision=2",
        json=legacy, headers=GENERATION)
    assert cleared.status_code == 200, cleared.text
    assert not cleared.json()["content"].get("instructions")
    assert not cleared.json()["content"]["blocks"][0]["exercises"][0].get("instructions")
    assert cleared.json()["content"]["blocks"][0]["exercises"][1]["instructions"] == "Keep back steady"


async def test_cleared_instructions_stay_cleared_in_saved_session_and_legacy_edit(data_api):
    from app.domains.workouts.coach import source_flow_context

    await enroll(data_api)
    quote = "Rest after each round."
    original = WORKOUT | {"provenance": "source", "source_url": "https://example.test/workout",
                          "instructions": [quote], "notes": [quote]}
    original["blocks"] = [WORKOUT["blocks"][0] | {"evidence": [
        {"field": "workout_notes", "wording": quote, "location": "caption"}]}]
    created = await data_api.client.post("/api/v1/workouts/library", json=original, headers=GENERATION)
    assert created.status_code == 201, created.text
    identifier = created.json()["id"]
    cleared = await data_api.client.put(f"/api/v1/workouts/library/{identifier}?expected_revision=1",
        json=original | {"instructions": []}, headers=GENERATION)
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["content"]["instructions"] == []
    legacy = {key: value for key, value in original.items() if key != "instructions"}
    edited = await data_api.client.put(f"/api/v1/workouts/library/{identifier}?expected_revision=2",
        json=legacy, headers=GENERATION)
    assert edited.status_code == 200, edited.text
    assert edited.json()["content"]["instructions"] == []
    saved = await data_api.client.post("/api/v1/workouts/sessions",
        json=session_payload(edited.json()), headers=GENERATION)
    assert saved.status_code == 201, saved.text
    snapshot = saved.json()["content"]["prescription_snapshot"]
    assert snapshot["instructions"] == [] and snapshot["notes"] == [quote]
    assert source_flow_context(snapshot) == []


def near_record_limit_workout():
    """Valid input that exceeds the record cap only after server version IDs."""
    from app.domains.workouts.router import validated_workout
    from app.domains.workouts.schemas import WorkoutContent

    content = validated_workout(WorkoutContent.model_validate(WORKOUT))
    content["notes"] = []
    while True:
        content["notes"].append("")
        remaining = 240 * 1024 - 1 - len(json.dumps(content, ensure_ascii=False).encode())
        content["notes"][-1] = (str(len(content["notes"])) + ":" + "x" * 4000)[:min(4000, remaining)]
        if remaining <= 4000:
            break
    assert len(json.dumps(content, ensure_ascii=False).encode()) == 240 * 1024 - 1
    return {key: value for key, value in content.items() if key not in {"id", "version", "parent_version_id"}}


async def test_append_rejects_final_version_size_before_retention_or_export_mutations(data_api, monkeypatch):
    from app.domains.workouts import export_service, source_media

    created = await workout(data_api)
    calls = []

    async def early(*args, **kwargs):
        calls.append(True)
        raise AssertionError("No side effects before final candidate bounds")

    monkeypatch.setattr(source_media, "retain_source_cover", early)
    monkeypatch.setattr(export_service, "invalidate_export_snapshots", early)
    rejected = await data_api.client.put(f"/api/v1/workouts/library/{created['id']}?expected_revision=1",
        headers=GENERATION, json=near_record_limit_workout())
    assert rejected.status_code == 422, rejected.text
    assert not calls
    assert (await data_api.client.get(f"/api/v1/workouts/library/{created['id']}")).json() == created
    async with data_api.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(WorkoutVersion)) == 1


async def test_single_session_schedule_without_profile_preserves_snapshot_and_retry(data_api):
    from app.domains.workouts.programming import RULE_VERSION

    await enroll(data_api)
    payload = {"title": "Basketball warmup", "proposal": {
        "status": "ready", "rule_version": RULE_VERSION, "source_ids": [],
        "progression_policy": "One saved workout scheduled once. No automatic progression.",
        "sessions": [{"id": "one-session", "date": "2026-11-04",
                      "purpose": "Warmup · 18:30", "workout": WORKOUT}],
    }}
    headers = GENERATION | {"Idempotency-Key": str(uuid4())}
    first = await data_api.client.post("/api/v1/workouts/programs", json=payload, headers=headers)
    assert first.status_code == 201, first.text
    replay = await data_api.client.post("/api/v1/workouts/programs", json=payload, headers=headers)
    assert replay.status_code == 200, replay.text
    assert replay.json()["id"] == first.json()["id"]
    sessions = first.json()["content"]["proposal"]["sessions"]
    assert len(sessions) == 1
    assert sessions[0]["purpose"] == "Warmup · 18:30"
    assert sessions[0]["workout"]["blocks"][0]["exercises"][0]["sets"] == 2
