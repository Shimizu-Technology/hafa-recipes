"""Focused unit and synthetic PostgreSQL tests for POST /api/v1/baby/labor/links/refresh (#1114)."""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import event, select, update

from app.auth import ClerkUser
from app.domains.baby import labor_projection as labor_projection_mod
from app.domains.baby import labor_router as labor_router_mod
from app.domains.baby import router as baby_router_mod
from app.domains.baby.access import AccessChanged, BabyAccess, access_for, touch
from app.domains.baby.attachments import attachment_prefix, retire_unreferenced_attachments
from app.domains.baby.dependencies import get_db
from app.domains.baby.labor_storage import upsert_labor_association
from app.domains.baby.models import (
    BabyAttachment,
    BabyChild,
    BabyMembership,
    BabyRecord,
    BabySpace,
    BabySpaceMember,
)
from app.domains.baby.security import require_baby_user
from app.models.identity import AppUser
from tests import test_baby_integration as shared

NOW = datetime(2026, 12, 13, 12, 0, tzinfo=UTC)
LABOR_HEADERS = {
    "X-Baby-Client": "3",
    "X-Baby-Labor": "1",
    "X-Baby-Generation": "1",
}

baby_api = shared.baby_api


class _FakeDb:
    def __init__(self, *, scalar_results=None, scalars_results=None):
        self.rollbacks = 0
        self.commits = 0
        self.scalar_calls = 0
        self.scalars_calls = 0
        self._scalar_results = list(scalar_results or [])
        self._scalars_results = list(scalars_results or [])

    async def rollback(self):
        self.rollbacks += 1

    async def commit(self):
        self.commits += 1

    async def scalar(self, *_args, **_kwargs):
        self.scalar_calls += 1
        if self._scalar_results:
            return self._scalar_results.pop(0)
        return True

    async def scalars(self, *_args, **_kwargs):
        self.scalars_calls += 1
        if self._scalars_results:
            return self._scalars_results.pop(0)
        return []

    async def execute(self, *_args, **_kwargs):
        # No saved Check revisions; test_baby_labor_check_time.py covers those on PostgreSQL.
        return SimpleNamespace(all=list)


def _make_grant(
    *,
    space_id: UUID,
    kind: str,
    role: str = "parent",
    generation: int = 1,
    access_version: int = 1,
    created_by: str = "owner",
    status: str = "active",
):
    space = SimpleNamespace(
        id=space_id,
        kind=kind,
        status=status,
        created_by=created_by,
        generation=generation,
    )
    return SimpleNamespace(
        id=space_id,
        space=space,
        role=role,
        generation=generation,
        access_version=access_version,
        transaction=None,
    )


def _make_access(
    *,
    actor: str = "owner",
    personal_space_id: UUID,
    personal_generation: int = 1,
    family_space_id: UUID | None = None,
    family_role: str = "parent",
    family_generation: int = 2,
    family_access_version: int = 3,
    client: str | None = "3",
    enabled: bool = True,
    include_personal_grant: bool = True,
):
    spaces = []
    if include_personal_grant:
        spaces.append(
            _make_grant(
                space_id=personal_space_id,
                kind="personal",
                role="parent",
                generation=personal_generation,
                access_version=1,
                created_by=actor,
            )
        )
    if family_space_id is not None:
        spaces.append(
            _make_grant(
                space_id=family_space_id,
                kind="family",
                role=family_role,
                generation=family_generation,
                access_version=family_access_version,
                created_by="owner",
            )
        )
    member = SimpleNamespace(
        app_user_id=actor,
        status="active",
        generation=personal_generation,
        personal_space_id=personal_space_id,
    )
    return BabyAccess(
        actor=actor,
        member=member,
        spaces=tuple(spaces),
        member_spaces=tuple(spaces),
        target=None,
        enabled=enabled,
        client=client,
    )


def _make_record(
    *,
    record_id: UUID | None = None,
    app_user_id: str = "owner",
    space_id: UUID,
    generation: int = 1,
    kind: str = "journal",
    child_id: UUID | None = None,
    data: dict | None = None,
    deleted_at=None,
    revision: int = 1,
):
    return SimpleNamespace(
        id=record_id or uuid4(),
        app_user_id=app_user_id,
        space_id=space_id,
        generation=generation,
        kind=kind,
        title="Synthetic check",
        body="",
        child_id=child_id,
        occurred_at=NOW,
        data=dict(data) if data is not None else {"birth_step": "check", "check": {"dilation_cm": 4}, "just_me": True},
        revision=revision,
        created_at=NOW,
        updated_at=NOW,
        deleted_at=deleted_at,
    )


def _build_test_app(db, *, actor: str = "owner") -> FastAPI:
    app = FastAPI()
    app.include_router(labor_router_mod.router, prefix="/api/v1/baby")

    async def fake_db():
        yield db

    async def fake_user():
        return ClerkUser(
            id=actor,
            clerk_user_id=f"user_{actor}",
            clerk_issuer="https://clerk.example.test",
            clerk_environment="development",
            email=f"{actor}@example.test",
        )

    app.dependency_overrides[get_db] = fake_db
    app.dependency_overrides[require_baby_user] = fake_user
    return app


def _enable_settings(monkeypatch, *, baby_api_enabled: bool = True, baby_family_enabled: bool = True):
    settings = SimpleNamespace(
        baby_api_enabled=baby_api_enabled,
        baby_family_enabled=baby_family_enabled,
    )
    monkeypatch.setattr("app.domains.baby.security.get_settings", lambda: settings)
    monkeypatch.setattr("app.domains.baby.access.get_settings", lambda: settings)
    return settings


@pytest.mark.asyncio
async def test_refresh_route_registered_without_url_ids():
    app = FastAPI()
    app.include_router(baby_router_mod.router)
    paths = app.openapi()["paths"]
    assert "/api/v1/baby/labor/links/refresh" in paths
    assert set(paths["/api/v1/baby/labor/links/refresh"].keys()) == {"post"}
    assert "{" not in "/api/v1/baby/labor/links/refresh"


@pytest.mark.asyncio
async def test_refresh_rejects_disabled_api_and_disabled_family_spaces(monkeypatch):
    db = _FakeDb()
    app = _build_test_app(db)

    _enable_settings(monkeypatch, baby_api_enabled=False, baby_family_enabled=True)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        res = await client.post(
            "/api/v1/baby/labor/links/refresh",
            headers=LABOR_HEADERS,
            json={"record_ids": [str(uuid4())]},
        )
    assert res.status_code == 404

    _enable_settings(monkeypatch, baby_api_enabled=True, baby_family_enabled=False)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        res = await client.post(
            "/api/v1/baby/labor/links/refresh",
            headers=LABOR_HEADERS,
            json={"record_ids": [str(uuid4())]},
        )
    assert res.status_code == 404
    assert db.rollbacks == 0


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("headers", "expected_status"),
    [
        ({"X-Baby-Labor": "1", "X-Baby-Generation": "1"}, 403),
        ({"X-Baby-Client": "2", "X-Baby-Labor": "1", "X-Baby-Generation": "1"}, 403),
        ({"X-Baby-Client": "3", "X-Baby-Generation": "1"}, 403),
        ({"X-Baby-Client": "3", "X-Baby-Labor": "0", "X-Baby-Generation": "1"}, 403),
        ({"X-Baby-Client": "3", "X-Baby-Labor": "2", "X-Baby-Generation": "1"}, 403),
        ({"X-Baby-Client": "3", "X-Baby-Labor": "1"}, 422),
        ({"X-Baby-Client": "3", "X-Baby-Labor": "1", "X-Baby-Generation": "0"}, 422),
        ({"X-Baby-Client": "3", "X-Baby-Labor": "1", "X-Baby-Generation": "not-an-int"}, 422),
    ],
)
async def test_refresh_requires_headers_and_generation_fence(monkeypatch, headers, expected_status):
    _enable_settings(monkeypatch)
    db = _FakeDb()

    async def fail_access_for(*_args, **_kwargs):
        raise AssertionError("Must fail closed before locking access")

    monkeypatch.setattr(labor_router_mod, "access_for", fail_access_for)
    app = _build_test_app(db)

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        res = await client.post(
            "/api/v1/baby/labor/links/refresh",
            headers=headers,
            json={"record_ids": [str(uuid4())]},
        )

    assert res.status_code == expected_status
    assert db.rollbacks == 0


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "payload",
    [
        {},
        {"record_ids": []},
        {"record_ids": [str(uuid4()) for _ in range(51)]},
        {"record_ids": ["not-a-uuid"]},
        {"record_ids": [12345]},
        {"record_ids": str(uuid4())},
        {"record_ids": [str(uuid4())], "extra": True},
        {"record_ids": ["11111111-1111-1111-1111-111111111111", "11111111-1111-1111-1111-111111111111"]},
        {"record_ids": ["11111111-1111-1111-1111-111111111111", "11111111111111111111111111111111"]},
    ],
)
async def test_refresh_enforces_strict_json_and_bounded_distinct_ids(monkeypatch, payload):
    _enable_settings(monkeypatch)
    db = _FakeDb()

    async def fail_access_for(*_args, **_kwargs):
        raise AssertionError("Invalid payload must fail closed before locking access")

    monkeypatch.setattr(labor_router_mod, "access_for", fail_access_for)
    app = _build_test_app(db)

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        res = await client.post(
            "/api/v1/baby/labor/links/refresh",
            headers=LABOR_HEADERS,
            json=payload,
        )

    assert res.status_code == 422
    assert db.rollbacks == 0


@pytest.mark.asyncio
async def test_refresh_pre_074_storage_unavailable_returns_retryable_503(monkeypatch):
    _enable_settings(monkeypatch)
    personal_space_id = uuid4()
    access = _make_access(personal_space_id=personal_space_id)
    db = _FakeDb()

    async def fake_access_for(_db, actor, **kwargs):
        assert actor == "owner"
        assert kwargs == {"client": "3", "write": True, "bootstrap": True, "poll": True, "personal_refresh": True}
        return access

    async def fake_storage_available(_db):
        return False

    monkeypatch.setattr(labor_router_mod, "access_for", fake_access_for)
    monkeypatch.setattr(labor_router_mod, "labor_storage_available", fake_storage_available)
    app = _build_test_app(db)

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        res = await client.post(
            "/api/v1/baby/labor/links/refresh",
            headers=LABOR_HEADERS,
            json={"record_ids": [str(uuid4())]},
        )

    assert res.status_code == 503
    assert "gone_ids" not in res.json()
    assert db.commits == 0
    assert db.rollbacks == 2


@pytest.mark.asyncio
async def test_refresh_wrong_personal_generation_and_missing_personal_grant_fail_closed_409(monkeypatch):
    _enable_settings(monkeypatch)
    personal_space_id = uuid4()
    access = _make_access(personal_space_id=personal_space_id, personal_generation=2)
    db = _FakeDb()

    async def fake_access_for(*_args, **_kwargs):
        return access

    async def fail_storage_check(*_args, **_kwargs):
        raise AssertionError("Must reject wrong generation before storage probe")

    monkeypatch.setattr(labor_router_mod, "access_for", fake_access_for)
    monkeypatch.setattr(labor_router_mod, "labor_storage_available", fail_storage_check)
    app = _build_test_app(db)

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        wrong_gen = await client.post(
            "/api/v1/baby/labor/links/refresh",
            headers=LABOR_HEADERS,
            json={"record_ids": [str(uuid4())]},
        )
    assert wrong_gen.status_code == 409
    assert db.commits == 0
    assert db.rollbacks == 2

    no_personal = _make_access(personal_space_id=personal_space_id, include_personal_grant=False)

    async def fake_no_personal(*_args, **_kwargs):
        return no_personal

    monkeypatch.setattr(labor_router_mod, "access_for", fake_no_personal)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        missing_personal = await client.post(
            "/api/v1/baby/labor/links/refresh",
            headers=LABOR_HEADERS,
            json={"record_ids": [str(uuid4())]},
        )
    assert missing_personal.status_code == 409
    assert db.commits == 0


@pytest.mark.asyncio
async def test_refresh_access_changed_retries_once_and_propagates_409_when_persistent(monkeypatch):
    _enable_settings(monkeypatch)
    personal_space_id = uuid4()
    access = _make_access(personal_space_id=personal_space_id)
    row = _make_record(space_id=personal_space_id)
    db = _FakeDb(scalars_results=[[row]])
    attempts = 0

    async def flaky_access_for(*_args, **_kwargs):
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise AccessChanged()
        return access

    async def fake_storage_available(_db):
        return True

    async def fake_resolve(_db, rows, _access, *, headers=None, storage_available=None):
        assert storage_available is True
        assert [r.id for r in rows] == [row.id]
        return {}

    async def fake_empty_set(*_args, **_kwargs):
        return set()

    monkeypatch.setattr(labor_router_mod, "access_for", flaky_access_for)
    monkeypatch.setattr(labor_router_mod, "labor_storage_available", fake_storage_available)
    monkeypatch.setattr(labor_router_mod, "resolve_labor_associations", fake_resolve)
    monkeypatch.setattr(labor_projection_mod, "readable_journal_children", fake_empty_set)
    monkeypatch.setattr(labor_projection_mod, "readable_visit_events", fake_empty_set)
    monkeypatch.setattr(labor_router_mod, "caregiver_labor_attachments", fake_empty_set)
    app = _build_test_app(db)

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        recovered = await client.post(
            "/api/v1/baby/labor/links/refresh",
            headers=LABOR_HEADERS,
            json={"record_ids": [str(row.id)]},
        )
    assert recovered.status_code == 200
    assert recovered.headers["cache-control"] == "private, no-store"
    assert [item["id"] for item in recovered.json()["records"]] == [str(row.id)]
    assert recovered.json()["gone_ids"] == []
    assert attempts == 2
    assert db.commits == 0
    assert db.rollbacks == 3

    persistent_attempts = 0

    async def always_changed(*_args, **_kwargs):
        nonlocal persistent_attempts
        persistent_attempts += 1
        raise AccessChanged()

    monkeypatch.setattr(labor_router_mod, "access_for", always_changed)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        failed = await client.post(
            "/api/v1/baby/labor/links/refresh",
            headers=LABOR_HEADERS,
            json={"record_ids": [str(row.id)]},
        )
    assert failed.status_code == 409
    assert "gone_ids" not in failed.json()
    assert "Refresh and try again" in failed.text
    assert persistent_attempts == 2
    assert db.commits == 0


@pytest.mark.asyncio
async def test_refresh_delegates_one_batch_and_returns_uniform_gone(monkeypatch):
    _enable_settings(monkeypatch)
    personal_space_id = uuid4()
    family_space_id = uuid4()
    access = _make_access(personal_space_id=personal_space_id, family_space_id=family_space_id)

    eligible_rows = [_make_record(space_id=personal_space_id) for _ in range(45)]
    ineligible_rows = [
        _make_record(space_id=family_space_id, generation=2),  # family space
        _make_record(app_user_id="other", space_id=personal_space_id),  # wrong author
        _make_record(space_id=personal_space_id, data={"note": "ordinary"}),  # non-labor
        _make_record(space_id=personal_space_id, deleted_at=NOW),  # soft-deleted
    ]
    missing_id = uuid4()
    requested_ids = [r.id for r in eligible_rows] + [r.id for r in ineligible_rows] + [missing_id]
    assert len(requested_ids) == 50

    db = _FakeDb(scalars_results=[eligible_rows + ineligible_rows])
    resolve_calls = 0

    async def fake_access_for(*_args, **_kwargs):
        return access

    async def fake_storage_available(_db):
        return True

    async def fake_resolve(_db, rows, _access, *, headers=None, storage_available=None):
        nonlocal resolve_calls
        resolve_calls += 1
        assert len(rows) == 45
        assert storage_available is True
        return {
            eligible_rows[0].id: {
                "child_id": str(uuid4()),
                "child_space_id": str(family_space_id),
                "child_generation": 2,
                "access_version": 3,
                "revision": 1,
                "visit_id": None,
                "phase": "pre_delivery",
                "time_precision": "exact",
            }
        }

    async def fake_empty_set(*_args, **_kwargs):
        return set()

    monkeypatch.setattr(labor_router_mod, "access_for", fake_access_for)
    monkeypatch.setattr(labor_router_mod, "labor_storage_available", fake_storage_available)
    monkeypatch.setattr(labor_router_mod, "resolve_labor_associations", fake_resolve)
    monkeypatch.setattr(labor_projection_mod, "readable_journal_children", fake_empty_set)
    monkeypatch.setattr(labor_projection_mod, "readable_visit_events", fake_empty_set)
    monkeypatch.setattr(labor_router_mod, "caregiver_labor_attachments", fake_empty_set)
    app = _build_test_app(db)

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        res = await client.post(
            "/api/v1/baby/labor/links/refresh",
            headers=LABOR_HEADERS,
            json={"record_ids": [str(rid) for rid in requested_ids]},
        )

    assert res.status_code == 200
    body = res.json()
    assert len(body["records"]) == 45
    assert [item["id"] for item in body["records"]] == [str(r.id) for r in eligible_rows]
    assert "labor_association" in body["records"][0]
    assert "labor_association" not in body["records"][1]
    assert body["gone_ids"] == [str(r.id) for r in ineligible_rows] + [str(missing_id)]
    assert db.scalars_calls == 1
    assert resolve_calls == 1
    assert db.commits == 0


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize("baby_api", [73], indirect=True)
async def test_db_refresh_pre_074_returns_retryable_503_without_cursor_changes(baby_api):
    baby_api.settings.baby_family_enabled = True
    async with baby_api.sessions() as db:
        owner_member = await db.get(BabyMembership, "owner")
        owner_write = await access_for(
            db, "owner", client="3", space_id=owner_member.personal_space_id, write=True
        )
        check = BabyRecord(
            id=uuid4(),
            app_user_id="owner",
            space_id=owner_write.target.id,
            generation=owner_write.target.generation,
            kind="journal",
            title="Private check before 074",
            body="",
            child_id=None,
            occurred_at=NOW,
            data={"birth_step": "check", "check": {"dilation_cm": 4}, "just_me": True},
            creation_hash="h_refresh_pre074_check",
        )
        await touch(check, owner_write.target)
        await db.commit()
        personal_space_id = owner_member.personal_space_id
        seq_before = (await db.get(BabySpace, personal_space_id)).change_seq

    res = await baby_api.client.post(
        "/api/v1/baby/labor/links/refresh",
        headers=LABOR_HEADERS,
        json={"record_ids": [str(check.id), str(uuid4())]},
    )
    assert res.status_code == 503, res.text
    assert "gone_ids" not in res.json()

    async with baby_api.sessions() as db:
        seq_after = (await db.get(BabySpace, personal_space_id)).change_seq
    assert seq_after == seq_before


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize("baby_api", [74], indirect=True)
async def test_db_refresh_with_migration_074_covers_owner_revocation_arrival_unauthorized_and_no_cursor_changes(
    baby_api,
):
    baby_api.settings.baby_family_enabled = True
    async with baby_api.sessions() as db:
        db.add(AppUser(id="helper"))
        await db.commit()
    bootstrap_helper = await baby_api.client.post(
        "/api/v1/baby/bootstrap",
        headers={"X-Test-Owner": "helper", "X-Baby-Client": "3"},
    )
    assert bootstrap_helper.status_code == 200, bootstrap_helper.text

    async with baby_api.sessions() as db:
        family = BabySpace(id=uuid4(), kind="family", generation=2, created_by="owner")
        db.add(family)
        await db.flush()
        db.add_all(
            [
                BabySpaceMember(
                    space_id=family.id,
                    app_user_id="owner",
                    role="parent",
                    access_version=3,
                ),
                BabySpaceMember(
                    space_id=family.id,
                    app_user_id="other",
                    role="parent",
                    access_version=1,
                ),
                BabySpaceMember(
                    space_id=family.id,
                    app_user_id="helper",
                    role="caregiver",
                    access_version=1,
                ),
            ]
        )
        await db.commit()

    async with baby_api.sessions() as db:
        family_write = await access_for(db, "owner", client="3", space_id=family.id, write=True)
        child = BabyChild(
            id=uuid4(),
            app_user_id="owner",
            space_id=family.id,
            generation=2,
            name="Synthetic Baby",
            creation_hash="h_refresh_child",
        )
        await touch(child, family_write.target)
        arrival_a = BabyRecord(
            id=uuid4(),
            app_user_id="other",
            space_id=family.id,
            generation=2,
            kind="journal",
            title="Checked in",
            body="",
            child_id=child.id,
            occurred_at=NOW,
            data={"birth_step": "checked_in"},
            creation_hash="h_refresh_arrival_a",
        )
        arrival_b = BabyRecord(
            id=uuid4(),
            app_user_id="other",
            space_id=family.id,
            generation=2,
            kind="journal",
            title="Admitted later",
            body="",
            child_id=child.id,
            occurred_at=NOW,
            data={"birth_step": "admitted"},
            creation_hash="h_refresh_arrival_b",
        )
        await touch(arrival_a, family_write.target)
        await touch(arrival_b, family_write.target)
        appointment = BabyRecord(
            id=uuid4(), app_user_id="other", space_id=family.id, generation=2,
            kind="event", child_id=child.id, title="Synthetic appointment", body="",
            occurred_at=NOW, data={}, creation_hash="h_refresh_event",
        )
        await touch(appointment, family_write.target)

        owner_member = await db.get(BabyMembership, "owner")
        owner_personal_id = owner_member.personal_space_id
        owner_write = await access_for(db, "owner", client="3", space_id=owner_personal_id, write=True)
        private_check = BabyRecord(
            id=uuid4(),
            app_user_id="owner",
            space_id=owner_personal_id,
            generation=owner_write.target.generation,
            kind="journal",
            title="Private check",
            body="Author note",
            child_id=None,
            occurred_at=NOW,
            data={"birth_step": "check", "check": {"dilation_cm": 5}, "just_me": True},
            creation_hash="h_refresh_private_check",
        )
        ordinary_note = BabyRecord(
            id=uuid4(),
            app_user_id="owner",
            space_id=owner_personal_id,
            generation=owner_write.target.generation,
            kind="journal",
            title="Ordinary note",
            body="Not labor",
            child_id=None,
            occurred_at=NOW,
            data={"just_me": True},
            creation_hash="h_refresh_ordinary_note",
        )
        deleted_check = BabyRecord(
            id=uuid4(),
            app_user_id="owner",
            space_id=owner_personal_id,
            generation=owner_write.target.generation,
            kind="journal",
            title="Deleted check",
            body="",
            child_id=None,
            occurred_at=NOW,
            data={"birth_step": "check", "just_me": True},
            deleted_at=NOW,
            creation_hash="h_refresh_deleted_check",
        )
        legacy = BabyRecord(
            id=uuid4(), app_user_id="owner", space_id=owner_personal_id, generation=1,
            kind="journal", title="Legacy check", body="Keep this note", child_id=child.id,
            occurred_at=NOW, data={"birth_step": "check", "own_event_id": str(appointment.id)},
            creation_hash="h_refresh_legacy",
        )
        legacy_ids = [str(legacy.id)]
        for i in range(49):
            extra = BabyRecord(
                id=uuid4(), app_user_id="owner", space_id=owner_personal_id,
                generation=owner_write.target.generation, kind="journal", title="Batch check",
                body=legacy.body, child_id=child.id, occurred_at=NOW,
                data=dict(legacy.data), creation_hash=f"h_refresh_batch_{i}",
            )
            await touch(extra, owner_write.target)
            legacy_ids.append(str(extra.id))
        await touch(legacy, owner_write.target)
        await touch(private_check, owner_write.target)
        await touch(ordinary_note, owner_write.target)
        await touch(deleted_check, owner_write.target)

        other_member = await db.get(BabyMembership, "other")
        other_personal_id = other_member.personal_space_id
        other_write = await access_for(db, "other", client="3", space_id=other_personal_id, write=True)
        other_private_check = BabyRecord(
            id=uuid4(),
            app_user_id="other",
            space_id=other_personal_id,
            generation=other_write.target.generation,
            kind="journal",
            title="Partner private check",
            body="",
            child_id=None,
            occurred_at=NOW,
            data={"birth_step": "check", "just_me": True},
            creation_hash="h_refresh_other_private_check",
        )
        await touch(other_private_check, other_write.target)

        await upsert_labor_association(
            db,
            record_id=private_check.id,
            app_user_id="owner",
            personal_space_id=owner_personal_id,
            personal_generation=owner_write.target.generation,
            child_id=child.id,
            child_space_id=family.id,
            child_generation=2,
            visit_id=arrival_a.id,
            phase="pre_delivery",
            time_precision="exact",
            expected_lifecycle_id=None,
            expected_revision=None,
        )
        await db.commit()

        owner_seq_before = (await db.get(BabySpace, owner_personal_id)).change_seq
        family_seq_before = (await db.get(BabySpace, family.id)).change_seq

    # 1. Current owner refreshes a mixed batch: eligible original + ineligible/missing/unauthorized IDs.
    changes_before = await baby_api.client.get(
        "/api/v1/baby/changes",
        headers={"X-Baby-Client": "3", "X-Baby-Labor": "1"},
    )
    assert changes_before.status_code == 200, changes_before.text
    cursor_before = changes_before.json()["cursor"]

    missing_id = uuid4()
    owner_res = await baby_api.client.post(
        "/api/v1/baby/labor/links/refresh",
        headers=LABOR_HEADERS,
        json={
            "record_ids": [
                str(private_check.id),
                str(ordinary_note.id),
                str(deleted_check.id),
                str(arrival_a.id),
                str(other_private_check.id),
                str(missing_id),
            ]
        },
    )
    assert owner_res.status_code == 200, owner_res.text
    assert owner_res.headers["cache-control"] == "private, no-store"
    owner_body = owner_res.json()
    assert len(owner_body["records"]) == 1
    refreshed = owner_body["records"][0]
    assert refreshed["id"] == str(private_check.id)
    assert refreshed["child_id"] is None
    assert refreshed["space_id"] == str(owner_personal_id)
    assert refreshed["generation"] == 1
    assert refreshed["created_by"] == "owner"
    assert refreshed["labor_association"] == {
        "child_id": str(child.id),
        "child_space_id": str(family.id),
        "child_generation": 2,
        "access_version": 3,
        "revision": 1,
        "visit_id": str(arrival_a.id),
        "phase": "pre_delivery",
        "time_precision": "exact",
    }
    assert owner_body["gone_ids"] == [
        str(ordinary_note.id),
        str(deleted_check.id),
        str(arrival_a.id),
        str(other_private_check.id),
        str(missing_id),
    ]

    # Verify zero cursor or revision side effects.
    async with baby_api.sessions() as db:
        assert (await db.get(BabySpace, owner_personal_id)).change_seq == owner_seq_before
        assert (await db.get(BabySpace, family.id)).change_seq == family_seq_before
        persisted = await db.scalar(select(BabyRecord).where(BabyRecord.id == private_check.id))
        assert persisted.revision == 1
    changes_after = await baby_api.client.get(
        "/api/v1/baby/changes",
        headers={"X-Baby-Client": "3", "X-Baby-Labor": "1"},
    )
    assert changes_after.status_code == 200, changes_after.text
    assert changes_after.json()["cursor"] == cursor_before

    # 2. Wrong personal generation fails closed with 409 (never settles IDs as gone).
    stale_gen = await baby_api.client.post(
        "/api/v1/baby/labor/links/refresh",
        headers={**LABOR_HEADERS, "X-Baby-Generation": "99"},
        json={"record_ids": [str(private_check.id)]},
    )
    assert stale_gen.status_code == 409, stale_gen.text

    # 3. Partner and caregiver see uniform gone for author's personal original (no existence leak).
    for caller in ("other", "helper"):
        unauth = await baby_api.client.post(
            "/api/v1/baby/labor/links/refresh",
            headers={"X-Test-Owner": caller, **LABOR_HEADERS},
            json={"record_ids": [str(private_check.id), str(missing_id)]},
        )
        assert unauth.status_code == 200, unauth.text
        assert unauth.json() == {"records": [], "gone_ids": [str(private_check.id), str(missing_id)]}

    async def refresh_original():
        response = await baby_api.client.post(
            "/api/v1/baby/labor/links/refresh", headers=LABOR_HEADERS,
            json={"record_ids": [str(private_check.id)]},
        )
        assert response.status_code == 200, response.text
        assert response.json()["gone_ids"] == []
        original, = response.json()["records"]
        assert original["id"] == str(private_check.id)
        assert original["revision"] == 1
        return original

    # A routine photo removal invalidates the family snapshot without touching the original.
    async with baby_api.sessions() as db:
        grant = await access_for(db, "owner", client="3", space_id=family.id, write=True)
        photo_id = uuid4()
        photo = BabyAttachment(
            id=photo_id, app_user_id="owner", space_id=family.id, generation=2,
            name="synthetic.png", mime_type="image/png", size=10, state="ready",
            byte_hash="a" * 64, object_key=attachment_prefix(photo_id, "owner", 2) + "asset",
        )
        db.add(photo)
        await touch(photo, grant.target)
        assert await retire_unreferenced_attachments(db, grant, 2, [photo_id], held=[]) == 1
        await db.commit()
    assert (await refresh_original())["labor_association"] == {
        **refreshed["labor_association"], "access_version": 4,
    }
    async with baby_api.sessions() as db:
        assert (await db.get(BabySpace, owner_personal_id)).change_seq == owner_seq_before

    async def check_legacy_links(*, allowed):
        response = await baby_api.client.post(
            "/api/v1/baby/labor/links/refresh", headers=LABOR_HEADERS,
            json={"record_ids": [str(legacy.id)]},
        )
        assert response.status_code == 200, response.text
        original, = response.json()["records"]
        assert original["body"] == "Keep this note"
        assert original["child_id"] == (str(child.id) if allowed else None)
        if allowed:
            assert original["data"]["own_event_id"] == str(appointment.id)
        else:
            assert "own_event_id" not in original["data"]
            assert str(child.id) not in response.text
            assert str(appointment.id) not in response.text

    async def refresh_statements(ids):
        statements = []

        def capture(_conn, _cursor, statement, *_args):
            statements.append(statement.lower())

        engine = baby_api.engine.sync_engine
        event.listen(engine, "before_cursor_execute", capture)
        try:
            response = await baby_api.client.post(
                "/api/v1/baby/labor/links/refresh", headers=LABOR_HEADERS,
                json={"record_ids": ids},
            )
        finally:
            event.remove(engine, "before_cursor_execute", capture)
        assert response.status_code == 200, response.text
        assert len(response.json()["records"]) == len(ids)
        locks = [sql for sql in statements if "for no key update" in sql or "for update" in sql]
        assert len(locks) == 2
        assert 'order by app_users.id collate "c"' in locks[0]
        assert "order by baby_spaces.id" in locks[1]
        return statements

    assert len(await refresh_statements(legacy_ids[:1])) == len(await refresh_statements(legacy_ids))
    await check_legacy_links(allowed=True)

    # 4. Soft-deleting the arrival clears visit_id to None without guessing arrival_b.
    async with baby_api.sessions() as db:
        await db.execute(
            update(BabyRecord).where(BabyRecord.id == arrival_a.id).values(deleted_at=NOW)
        )
        await db.commit()

    after_arrival_delete = await baby_api.client.post(
        "/api/v1/baby/labor/links/refresh",
        headers=LABOR_HEADERS,
        json={"record_ids": [str(private_check.id)]},
    )
    assert after_arrival_delete.status_code == 200, after_arrival_delete.text
    assoc_after_delete = after_arrival_delete.json()["records"][0]["labor_association"]
    assert assoc_after_delete["child_id"] == str(child.id)
    assert assoc_after_delete["visit_id"] is None

    # 5. Revoking / demoting owner in the family space strips labor_association while keeping personal original.
    async with baby_api.sessions() as db:
        await db.execute(
            update(BabySpaceMember)
            .where(BabySpaceMember.space_id == family.id, BabySpaceMember.app_user_id == "owner")
            .values(role="caregiver", access_version=5)
        )
        await db.commit()

    after_demotion = await baby_api.client.post(
        "/api/v1/baby/labor/links/refresh",
        headers=LABOR_HEADERS,
        json={"record_ids": [str(private_check.id)]},
    )
    assert after_demotion.status_code == 200, after_demotion.text
    demoted_body = after_demotion.json()
    assert len(demoted_body["records"]) == 1
    assert demoted_body["records"][0]["id"] == str(private_check.id)
    assert "labor_association" not in demoted_body["records"][0]
    assert demoted_body["gone_ids"] == []
    assert not any("from baby_attachments" in sql for sql in await refresh_statements(legacy_ids))
    await check_legacy_links(allowed=False)

    # 6. Full revocation from the family space also keeps the personal original without family metadata.
    async with baby_api.sessions() as db:
        await db.execute(
            update(BabySpaceMember)
            .where(BabySpaceMember.space_id == family.id, BabySpaceMember.app_user_id == "owner")
            .values(status="removed", access_version=6)
        )
        await db.commit()

    after_revocation = await baby_api.client.post(
        "/api/v1/baby/labor/links/refresh",
        headers=LABOR_HEADERS,
        json={"record_ids": [str(private_check.id)]},
    )
    assert after_revocation.status_code == 200, after_revocation.text
    revoked_body = after_revocation.json()
    assert len(revoked_body["records"]) == 1
    assert revoked_body["records"][0]["id"] == str(private_check.id)
    assert "labor_association" not in revoked_body["records"][0]
    assert revoked_body["gone_ids"] == []
    await check_legacy_links(allowed=False)

    # The same-generation rejoin authorizes a fresh projection, never the deleted arrival.
    async with baby_api.sessions() as db:
        await db.execute(
            update(BabySpaceMember)
            .where(BabySpaceMember.space_id == family.id, BabySpaceMember.app_user_id == "owner")
            .values(status="active", role="parent", access_version=7)
        )
        await db.commit()
    assert (await refresh_original())["labor_association"] == {
        **refreshed["labor_association"], "access_version": 7, "visit_id": None,
    }

    await check_legacy_links(allowed=True)

    # A new generation cannot inherit a link to the previous family snapshot.
    async with baby_api.sessions() as db:
        await db.execute(update(BabySpace).where(BabySpace.id == family.id).values(generation=3))
        await db.commit()
    assert "labor_association" not in await refresh_original()
    await check_legacy_links(allowed=False)


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize("baby_api", [74], indirect=True)
async def test_db_refresh_never_settles_ids_against_a_temporary_personal_space(baby_api):
    baby_api.settings.baby_family_enabled = True
    actor = "uninitialized"
    async with baby_api.sessions() as db:
        db.add(AppUser(id=actor))
        await db.flush()
        db.add(BabyMembership(app_user_id=actor, generation=1, status="active"))
        await db.commit()

    response = await baby_api.client.post(
        "/api/v1/baby/labor/links/refresh",
        headers={**LABOR_HEADERS, "X-Test-Owner": actor},
        json={"record_ids": [str(uuid4())]},
    )
    assert response.status_code == 409, response.text
    assert "gone_ids" not in response.json()
    async with baby_api.sessions() as db:
        assert (await db.get(BabyMembership, actor)).personal_space_id is None
        assert await db.scalar(select(BabySpace.id).where(BabySpace.created_by == actor)) is None
