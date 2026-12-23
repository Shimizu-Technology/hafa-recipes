"""Focused unit and synthetic PostgreSQL tests for bootstrap labor_links_available (#1114)."""

from __future__ import annotations

from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from sqlalchemy import event, update
from starlette.datastructures import Headers

from app.domains.baby import router as baby_router
from app.domains.baby.access import BabyAccess
from app.domains.baby.models import BabyMembership, BabySpace, BabySpaceMember
from app.models.identity import AppUser
from tests import test_baby_integration as shared

LABOR_HEADERS = {"X-Baby-Client": "3", "X-Baby-Labor": "1"}
CLIENT_3_HEADERS = {"X-Baby-Client": "3"}
LEGACY_WITH_LABOR_HEADERS = {"X-Baby-Client": "2", "X-Baby-Labor": "1"}

baby_api = shared.baby_api


class _FakeDb:
    def __init__(self, member):
        self.member = member
        self.added = []
        self.flushes = 0
        self.commits = 0

    async def get(self, model, key, **_kwargs):
        if model is BabyMembership:
            return self.member
        return None

    def add(self, obj):
        self.added.append(obj)

    async def flush(self):
        self.flushes += 1

    async def commit(self):
        self.commits += 1

    async def scalars(self, *_args, **_kwargs):
        return []

    async def execute(self, *_args, **_kwargs):
        return SimpleNamespace(all=lambda: [])


def _make_grant(
    *,
    space_id: UUID,
    kind: str = "personal",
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


def _make_member(
    *,
    actor: str = "owner",
    status: str = "active",
    generation: int = 1,
    personal_space_id: UUID | None = None,
):
    return SimpleNamespace(
        app_user_id=actor,
        status=status,
        generation=generation,
        personal_space_id=personal_space_id,
        profile={"display_name": "Parent A"},
    )


def _make_access(
    *,
    member,
    client: str | None = "3",
    enabled: bool = True,
    spaces: tuple = (),
):
    return BabyAccess(
        actor=member.app_user_id,
        member=member,
        spaces=spaces,
        member_spaces=spaces,
        target=None,
        enabled=enabled,
        client=client,
    )


def _patch_bootstrap_deps(
    monkeypatch,
    *,
    family_enabled: bool,
    access_factory,
    storage_available: bool,
    storage_probes: list[int],
    touches: list[object],
):
    monkeypatch.setattr(baby_router, "family_enabled", lambda: family_enabled)
    monkeypatch.setattr(baby_router, "access_for", access_factory)
    monkeypatch.setattr(baby_router, "push_enabled", lambda: False)
    monkeypatch.setattr(baby_router, "ask_v2_on", lambda _uid: False)
    monkeypatch.setattr(baby_router, "family_open_to", lambda _uid: True)

    async def fake_contacts_for(_db, _member):
        return SimpleNamespace(body=lambda: {"doctor": {}, "delivery": {}, "people": []})

    async def fake_today_lists(_db, _access, _babies):
        return {}

    async def fake_mirror_into(_db, _access, _member, _babies):
        return {}

    async def fake_trash_available(_db):
        return True

    async def fake_touch(space, grant):
        touches.append((space.id, grant.id))

    async def fake_lock_owner(_db, _actor):
        return None

    async def fake_ensure_personal_space(_db, _member):
        return None

    async def fake_note_older_client(_db, _member):
        return None

    async def fake_labor_storage_available(_db):
        storage_probes.append(1)
        return storage_available

    monkeypatch.setattr(baby_router, "contacts_for", fake_contacts_for)
    monkeypatch.setattr(baby_router, "today_lists", fake_today_lists)
    monkeypatch.setattr(baby_router, "mirror_into", fake_mirror_into)
    monkeypatch.setattr(baby_router, "trash_available", fake_trash_available)
    monkeypatch.setattr(baby_router, "touch", fake_touch)
    monkeypatch.setattr(baby_router, "lock_owner", fake_lock_owner)
    monkeypatch.setattr("app.domains.baby.spaces.ensure_personal_space", fake_ensure_personal_space)
    monkeypatch.setattr("app.domains.baby.invites.note_older_client", fake_note_older_client)
    monkeypatch.setattr(baby_router, "labor_storage_available", fake_labor_storage_available)
    monkeypatch.setattr(
        "app.domains.baby.provider.BabyProvider",
        lambda: SimpleNamespace(enabled=False, dictation_available=False),
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("create", [False, True])
@pytest.mark.parametrize(
    "headers",
    [
        {"X-Baby-Client": "3", "X-Baby-Labor": "1"},
        {"X-Baby-Client": "3", "x-baby-labor": " 1 "},
    ],
)
async def test_unit_bootstrap_advertises_labor_links_available_only_when_eligible_and_074_ready(
    monkeypatch, create, headers
):
    personal_id = uuid4()
    member = _make_member(personal_space_id=personal_id)
    grant = _make_grant(space_id=personal_id)
    storage_probes: list[int] = []
    touches: list[object] = []

    async def fake_access_for(_db, _actor, *, client=None, **_kwargs):
        return _make_access(member=member, client=client, enabled=True, spaces=(grant,))

    _patch_bootstrap_deps(
        monkeypatch,
        family_enabled=True,
        access_factory=fake_access_for,
        storage_available=True,
        storage_probes=storage_probes,
        touches=touches,
    )

    user = SimpleNamespace(id="owner", first_name="Parent")
    db = _FakeDb(member)
    result = await baby_router.bootstrap_state(
        user, db, create=create, request=SimpleNamespace(headers=Headers(headers))
    )

    assert result["labor_links_available"] is True
    assert not any("write" in key for key in result)
    assert storage_probes == [1]
    assert len(touches) == (1 if create else 0)

    # Compare shape against ordinary X-Baby-Client: 3 without X-Baby-Labor: 1.
    storage_probes.clear()
    ordinary = await baby_router.bootstrap_state(
        user, db, create=create, request=SimpleNamespace(headers=Headers(CLIENT_3_HEADERS))
    )
    assert "labor_links_available" not in ordinary
    assert storage_probes == []
    assert {k: v for k, v in result.items() if k != "labor_links_available"} == ordinary


@pytest.mark.asyncio
@pytest.mark.parametrize("create", [False, True])
async def test_unit_bootstrap_omits_labor_links_available_when_pre_074(monkeypatch, create):
    personal_id = uuid4()
    member = _make_member(personal_space_id=personal_id)
    grant = _make_grant(space_id=personal_id)
    storage_probes: list[int] = []
    touches: list[object] = []

    async def fake_access_for(_db, _actor, *, client=None, **_kwargs):
        return _make_access(member=member, client=client, enabled=True, spaces=(grant,))

    _patch_bootstrap_deps(
        monkeypatch,
        family_enabled=True,
        access_factory=fake_access_for,
        storage_available=False,
        storage_probes=storage_probes,
        touches=touches,
    )

    user = SimpleNamespace(id="owner", first_name="Parent")
    db = _FakeDb(member)
    result = await baby_router.bootstrap_state(
        user, db, create=create, request=SimpleNamespace(headers=Headers(LABOR_HEADERS))
    )

    assert "labor_links_available" not in result
    assert storage_probes == [1]


@pytest.mark.asyncio
@pytest.mark.parametrize("create", [False, True])
@pytest.mark.parametrize(
    "case_name,family_on,headers,member_status,grant_kwargs",
    [
        ("missing_labor_header", True, CLIENT_3_HEADERS, "active", {}),
        ("labor_header_zero", True, {"X-Baby-Client": "3", "X-Baby-Labor": "0"}, "active", {}),
        ("labor_header_two", True, {"X-Baby-Client": "3", "X-Baby-Labor": "2"}, "active", {}),
        ("labor_header_blank", True, {"X-Baby-Client": "3", "X-Baby-Labor": ""}, "active", {}),
        ("legacy_client_2", True, LEGACY_WITH_LABOR_HEADERS, "active", {}),
        ("missing_client_header", True, {"X-Baby-Labor": "1"}, "active", {}),
        ("family_disabled", False, LABOR_HEADERS, "active", {}),
        ("deleted_membership", True, LABOR_HEADERS, "deleted", {}),
        ("personal_grant_caregiver", True, LABOR_HEADERS, "active", {"role": "caregiver"}),
        ("personal_space_inactive", True, LABOR_HEADERS, "active", {"status": "deleted"}),
        ("personal_generation_mismatch", True, LABOR_HEADERS, "active", {"generation": 2}),
        ("missing_personal_grant", True, LABOR_HEADERS, "active", None),
    ],
)
async def test_unit_bootstrap_ineligible_omits_field_and_never_probes_storage(
    monkeypatch, create, case_name, family_on, headers, member_status, grant_kwargs
):
    personal_id = uuid4()
    member = _make_member(status=member_status, generation=1, personal_space_id=personal_id)
    grants = (
        ()
        if grant_kwargs is None
        else (_make_grant(space_id=personal_id, **grant_kwargs),)
    )
    storage_probes: list[int] = []
    touches: list[object] = []

    async def fake_access_for(_db, _actor, *, client=None, **_kwargs):
        return _make_access(member=member, client=client, enabled=family_on, spaces=grants)

    _patch_bootstrap_deps(
        monkeypatch,
        family_enabled=family_on,
        access_factory=fake_access_for,
        storage_available=True,
        storage_probes=storage_probes,
        touches=touches,
    )
    if create and family_on and grant_kwargs is None:
        # Without a matching personal grant in access.spaces, POST's existing `next(...)` would raise
        # StopIteration; cover missing_personal_grant on GET where bootstrap returns normally.
        return
    user = SimpleNamespace(id="owner", first_name="Parent")
    db = _FakeDb(member)
    result = await baby_router.bootstrap_state(
        user, db, create=create, request=SimpleNamespace(headers=Headers(headers))
    )

    assert "labor_links_available" not in result, case_name
    assert storage_probes == [], f"Unexpected 074 storage probe for ineligible case {case_name}"
    if not family_on or headers.get("X-Baby-Client") != "3":
        assert "spaces" not in result
        assert "personal_space_id" not in result


def _record_labor_probes(engine):
    probes: list[str] = []

    def _before_cursor_execute(_conn, _cursor, statement, parameters, _context, _executemany):
        if "to_regclass" in statement:
            param_text = str(parameters)
            if "baby_labor_" in param_text:
                probes.append(param_text)

    event.listen(engine.sync_engine, "before_cursor_execute", _before_cursor_execute)
    return probes, lambda: event.remove(
        engine.sync_engine, "before_cursor_execute", _before_cursor_execute
    )


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize("baby_api", [73], indirect=True)
async def test_db_bootstrap_pre_074_omits_labor_links_available_for_get_and_post(baby_api):
    baby_api.settings.baby_family_enabled = True
    c = baby_api.client

    for method in ("get", "post"):
        capable = await getattr(c, method)("/api/v1/baby/bootstrap", headers=LABOR_HEADERS)
        assert capable.status_code == 200, capable.text
        capable_body = capable.json()
        assert "labor_links_available" not in capable_body

        ordinary = await getattr(c, method)("/api/v1/baby/bootstrap", headers=CLIENT_3_HEADERS)
        assert ordinary.status_code == 200, ordinary.text
        assert capable_body == ordinary.json()

        legacy = await getattr(c, method)(
            "/api/v1/baby/bootstrap", headers=LEGACY_WITH_LABOR_HEADERS
        )
        assert legacy.status_code == 200, legacy.text
        legacy_body = legacy.json()
        assert "labor_links_available" not in legacy_body
        assert "spaces" not in legacy_body


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize("baby_api", [74], indirect=True)
async def test_db_bootstrap_with_074_gates_labor_links_available_for_get_and_post(baby_api):
    baby_api.settings.baby_family_enabled = True
    c = baby_api.client

    async with baby_api.sessions() as db:
        owner_member = await db.get(BabyMembership, "owner")
        personal_space_id = owner_member.personal_space_id
        seq_before_get = (await db.get(BabySpace, personal_space_id)).change_seq

    # Eligible GET: advertises labor_links_available: True, no writes, no write flags.
    capable_get = await c.get("/api/v1/baby/bootstrap", headers=LABOR_HEADERS)
    assert capable_get.status_code == 200, capable_get.text
    capable_get_body = capable_get.json()
    assert capable_get_body["labor_links_available"] is True
    assert not any("write" in key for key in capable_get_body)

    async with baby_api.sessions() as db:
        seq_after_get = (await db.get(BabySpace, personal_space_id)).change_seq
    assert seq_after_get == seq_before_get

    # Eligible POST: advertises labor_links_available: True.
    capable_post = await c.post("/api/v1/baby/bootstrap", headers=LABOR_HEADERS)
    assert capable_post.status_code == 200, capable_post.text
    capable_post_body = capable_post.json()
    assert capable_post_body["labor_links_available"] is True
    assert not any("write" in key for key in capable_post_body)

    # Fresh user: GET before init returns 409; POST initializes and advertises labor_links_available.
    async with baby_api.sessions() as db:
        db.add(AppUser(id="new-parent"))
        await db.commit()
    uninit_get = await c.get(
        "/api/v1/baby/bootstrap",
        headers={**LABOR_HEADERS, "X-Test-Owner": "new-parent"},
    )
    assert uninit_get.status_code == 409
    init_post = await c.post(
        "/api/v1/baby/bootstrap",
        headers={**LABOR_HEADERS, "X-Test-Owner": "new-parent"},
    )
    assert init_post.status_code == 200, init_post.text
    assert init_post.json()["labor_links_available"] is True

    # Ineligible header variants: omit field, preserve old shapes, and never probe 074 tables.
    probes, detach = _record_labor_probes(baby_api.engine)
    try:
        for method in ("get", "post"):
            ordinary = await getattr(c, method)("/api/v1/baby/bootstrap", headers=CLIENT_3_HEADERS)
            assert ordinary.status_code == 200, ordinary.text
            ordinary_body = ordinary.json()
            assert "labor_links_available" not in ordinary_body
            if method == "get":
                assert {
                    k: v for k, v in capable_get_body.items() if k != "labor_links_available"
                } == ordinary_body

            for bad_headers in (
                {"X-Baby-Client": "3", "X-Baby-Labor": "0"},
                {"X-Baby-Client": "3", "X-Baby-Labor": "2"},
                LEGACY_WITH_LABOR_HEADERS,
                {"X-Baby-Labor": "1"},
            ):
                res = await getattr(c, method)("/api/v1/baby/bootstrap", headers=bad_headers)
                assert res.status_code == 200, res.text
                body = res.json()
                assert "labor_links_available" not in body
                if bad_headers.get("X-Baby-Client") != "3":
                    assert "spaces" not in body

        # Family spaces disabled: omit field, preserve legacy non-family shape, zero 074 probes.
        baby_api.settings.baby_family_enabled = False
        for method in ("get", "post"):
            res = await getattr(c, method)("/api/v1/baby/bootstrap", headers=LABOR_HEADERS)
            assert res.status_code == 200, res.text
            body = res.json()
            assert "labor_links_available" not in body
            assert "spaces" not in body
        baby_api.settings.baby_family_enabled = True

        # Deleted/inactive membership: omit field, active is False, zero 074 probes.
        async with baby_api.sessions() as db:
            await db.execute(
                update(BabyMembership)
                .where(BabyMembership.app_user_id == "new-parent")
                .values(status="deleted")
            )
            await db.commit()
        for method in ("get", "post"):
            res = await getattr(c, method)(
                "/api/v1/baby/bootstrap",
                headers={**LABOR_HEADERS, "X-Test-Owner": "new-parent"},
            )
            assert res.status_code == 200, res.text
            body = res.json()
            assert body["active"] is False
            assert "labor_links_available" not in body

        # Non-parent personal grant: omit field on GET, zero 074 probes.
        async with baby_api.sessions() as db:
            await db.execute(
                update(BabyMembership)
                .where(BabyMembership.app_user_id == "new-parent")
                .values(status="active")
            )
            new_member = await db.get(BabyMembership, "new-parent")
            await db.execute(
                update(BabySpaceMember)
                .where(
                    BabySpaceMember.app_user_id == "new-parent",
                    BabySpaceMember.space_id == new_member.personal_space_id,
                )
                .values(role="caregiver")
            )
            await db.commit()
        demoted_get = await c.get(
            "/api/v1/baby/bootstrap",
            headers={**LABOR_HEADERS, "X-Test-Owner": "new-parent"},
        )
        assert demoted_get.status_code == 200, demoted_get.text
        assert "labor_links_available" not in demoted_get.json()

        assert probes == [], f"Unexpected 074 probes for ineligible bootstrap calls: {probes}"
    finally:
        detach()
