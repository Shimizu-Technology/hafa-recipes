"""Focused unit and synthetic PostgreSQL tests for GET /records/{identifier} labor reads (#1114)."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import select, text, update

from app.domains.baby import labor_projection as labor_projection_mod
from app.domains.baby import router as baby_router
from app.domains.baby.access import AccessChanged, BabyAccess, access_for, touch
from app.domains.baby.labor_projection import resolve_labor_associations
from app.domains.baby.labor_storage import upsert_labor_association
from app.domains.baby.models import (
    BabyChild,
    BabyMembership,
    BabyRecord,
    BabySpace,
    BabySpaceMember,
)
from app.models.identity import AppUser
from tests import test_baby_integration as shared

NOW = datetime(2026, 12, 13, 10, 0, tzinfo=UTC)
LABOR_HEADERS = {"X-Baby-Client": "3", "X-Baby-Labor": "1"}
CLIENT_3_HEADERS = {"X-Baby-Client": "3"}

baby_api = shared.baby_api


class _FakeDb:
    def __init__(self, *, scalar_result=False):
        self.rollbacks = 0
        self.scalar_calls = 0
        self._scalar_result = scalar_result

    async def rollback(self):
        self.rollbacks += 1

    async def scalar(self, *_args, **_kwargs):
        self.scalar_calls += 1
        return self._scalar_result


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
    family_space_id: UUID | None = None,
    family_role: str = "parent",
    family_generation: int = 2,
    family_access_version: int = 3,
    client: str | None = "3",
    enabled: bool = True,
):
    personal = _make_grant(
        space_id=personal_space_id,
        kind="personal",
        role="parent",
        generation=1,
        access_version=1,
        created_by=actor,
    )
    spaces = [personal]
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
        generation=1,
        personal_space_id=personal_space_id,
    )
    return SimpleNamespace(
        actor=actor,
        member=member,
        spaces=tuple(spaces),
        member_spaces=tuple(spaces),
        target=None,
        enabled=enabled,
        client=client,
        personal_space_id=personal_space_id,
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
        data=dict(data or {}),
        revision=1,
        created_at=NOW,
        updated_at=NOW,
        deleted_at=deleted_at,
    )


def _reply_payload(row):
    return {
        "id": row.id,
        "kind": row.kind,
        "title": row.title,
        "body": row.body,
        "child_id": row.child_id,
        "occurred_at": row.occurred_at,
        "data": dict(row.data),
        "revision": row.revision,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
    }


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("headers", "client", "enabled"),
    [
        ({"X-Baby-Client": "3"}, "3", True),
        ({"X-Baby-Client": "3", "X-Baby-Labor": "0"}, "3", True),
        ({"X-Baby-Client": "2", "X-Baby-Labor": "1"}, "2", True),
        ({"X-Baby-Labor": "1"}, None, True),
        ({"X-Baby-Client": "3", "X-Baby-Labor": "1"}, "3", False),
    ],
)
async def test_get_record_noncapable_requests_make_no_labor_probes(
    monkeypatch, headers, client, enabled
):
    personal_space_id = uuid4()
    row = _make_record(
        space_id=personal_space_id,
        data={"birth_step": "check", "check": {"dilation_cm": 4}, "just_me": True},
    )
    access = _make_access(personal_space_id=personal_space_id, client=client, enabled=enabled)
    db = _FakeDb()
    probes = []

    async def fake_owned(*_args, **_kwargs):
        return row

    async def fake_reply(_db, target_row, _access):
        return _reply_payload(target_row)

    async def fail_access_for(*_args, **_kwargs):
        probes.append("access_for")
        raise AssertionError("Noncapable request must not re-lock access")

    async def fail_resolve(*_args, **_kwargs):
        probes.append("resolve")
        raise AssertionError("Noncapable request must not probe labor storage")

    monkeypatch.setattr(baby_router, "owned", fake_owned)
    monkeypatch.setattr(baby_router, "record_reply", fake_reply)
    monkeypatch.setattr(baby_router, "access_for", fail_access_for)
    monkeypatch.setattr(baby_router, "resolve_labor_associations", fail_resolve)

    result = await baby_router.get_record(
        row.id,
        SimpleNamespace(id="owner"),
        db,
        SimpleNamespace(headers=headers),
        client=client,
        access=access,
    )

    assert result == _reply_payload(row)
    assert "labor_association" not in result
    assert probes == []
    assert db.rollbacks == 0


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "case",
    ["family_shared_labor", "ordinary_personal_journal", "personal_feeding", "other_actor_row"],
)
async def test_get_record_capable_non_eligible_records_make_no_labor_probes(monkeypatch, case):
    personal_space_id = uuid4()
    family_space_id = uuid4()
    if case == "family_shared_labor":
        row = _make_record(
            space_id=family_space_id,
            generation=2,
            data={"birth_step": "checked_in"},
        )
    elif case == "ordinary_personal_journal":
        row = _make_record(space_id=personal_space_id, data={"note": "Ordinary note"})
    elif case == "personal_feeding":
        row = _make_record(space_id=personal_space_id, kind="feeding", data={"mode": "bottle"})
    else:
        row = _make_record(
            app_user_id="other",
            space_id=personal_space_id,
            data={"birth_step": "check", "just_me": True},
        )
    access = _make_access(personal_space_id=personal_space_id, family_space_id=family_space_id)
    db = _FakeDb()

    async def fake_owned(*_args, **_kwargs):
        return row

    async def fake_reply(_db, target_row, _access):
        return _reply_payload(target_row)

    async def fail_access_for(*_args, **_kwargs):
        raise AssertionError("Non-eligible record must not re-lock access")

    async def fail_resolve(*_args, **_kwargs):
        raise AssertionError("Non-eligible record must not probe labor storage")

    monkeypatch.setattr(baby_router, "owned", fake_owned)
    monkeypatch.setattr(baby_router, "record_reply", fake_reply)
    monkeypatch.setattr(baby_router, "access_for", fail_access_for)
    monkeypatch.setattr(baby_router, "resolve_labor_associations", fail_resolve)

    result = await baby_router.get_record(
        row.id,
        SimpleNamespace(id="owner"),
        db,
        SimpleNamespace(headers=LABOR_HEADERS),
        client="3",
        access=access,
    )

    assert result == _reply_payload(row)
    assert "labor_association" not in result
    assert db.rollbacks == 0


@pytest.mark.asyncio
async def test_get_record_ordinary_authorization_runs_before_labor_resolution(monkeypatch):
    personal_space_id = uuid4()
    access = _make_access(personal_space_id=personal_space_id)
    db = _FakeDb()

    async def deny_owned(*_args, **_kwargs):
        raise HTTPException(404, "Item unavailable")

    async def fail_access_for(*_args, **_kwargs):
        raise AssertionError("Denied record must not re-lock access")

    async def fail_resolve(*_args, **_kwargs):
        raise AssertionError("Denied record must not probe labor storage")

    monkeypatch.setattr(baby_router, "owned", deny_owned)
    monkeypatch.setattr(baby_router, "access_for", fail_access_for)
    monkeypatch.setattr(baby_router, "resolve_labor_associations", fail_resolve)

    with pytest.raises(HTTPException) as exc:
        await baby_router.get_record(
            uuid4(),
            SimpleNamespace(id="owner"),
            db,
            SimpleNamespace(headers=LABOR_HEADERS),
            client="3",
            access=access,
        )

    assert exc.value.status_code == 404
    assert db.rollbacks == 0


@pytest.mark.asyncio
async def test_get_record_capable_personal_labor_record_locks_full_grants_and_attaches_top_level_association(
    monkeypatch,
):
    personal_space_id = uuid4()
    family_space_id = uuid4()
    child_id = uuid4()
    visit_id = uuid4()
    row = _make_record(
        space_id=personal_space_id,
        child_id=None,
        data={"birth_step": "check", "check": {"dilation_cm": 5}, "just_me": True},
    )
    initial_access = _make_access(
        personal_space_id=personal_space_id,
        family_space_id=family_space_id,
        family_access_version=3,
    )
    locked_access = _make_access(
        personal_space_id=personal_space_id,
        family_space_id=family_space_id,
        family_access_version=4,
    )
    db = _FakeDb()
    access_for_calls = []
    resolve_calls = []
    expected_projection = {
        "child_id": str(child_id),
        "child_space_id": str(family_space_id),
        "child_generation": 2,
        "access_version": 4,
        "revision": 1,
        "visit_id": str(visit_id),
        "phase": "delivery",
        "time_precision": "exact",
    }

    async def fake_owned(_db, _model, owner_access, _generation, _identifier):
        return row

    async def fake_reply(_db, target_row, owner_access):
        assert owner_access is locked_access
        return _reply_payload(target_row)

    async def fake_access_for(session, actor, **kwargs):
        access_for_calls.append((session, actor, kwargs))
        return locked_access

    async def fake_resolve(_db, rows, owner_access, *, headers=None, storage_available=None):
        resolve_calls.append((list(rows), owner_access, dict(headers or {})))
        return {row.id: expected_projection}

    monkeypatch.setattr(baby_router, "owned", fake_owned)
    monkeypatch.setattr(baby_router, "record_reply", fake_reply)
    monkeypatch.setattr(baby_router, "access_for", fake_access_for)
    monkeypatch.setattr(baby_router, "resolve_labor_associations", fake_resolve)

    result = await baby_router.get_record(
        row.id,
        SimpleNamespace(id="owner"),
        db,
        SimpleNamespace(headers=LABOR_HEADERS),
        client="3",
        access=initial_access,
    )

    assert access_for_calls == [
        (db, "owner", {"client": "3", "write": True, "bootstrap": True, "poll": True})
    ]
    assert resolve_calls == [([row], locked_access, LABOR_HEADERS)]
    assert result["labor_association"] == expected_projection
    assert result["child_id"] is None
    assert "labor_association" not in result["data"]
    assert row.data == {"birth_step": "check", "check": {"dilation_cm": 5}, "just_me": True}
    assert db.rollbacks == 2


@pytest.mark.asyncio
@pytest.mark.parametrize("family_role", ["parent", "caregiver"])
async def test_get_record_capable_labor_links_use_only_current_parent_grants(monkeypatch, family_role):
    personal_space_id, family_space_id, child_id, visit_id = uuid4(), uuid4(), uuid4(), uuid4()
    data = {"birth_step": "check", "own_event_id": str(visit_id)}
    row = _make_record(space_id=personal_space_id, child_id=child_id, data=data)
    snapshot = _make_access(
        personal_space_id=personal_space_id, family_space_id=family_space_id, family_role=family_role
    )
    locked_access = BabyAccess(
        actor="owner", member=snapshot.member, spaces=snapshot.spaces, target=None, enabled=True,
        client="3", member_spaces=snapshot.spaces,
    )
    parent_calls = []

    async def fake_owned(_db, _model, _access, _generation, _identifier):
        return row

    async def caregiver_reply(_db, target_row, owner_access):
        # The ordinary #1027 reply still keeps a caregiver's own Journal links.
        assert owner_access is locked_access
        return _reply_payload(target_row)

    async def locked(_session, _actor, **_kwargs):
        return locked_access

    async def no_projection(*_args, **_kwargs):
        return {}

    def parent_only(rows, link_access, value):
        parent_calls.append(([r.id for r in rows], {grant.role for grant in link_access.spaces}))
        return {value(r) for r in rows} if family_space_id in {grant.id for grant in link_access.spaces} else set()

    async def parent_children(_db, rows, link_access):
        return parent_only(rows, link_access, lambda r: r.child_id)

    async def parent_visits(_db, rows, link_access):
        return parent_only(rows, link_access, lambda r: r.id)

    monkeypatch.setattr(baby_router, "owned", fake_owned)
    monkeypatch.setattr(baby_router, "record_reply", caregiver_reply)
    monkeypatch.setattr(baby_router, "access_for", locked)
    monkeypatch.setattr(baby_router, "resolve_labor_associations", no_projection)
    monkeypatch.setattr(labor_projection_mod, "readable_journal_children", parent_children)
    monkeypatch.setattr(labor_projection_mod, "readable_visit_events", parent_visits)

    result = await baby_router.get_record(
        row.id, SimpleNamespace(id="owner"), _FakeDb(), SimpleNamespace(headers=LABOR_HEADERS),
        client="3", access=snapshot,
    )

    keeps = family_role == "parent"
    assert result["child_id"] == (child_id if keeps else None)
    assert ("own_event_id" in result["data"]) is keeps
    assert row.data == data
    assert parent_calls == [([row.id], {"parent"})] * 2


@pytest.mark.asyncio
async def test_get_record_concurrent_access_changed_retries_and_uses_fresh_grants(monkeypatch):
    personal_space_id = uuid4()
    family_space_id = uuid4()
    row = _make_record(
        space_id=personal_space_id,
        data={"birth_step": "check", "just_me": True},
    )
    initial_access = _make_access(
        personal_space_id=personal_space_id,
        family_space_id=family_space_id,
        family_role="parent",
    )
    demoted_access = _make_access(
        personal_space_id=personal_space_id,
        family_space_id=family_space_id,
        family_role="caregiver",
        family_access_version=4,
    )
    db = _FakeDb()
    attempts = 0

    async def fake_owned(*_args, **_kwargs):
        return row

    async def fake_reply(_db, target_row, _owner_access):
        return _reply_payload(target_row)

    async def fake_access_for(*_args, **_kwargs):
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise AccessChanged()
        return demoted_access

    async def fake_resolve(_db, _rows, owner_access, *, headers=None, storage_available=None):
        assert owner_access is demoted_access
        return {}

    monkeypatch.setattr(baby_router, "owned", fake_owned)
    monkeypatch.setattr(baby_router, "record_reply", fake_reply)
    monkeypatch.setattr(baby_router, "access_for", fake_access_for)
    monkeypatch.setattr(baby_router, "resolve_labor_associations", fake_resolve)

    result = await baby_router.get_record(
        row.id,
        SimpleNamespace(id="owner"),
        db,
        SimpleNamespace(headers=LABOR_HEADERS),
        client="3",
        access=initial_access,
    )

    assert attempts == 2
    assert "labor_association" not in result
    assert db.rollbacks == 4


@pytest.mark.asyncio
async def test_get_record_repeated_access_changed_propagates_409_and_rolls_back(monkeypatch):
    personal_space_id = uuid4()
    row = _make_record(
        space_id=personal_space_id,
        data={"birth_step": "check", "just_me": True},
    )
    access = _make_access(personal_space_id=personal_space_id)
    db = _FakeDb()
    attempts = 0

    async def fake_owned(*_args, **_kwargs):
        return row

    async def always_changed(*_args, **_kwargs):
        nonlocal attempts
        attempts += 1
        raise AccessChanged()

    monkeypatch.setattr(baby_router, "owned", fake_owned)
    monkeypatch.setattr(baby_router, "access_for", always_changed)

    with pytest.raises(AccessChanged) as exc:
        await baby_router.get_record(
            row.id,
            SimpleNamespace(id="owner"),
            db,
            SimpleNamespace(headers=LABOR_HEADERS),
            client="3",
            access=access,
        )

    assert exc.value.status_code == 409
    assert attempts == 2
    assert db.rollbacks == 4


@pytest.mark.asyncio
async def test_get_record_missing_migration_074_returns_ordinary_payload_without_association(
    monkeypatch,
):
    personal_space_id = uuid4()
    row = _make_record(
        space_id=personal_space_id,
        data={"birth_step": "check", "just_me": True},
    )
    access = _make_access(personal_space_id=personal_space_id)
    db = _FakeDb(scalar_result=False)

    async def fake_owned(*_args, **_kwargs):
        return row

    async def fake_reply(_db, target_row, _owner_access):
        return _reply_payload(target_row)

    async def fake_access_for(*_args, **_kwargs):
        return access

    monkeypatch.setattr(baby_router, "owned", fake_owned)
    monkeypatch.setattr(baby_router, "record_reply", fake_reply)
    monkeypatch.setattr(baby_router, "access_for", fake_access_for)
    monkeypatch.setattr(baby_router, "resolve_labor_associations", resolve_labor_associations)

    result = await baby_router.get_record(
        row.id,
        SimpleNamespace(id="owner"),
        db,
        SimpleNamespace(headers=LABOR_HEADERS),
        client="3",
        access=access,
    )

    assert result == _reply_payload(row)
    assert "labor_association" not in result
    assert db.scalar_calls == 1
    assert db.rollbacks == 2


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize("baby_api", [73], indirect=True)
async def test_db_get_record_without_migration_074_is_safe(baby_api):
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
            creation_hash="h_pre_074_check",
        )
        await touch(check, owner_write.target)
        await db.commit()

    capable = await baby_api.client.get(
        f"/api/v1/baby/records/{check.id}",
        headers=LABOR_HEADERS,
    )
    assert capable.status_code == 200, capable.text
    capable_body = capable.json()
    assert "labor_association" not in capable_body
    assert capable_body["child_id"] is None
    assert capable_body["data"]["birth_step"] == "check"

    ordinary = await baby_api.client.get(
        f"/api/v1/baby/records/{check.id}",
        headers=CLIENT_3_HEADERS,
    )
    assert ordinary.status_code == 200, ordinary.text
    assert ordinary.json() == capable_body

    legacy = await baby_api.client.get(
        f"/api/v1/baby/records/{check.id}",
        headers={"X-Baby-Client": "2", "X-Baby-Labor": "1"},
    )
    assert legacy.status_code == 200, legacy.text
    legacy_body = legacy.json()
    assert "labor_association" not in legacy_body
    assert "space_id" not in legacy_body


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize("baby_api", [74], indirect=True)
async def test_db_get_record_with_migration_074_covers_author_legacy_ordinary_roles_stale_demotion_and_race(
    baby_api, monkeypatch,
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
            creation_hash="h_labor_read_child",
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
            creation_hash="h_labor_read_arrival_a",
        )
        arrival_b = BabyRecord(
            id=uuid4(),
            app_user_id="other",
            space_id=family.id,
            generation=2,
            kind="journal",
            title="Admitted",
            body="",
            child_id=child.id,
            occurred_at=NOW,
            data={"birth_step": "admitted"},
            creation_hash="h_labor_read_arrival_b",
        )
        await touch(arrival_a, family_write.target)
        await touch(arrival_b, family_write.target)
        await db.commit()

    async with baby_api.sessions() as db:
        owner_member = await db.get(BabyMembership, "owner")
        personal_space_id = owner_member.personal_space_id
        personal_write = await access_for(
            db, "owner", client="3", space_id=personal_space_id, write=True
        )
        private_check = BabyRecord(
            id=uuid4(),
            app_user_id="owner",
            space_id=personal_write.target.id,
            generation=personal_write.target.generation,
            kind="journal",
            title="Private check",
            body="",
            child_id=None,
            occurred_at=NOW,
            data={"birth_step": "check", "check": {"dilation_cm": 5}, "just_me": True},
            creation_hash="h_labor_read_private_check",
        )
        ordinary_note = BabyRecord(
            id=uuid4(),
            app_user_id="owner",
            space_id=personal_write.target.id,
            generation=personal_write.target.generation,
            kind="journal",
            title="Ordinary note",
            body="Pack bag",
            child_id=None,
            occurred_at=NOW,
            data={"just_me": True},
            creation_hash="h_labor_read_ordinary_note",
        )
        await touch(private_check, personal_write.target)
        await touch(ordinary_note, personal_write.target)
        await db.flush()
        await upsert_labor_association(
            db,
            record_id=private_check.id,
            app_user_id="owner",
            personal_space_id=personal_write.target.id,
            personal_generation=personal_write.target.generation,
            child_id=child.id,
            child_space_id=family.id,
            child_generation=2,
            visit_id=arrival_a.id,
            phase="delivery",
            time_precision="exact",
            expected_lifecycle_id=None,
            expected_revision=None,
        )
        await db.commit()

    # Capable author read returns top-level labor_association without mutating record fields.
    capable = await baby_api.client.get(
        f"/api/v1/baby/records/{private_check.id}",
        headers={**LABOR_HEADERS, "X-Baby-Space": str(personal_space_id)},
    )
    assert capable.status_code == 200, capable.text
    capable_body = capable.json()
    assert capable_body["child_id"] is None
    assert "labor_association" not in capable_body["data"]
    assert capable_body["labor_association"] == {
        "child_id": str(child.id),
        "child_space_id": str(family.id),
        "child_generation": 2,
        "access_version": 3,
        "revision": 1,
        "visit_id": str(arrival_a.id),
        "phase": "delivery",
        "time_precision": "exact",
    }

    # Ordinary client 3 reads without X-Baby-Labor: 1 preserve exact legacy shape.
    for headers in (CLIENT_3_HEADERS, {"X-Baby-Client": "3", "X-Baby-Labor": "0"}):
        ordinary = await baby_api.client.get(
            f"/api/v1/baby/records/{private_check.id}",
            headers=headers,
        )
        assert ordinary.status_code == 200, ordinary.text
        ordinary_body = ordinary.json()
        assert "labor_association" not in ordinary_body
        assert ordinary_body == {k: v for k, v in capable_body.items() if k != "labor_association"}

    # Legacy clients never receive labor_association even if X-Baby-Labor: 1 is sent.
    for headers in ({"X-Baby-Labor": "1"}, {"X-Baby-Client": "2", "X-Baby-Labor": "1"}):
        legacy = await baby_api.client.get(
            f"/api/v1/baby/records/{private_check.id}",
            headers=headers,
        )
        assert legacy.status_code == 200, legacy.text
        legacy_body = legacy.json()
        assert "labor_association" not in legacy_body
        assert "space_id" not in legacy_body

    # Ordinary personal journal and shared family arrival never receive labor_association.
    note_resp = await baby_api.client.get(
        f"/api/v1/baby/records/{ordinary_note.id}",
        headers=LABOR_HEADERS,
    )
    assert note_resp.status_code == 200, note_resp.text
    assert "labor_association" not in note_resp.json()

    for actor in ("owner", "other"):
        shared_resp = await baby_api.client.get(
            f"/api/v1/baby/records/{arrival_a.id}",
            headers={"X-Test-Owner": actor, **LABOR_HEADERS},
        )
        assert shared_resp.status_code == 200, shared_resp.text
        assert "labor_association" not in shared_resp.json()

    # Partner and caregiver cannot read the author's private check.
    for actor in ("other", "helper"):
        denied = await baby_api.client.get(
            f"/api/v1/baby/records/{private_check.id}",
            headers={"X-Test-Owner": actor, **LABOR_HEADERS},
        )
        assert denied.status_code == 404, denied.text

    # Soft-deleting arrival_a clears visit_id to None without guessing arrival_b.
    async with baby_api.sessions() as db:
        await db.execute(
            update(BabyRecord).where(BabyRecord.id == arrival_a.id).values(deleted_at=NOW)
        )
        await db.commit()

    stale_anchor = await baby_api.client.get(
        f"/api/v1/baby/records/{private_check.id}",
        headers=LABOR_HEADERS,
    )
    assert stale_anchor.status_code == 200, stale_anchor.text
    assert stale_anchor.json()["labor_association"]["visit_id"] is None
    assert stale_anchor.json()["labor_association"]["child_id"] == str(child.id)

    # Demoting owner to caregiver removes labor_association while keeping personal original readable.
    async with baby_api.sessions() as db:
        await db.execute(
            update(BabySpaceMember)
            .where(BabySpaceMember.space_id == family.id, BabySpaceMember.app_user_id == "owner")
            .values(role="caregiver", access_version=4)
        )
        await db.commit()

    demoted = await baby_api.client.get(
        f"/api/v1/baby/records/{private_check.id}",
        headers=LABOR_HEADERS,
    )
    assert demoted.status_code == 200, demoted.text
    assert "labor_association" not in demoted.json()
    assert demoted.json()["id"] == str(private_check.id)

    # Concurrent demotion while GET /records/{id} waits on the family space lock fails closed.
    async with baby_api.sessions() as db:
        await db.execute(
            update(BabySpaceMember)
            .where(BabySpaceMember.space_id == family.id, BabySpaceMember.app_user_id == "owner")
            .values(role="parent", access_version=5)
        )
        await db.commit()

    restored = await baby_api.client.get(
        f"/api/v1/baby/records/{private_check.id}",
        headers=LABOR_HEADERS,
    )
    assert restored.status_code == 200, restored.text
    assert restored.json()["labor_association"]["access_version"] == 5

    reader_pid = asyncio.get_running_loop().create_future()

    async def observe_reader(session, *args, **kwargs):
        if kwargs.get("poll") and not reader_pid.done():
            reader_pid.set_result(await session.scalar(text("SELECT pg_backend_pid()")))
        return await access_for(session, *args, **kwargs)

    monkeypatch.setattr(baby_router, "access_for", observe_reader)
    async with baby_api.sessions() as blocker:
        await blocker.scalar(select(BabySpace.id).where(BabySpace.id == family.id).with_for_update())
        in_flight = asyncio.create_task(
            baby_api.client.get(
                f"/api/v1/baby/records/{private_check.id}",
                headers=LABOR_HEADERS,
            )
        )
        try:
            # The blocker holds only the family row. Verify this GET is waiting for it.
            async with asyncio.timeout(5):
                pid = await reader_pid
                while not await blocker.scalar(
                    text("SELECT pg_backend_pid() = ANY(pg_blocking_pids(:reader))"), {"reader": pid}
                ):
                    assert not in_flight.done(), "GET finished before acquiring the family lock"
                    await asyncio.sleep(0.01)
            await blocker.execute(
                update(BabySpaceMember)
                .where(BabySpaceMember.space_id == family.id, BabySpaceMember.app_user_id == "owner")
                .values(role="caregiver", access_version=6)
            )
            await blocker.commit()
            raced = await asyncio.wait_for(in_flight, timeout=5)
        finally:
            if not in_flight.done():
                in_flight.cancel()
            await asyncio.gather(in_flight, return_exceptions=True)

    assert raced.status_code == 200, raced.text
    assert "labor_association" not in raced.json()
