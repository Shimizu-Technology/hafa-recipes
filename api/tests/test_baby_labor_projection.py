"""Focused tests for the #1114 Baby labor author-only batched read resolver."""

from __future__ import annotations

from copy import deepcopy
from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from sqlalchemy import update

from app.domains.baby.access import BabyAccess, SpaceAccess, access_for, touch
from app.domains.baby.labor_projection import (
    LABOR_ASSOCIATION_FIELD,
    attach_labor_association,
    can_resolve_labor_associations,
    is_valid_labor_arrival,
    resolve_labor_associations,
)
from app.domains.baby.labor_storage import (
    LABOR_TABLE_NAMES,
    LABOR_TABLES,
    BabyLaborAssociation,
    upsert_labor_association,
)
from app.domains.baby.models import (
    BabyChild,
    BabyMembership,
    BabyRecord,
    BabySpace,
    BabySpaceMember,
)
from tests import test_baby_integration as shared

baby_api = shared.baby_api

LABOR_HEADERS = {"X-Baby-Client": "3", "X-Baby-Labor": "1"}
NOW = datetime(2026, 12, 13, 12, 0, tzinfo=UTC)


def _space(
    *,
    kind: str,
    created_by: str,
    generation: int = 1,
    status: str = "active",
    space_id: UUID | None = None,
) -> SimpleNamespace:
    return SimpleNamespace(
        id=space_id or uuid4(),
        kind=kind,
        created_by=created_by,
        generation=generation,
        status=status,
    )


def _grant(
    space: SimpleNamespace,
    *,
    role: str = "parent",
    access_version: int = 1,
) -> SpaceAccess:
    return SpaceAccess(space=space, role=role, access_version=access_version, db=None)


def _access(
    *,
    actor: str,
    personal_space: SimpleNamespace,
    grants: tuple[SpaceAccess, ...],
    enabled: bool = True,
    client: str | None = "3",
    member_generation: int | None = None,
    member_status: str = "active",
) -> BabyAccess:
    member = SimpleNamespace(
        app_user_id=actor,
        personal_space_id=personal_space.id,
        generation=personal_space.generation if member_generation is None else member_generation,
        status=member_status,
    )
    return BabyAccess(
        actor=actor,
        member=member,
        spaces=grants,
        target=None,
        enabled=enabled,
        client=client,
        member_spaces=grants,
    )


def _record(
    *,
    app_user_id: str,
    space_id: UUID,
    generation: int = 1,
    kind: str = "journal",
    child_id: UUID | None = None,
    data: dict | None = None,
    deleted_at: datetime | None = None,
    record_id: UUID | None = None,
    revision: int = 1,
) -> SimpleNamespace:
    return SimpleNamespace(
        id=record_id or uuid4(),
        app_user_id=app_user_id,
        space_id=space_id,
        generation=generation,
        kind=kind,
        title="Synthetic entry",
        body="",
        child_id=child_id,
        occurred_at=NOW,
        data=dict(data) if data is not None else {"birth_step": "check", "check": {"dilation_cm": 5}, "just_me": True},
        revision=revision,
        deleted_at=deleted_at,
        created_at=NOW,
        updated_at=NOW,
    )


def _child(
    *,
    app_user_id: str,
    space_id: UUID,
    generation: int = 1,
    deleted_at: datetime | None = None,
    child_id: UUID | None = None,
) -> SimpleNamespace:
    return SimpleNamespace(
        id=child_id or uuid4(),
        app_user_id=app_user_id,
        space_id=space_id,
        generation=generation,
        name="Synthetic Baby",
        deleted_at=deleted_at,
    )


def _assoc(
    *,
    record_id: UUID,
    app_user_id: str,
    personal_space_id: UUID,
    personal_generation: int,
    child_id: UUID,
    child_space_id: UUID,
    child_generation: int,
    visit_id: UUID | None = None,
    phase: str = "delivery",
    time_precision: str = "exact",
    revision: int = 1,
) -> SimpleNamespace:
    return SimpleNamespace(
        record_id=record_id,
        app_user_id=app_user_id,
        personal_space_id=personal_space_id,
        personal_generation=personal_generation,
        child_id=child_id,
        child_space_id=child_space_id,
        child_generation=child_generation,
        visit_id=visit_id,
        phase=phase,
        time_precision=time_precision,
        lifecycle_id=uuid4(),
        revision=revision,
    )


class _FakeAsyncDB:
    """In-memory async session stub that records every query to verify batching and gating."""

    def __init__(
        self,
        *,
        associations: list[SimpleNamespace] | None = None,
        children: list[SimpleNamespace] | None = None,
        records: list[SimpleNamespace] | None = None,
        existing_tables: set[str] | None = None,
    ):
        self.associations = list(associations or [])
        self.children = list(children or [])
        self.records = list(records or [])
        self.existing_tables = (
            {f"public.{name}" for name in LABOR_TABLE_NAMES}
            if existing_tables is None
            else set(existing_tables)
        )
        self.scalar_queries: list[tuple[str, dict | None]] = []
        self.table_queries: list[str] = []

    async def scalar(self, stmt, params=None):
        sql = str(stmt)
        self.scalar_queries.append((sql, params))
        if "to_regclass" in sql:
            return (params or {}).get("qualified") in self.existing_tables
        return None

    async def scalars(self, stmt):
        froms = stmt.get_final_froms()
        table_name = froms[0].name if froms else "unknown"
        self.table_queries.append(table_name)
        if table_name == "baby_labor_associations":
            return list(self.associations)
        if table_name == "baby_children":
            return list(self.children)
        if table_name == "baby_records":
            return list(self.records)
        raise AssertionError(f"Unexpected table queried: {table_name}")


@pytest.mark.asyncio
async def test_happy_path_family_child_partner_arrival_and_no_original_mutation():
    personal = _space(kind="personal", created_by="parent_a", generation=2)
    family = _space(kind="family", created_by="parent_b", generation=3)
    access = _access(
        actor="parent_a",
        personal_space=personal,
        grants=(_grant(personal, access_version=1), _grant(family, role="parent", access_version=4)),
    )
    child = _child(app_user_id="parent_b", space_id=family.id, generation=3)
    arrival = _record(
        app_user_id="parent_b",
        space_id=family.id,
        generation=3,
        child_id=child.id,
        data={"birth_step": "checked_in"},
    )
    original = _record(
        app_user_id="parent_a",
        space_id=personal.id,
        generation=2,
        child_id=None,
        data={"birth_step": "check", "check": {"dilation_cm": 5}, "just_me": True},
    )
    assoc = _assoc(
        record_id=original.id,
        app_user_id="parent_a",
        personal_space_id=personal.id,
        personal_generation=2,
        child_id=child.id,
        child_space_id=family.id,
        child_generation=3,
        visit_id=arrival.id,
        phase="delivery",
        time_precision="exact",
        revision=2,
    )
    db = _FakeAsyncDB(associations=[assoc], children=[child], records=[arrival])
    original_data_before = deepcopy(original.data)

    projections = await resolve_labor_associations(db, [original], access, headers=LABOR_HEADERS)

    assert projections == {
        original.id: {
            "child_id": str(child.id),
            "child_space_id": str(family.id),
            "child_generation": 3,
            "access_version": 4,
            "revision": 2,
            "visit_id": str(arrival.id),
            "phase": "delivery",
            "time_precision": "exact",
        }
    }
    assert db.table_queries == ["baby_labor_associations", "baby_children", "baby_records"]
    assert original.child_id is None
    assert original.data == original_data_before
    assert not hasattr(original, LABOR_ASSOCIATION_FIELD)

    serialized = {"id": str(original.id), "child_id": None, "data": dict(original.data)}
    serialized_before = deepcopy(serialized)
    attached = attach_labor_association(serialized, original, projections)

    assert serialized == serialized_before
    assert attached[LABOR_ASSOCIATION_FIELD] == projections[original.id]
    assert attached["child_id"] is None
    assert LABOR_ASSOCIATION_FIELD not in attached["data"]


@pytest.mark.asyncio
async def test_demotion_to_caregiver_fails_closed():
    personal = _space(kind="personal", created_by="parent_a", generation=1)
    family = _space(kind="family", created_by="parent_b", generation=2)
    demoted_access = _access(
        actor="parent_a",
        personal_space=personal,
        grants=(_grant(personal), _grant(family, role="caregiver", access_version=5)),
    )
    child = _child(app_user_id="parent_b", space_id=family.id, generation=2)
    original = _record(app_user_id="parent_a", space_id=personal.id, generation=1, child_id=None)
    assoc = _assoc(
        record_id=original.id,
        app_user_id="parent_a",
        personal_space_id=personal.id,
        personal_generation=1,
        child_id=child.id,
        child_space_id=family.id,
        child_generation=2,
    )
    db = _FakeAsyncDB(associations=[assoc], children=[child])

    assert await resolve_labor_associations(db, [original], demoted_access, headers=LABOR_HEADERS) == {}


@pytest.mark.asyncio
async def test_revocation_from_family_space_fails_closed():
    personal = _space(kind="personal", created_by="parent_a", generation=1)
    family = _space(kind="family", created_by="parent_b", generation=2)
    revoked_access = _access(
        actor="parent_a",
        personal_space=personal,
        grants=(_grant(personal),),
    )
    child = _child(app_user_id="parent_b", space_id=family.id, generation=2)
    original = _record(app_user_id="parent_a", space_id=personal.id, generation=1, child_id=None)
    assoc = _assoc(
        record_id=original.id,
        app_user_id="parent_a",
        personal_space_id=personal.id,
        personal_generation=1,
        child_id=child.id,
        child_space_id=family.id,
        child_generation=2,
    )
    db = _FakeAsyncDB(associations=[assoc], children=[child])

    assert await resolve_labor_associations(db, [original], revoked_access, headers=LABOR_HEADERS) == {}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "stale_case",
    [
        "assoc_personal_generation",
        "assoc_child_generation",
        "original_generation",
        "child_generation",
        "member_generation",
    ],
)
async def test_stale_generations_fail_closed(stale_case):
    personal = _space(kind="personal", created_by="parent_a", generation=2)
    family = _space(kind="family", created_by="parent_b", generation=3)
    access = _access(
        actor="parent_a",
        personal_space=personal,
        grants=(_grant(personal), _grant(family, role="parent", access_version=2)),
        member_generation=1 if stale_case == "member_generation" else 2,
    )
    child = _child(
        app_user_id="parent_b",
        space_id=family.id,
        generation=2 if stale_case == "child_generation" else 3,
    )
    original = _record(
        app_user_id="parent_a",
        space_id=personal.id,
        generation=1 if stale_case == "original_generation" else 2,
        child_id=None,
    )
    assoc = _assoc(
        record_id=original.id,
        app_user_id="parent_a",
        personal_space_id=personal.id,
        personal_generation=1 if stale_case == "assoc_personal_generation" else 2,
        child_id=child.id,
        child_space_id=family.id,
        child_generation=2 if stale_case == "assoc_child_generation" else 3,
    )
    db = _FakeAsyncDB(associations=[assoc], children=[child])

    assert await resolve_labor_associations(db, [original], access, headers=LABOR_HEADERS) == {}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "invalid_arrival_case",
    [
        "deleted",
        "wrong_child",
        "wrong_space",
        "stale_generation",
        "non_arrival_step",
        "family_just_me",
        "missing",
        "self_link",
    ],
)
async def test_invalid_or_deleted_arrival_projects_ungrouped_and_never_guesses_another_visit(
    invalid_arrival_case,
):
    personal = _space(kind="personal", created_by="parent_a", generation=1)
    family = _space(kind="family", created_by="parent_b", generation=2)
    other_family = _space(kind="family", created_by="parent_b", generation=2)
    access = _access(
        actor="parent_a",
        personal_space=personal,
        grants=(_grant(personal), _grant(family, role="parent", access_version=3)),
    )
    child = _child(app_user_id="parent_b", space_id=family.id, generation=2)
    other_child = _child(app_user_id="parent_b", space_id=family.id, generation=2)
    original = _record(app_user_id="parent_a", space_id=personal.id, generation=1, child_id=None)

    # Another completely valid arrival exists for the same child — the resolver must NEVER guess it.
    other_valid_arrival = _record(
        app_user_id="parent_b",
        space_id=family.id,
        generation=2,
        child_id=child.id,
        data={"birth_step": "admitted"},
    )

    records_in_db = [other_valid_arrival]
    if invalid_arrival_case == "self_link":
        visit_id = original.id
    elif invalid_arrival_case == "missing":
        visit_id = uuid4()
    else:
        bad_arrival = _record(
            app_user_id="parent_b",
            space_id=other_family.id if invalid_arrival_case == "wrong_space" else family.id,
            generation=1 if invalid_arrival_case == "stale_generation" else 2,
            child_id=other_child.id if invalid_arrival_case == "wrong_child" else child.id,
            deleted_at=NOW if invalid_arrival_case == "deleted" else None,
            data=(
                {"birth_step": "sent_home"}
                if invalid_arrival_case == "non_arrival_step"
                else {"birth_step": "left_home", "just_me": True}
                if invalid_arrival_case == "family_just_me"
                else {"birth_step": "left_home"}
            ),
        )
        visit_id = bad_arrival.id
        records_in_db.append(bad_arrival)

    assoc = _assoc(
        record_id=original.id,
        app_user_id="parent_a",
        personal_space_id=personal.id,
        personal_generation=1,
        child_id=child.id,
        child_space_id=family.id,
        child_generation=2,
        visit_id=visit_id,
    )
    db = _FakeAsyncDB(associations=[assoc], children=[child], records=records_in_db)

    projections = await resolve_labor_associations(db, [original], access, headers=LABOR_HEADERS)

    assert original.id in projections
    assert projections[original.id]["visit_id"] is None
    assert projections[original.id]["child_id"] == str(child.id)
    assert projections[original.id]["access_version"] == 3
    # Confirm the ORM association row itself was not mutated.
    assert assoc.visit_id == visit_id


@pytest.mark.asyncio
async def test_family_target_requires_null_child_id_while_personal_target_allows_matching_child():
    personal = _space(kind="personal", created_by="parent_a", generation=1)
    family = _space(kind="family", created_by="parent_b", generation=1)
    access = _access(
        actor="parent_a",
        personal_space=personal,
        grants=(_grant(personal, access_version=2), _grant(family, role="parent", access_version=3)),
    )
    family_child = _child(app_user_id="parent_b", space_id=family.id, generation=1)
    personal_child = _child(app_user_id="parent_a", space_id=personal.id, generation=1)
    other_personal_child = _child(app_user_id="parent_a", space_id=personal.id, generation=1)

    # Family target with non-null child_id on personal original must fail closed.
    bad_family_original = _record(
        app_user_id="parent_a",
        space_id=personal.id,
        generation=1,
        child_id=family_child.id,
    )
    # Personal target with matching child_id is allowed.
    ok_personal_original = _record(
        app_user_id="parent_a",
        space_id=personal.id,
        generation=1,
        child_id=personal_child.id,
    )
    # Personal target with mismatched child_id must fail closed.
    bad_personal_original = _record(
        app_user_id="parent_a",
        space_id=personal.id,
        generation=1,
        child_id=other_personal_child.id,
    )
    assocs = [
        _assoc(
            record_id=bad_family_original.id,
            app_user_id="parent_a",
            personal_space_id=personal.id,
            personal_generation=1,
            child_id=family_child.id,
            child_space_id=family.id,
            child_generation=1,
        ),
        _assoc(
            record_id=ok_personal_original.id,
            app_user_id="parent_a",
            personal_space_id=personal.id,
            personal_generation=1,
            child_id=personal_child.id,
            child_space_id=personal.id,
            child_generation=1,
        ),
        _assoc(
            record_id=bad_personal_original.id,
            app_user_id="parent_a",
            personal_space_id=personal.id,
            personal_generation=1,
            child_id=personal_child.id,
            child_space_id=personal.id,
            child_generation=1,
        ),
    ]
    db = _FakeAsyncDB(
        associations=assocs,
        children=[family_child, personal_child, other_personal_child],
    )

    projections = await resolve_labor_associations(
        db,
        [bad_family_original, ok_personal_original, bad_personal_original],
        access,
        headers=LABOR_HEADERS,
    )

    assert set(projections.keys()) == {ok_personal_original.id}
    assert projections[ok_personal_original.id]["child_id"] == str(personal_child.id)
    assert projections[ok_personal_original.id]["access_version"] == 2


@pytest.mark.asyncio
async def test_unrelated_actor_and_partner_never_receive_projection():
    author_personal = _space(kind="personal", created_by="parent_a", generation=1)
    partner_personal = _space(kind="personal", created_by="parent_b", generation=1)
    outsider_personal = _space(kind="personal", created_by="outsider", generation=1)
    family = _space(kind="family", created_by="parent_a", generation=1)

    child = _child(app_user_id="parent_a", space_id=family.id, generation=1)
    original = _record(app_user_id="parent_a", space_id=author_personal.id, generation=1, child_id=None)
    assoc = _assoc(
        record_id=original.id,
        app_user_id="parent_a",
        personal_space_id=author_personal.id,
        personal_generation=1,
        child_id=child.id,
        child_space_id=family.id,
        child_generation=1,
    )

    partner_access = _access(
        actor="parent_b",
        personal_space=partner_personal,
        grants=(_grant(partner_personal), _grant(family, role="parent")),
    )
    outsider_access = _access(
        actor="outsider",
        personal_space=outsider_personal,
        grants=(_grant(outsider_personal),),
    )

    for reader_access in (partner_access, outsider_access):
        db = _FakeAsyncDB(associations=[assoc], children=[child])
        assert await resolve_labor_associations(db, [original], reader_access, headers=LABOR_HEADERS) == {}
        assert db.table_queries == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("client", "enabled", "headers"),
    [
        ("3", True, None),
        ("3", True, {}),
        ("3", True, {"X-Baby-Client": "3"}),
        ("3", True, {"X-Baby-Client": "3", "X-Baby-Labor": "0"}),
        ("3", True, {"X-Baby-Client": "3", "X-Baby-Labor": "2"}),
        ("3", True, {"X-Baby-Client": "3", "X-Baby-Labor": "true"}),
        ("2", True, {"X-Baby-Client": "2", "X-Baby-Labor": "1"}),
        (None, True, {"X-Baby-Labor": "1"}),
        ("3", False, {"X-Baby-Client": "3", "X-Baby-Labor": "1"}),
    ],
)
async def test_old_client_disabled_family_or_missing_header_fails_closed_with_zero_queries(
    client,
    enabled,
    headers,
):
    personal = _space(kind="personal", created_by="parent_a", generation=1)
    family = _space(kind="family", created_by="parent_a", generation=1)
    access = _access(
        actor="parent_a",
        personal_space=personal,
        grants=(_grant(personal), _grant(family, role="parent")) if enabled else (),
        enabled=enabled,
        client=client,
    )
    original = _record(app_user_id="parent_a", space_id=personal.id, generation=1, child_id=None)
    db = _FakeAsyncDB()

    assert can_resolve_labor_associations(access, headers) is False
    assert await resolve_labor_associations(db, [original], access, headers=headers) == {}
    assert db.scalar_queries == []
    assert db.table_queries == []


@pytest.mark.asyncio
async def test_disabled_or_missing_storage_fails_closed_without_querying_labor_tables():
    personal = _space(kind="personal", created_by="parent_a", generation=1)
    family = _space(kind="family", created_by="parent_a", generation=1)
    access = _access(
        actor="parent_a",
        personal_space=personal,
        grants=(_grant(personal), _grant(family, role="parent")),
    )
    child = _child(app_user_id="parent_a", space_id=family.id, generation=1)
    original = _record(app_user_id="parent_a", space_id=personal.id, generation=1, child_id=None)
    assoc = _assoc(
        record_id=original.id,
        app_user_id="parent_a",
        personal_space_id=personal.id,
        personal_generation=1,
        child_id=child.id,
        child_space_id=family.id,
        child_generation=1,
    )

    # Explicitly disabled storage flag short-circuits before any DB call.
    db_disabled = _FakeAsyncDB(associations=[assoc], children=[child])
    assert (
        await resolve_labor_associations(
            db_disabled, [original], access, headers=LABOR_HEADERS, storage_available=False
        )
        == {}
    )
    assert db_disabled.scalar_queries == []
    assert db_disabled.table_queries == []

    # Missing migration 074 table fails closed without touching baby_labor_associations.
    partial_tables = {"public.baby_labor_associations", "public.baby_labor_revisions"}
    db_missing = _FakeAsyncDB(
        associations=[assoc], children=[child], existing_tables=partial_tables
    )
    assert await resolve_labor_associations(db_missing, [original], access, headers=LABOR_HEADERS) == {}
    assert db_missing.table_queries == []


@pytest.mark.asyncio
async def test_deleted_non_labor_and_family_originals_and_deleted_child_never_projected():
    personal = _space(kind="personal", created_by="parent_a", generation=1)
    family = _space(kind="family", created_by="parent_a", generation=1)
    access = _access(
        actor="parent_a",
        personal_space=personal,
        grants=(_grant(personal), _grant(family, role="parent")),
    )
    live_child = _child(app_user_id="parent_a", space_id=family.id, generation=1)
    deleted_child = _child(app_user_id="parent_a", space_id=family.id, generation=1, deleted_at=NOW)

    deleted_original = _record(
        app_user_id="parent_a", space_id=personal.id, generation=1, child_id=None, deleted_at=NOW
    )
    non_labor_journal = _record(
        app_user_id="parent_a", space_id=personal.id, generation=1, child_id=None, data={"moment": True}
    )
    feeding_row = _record(
        app_user_id="parent_a", space_id=personal.id, generation=1, kind="feeding", data={"birth_step": "check"}
    )
    family_row = _record(
        app_user_id="parent_a", space_id=family.id, generation=1, child_id=live_child.id
    )
    original_for_deleted_child = _record(
        app_user_id="parent_a", space_id=personal.id, generation=1, child_id=None
    )

    assocs = [
        _assoc(
            record_id=row.id,
            app_user_id="parent_a",
            personal_space_id=personal.id,
            personal_generation=1,
            child_id=deleted_child.id if row is original_for_deleted_child else live_child.id,
            child_space_id=family.id,
            child_generation=1,
        )
        for row in (
            deleted_original,
            non_labor_journal,
            feeding_row,
            family_row,
            original_for_deleted_child,
        )
    ]
    db = _FakeAsyncDB(associations=assocs, children=[live_child, deleted_child])

    assert (
        await resolve_labor_associations(
            db,
            [deleted_original, non_labor_journal, feeding_row, family_row, original_for_deleted_child],
            access,
            headers=LABOR_HEADERS,
        )
        == {}
    )


@pytest.mark.asyncio
async def test_batched_resolution_avoids_n_plus_1_across_many_records():
    personal = _space(kind="personal", created_by="parent_a", generation=1)
    family = _space(kind="family", created_by="parent_a", generation=2)
    access = _access(
        actor="parent_a",
        personal_space=personal,
        grants=(_grant(personal), _grant(family, role="parent", access_version=7)),
    )
    children = [_child(app_user_id="parent_a", space_id=family.id, generation=2) for _ in range(3)]
    arrivals = [
        _record(
            app_user_id="parent_b",
            space_id=family.id,
            generation=2,
            child_id=children[i % 3].id,
            data={"birth_step": ("left_home", "checked_in", "admitted")[i % 3]},
        )
        for i in range(5)
    ]
    deleted_arrival = _record(
        app_user_id="parent_b",
        space_id=family.id,
        generation=2,
        child_id=children[0].id,
        deleted_at=NOW,
        data={"birth_step": "left_home"},
    )

    originals = []
    assocs = []
    expected_visits: dict[UUID, str | None] = {}
    for idx in range(15):
        child = children[idx % 3]
        row = _record(app_user_id="parent_a", space_id=personal.id, generation=1, child_id=None)
        originals.append(row)
        if idx == 0:
            visit_id = deleted_arrival.id
            expected_visits[row.id] = None
        elif idx in (1, 2):
            visit_id = None
            expected_visits[row.id] = None
        else:
            matching_arrival = next(a for a in arrivals if a.child_id == child.id)
            visit_id = matching_arrival.id
            expected_visits[row.id] = str(matching_arrival.id)
        assocs.append(
            _assoc(
                record_id=row.id,
                app_user_id="parent_a",
                personal_space_id=personal.id,
                personal_generation=1,
                child_id=child.id,
                child_space_id=family.id,
                child_generation=2,
                visit_id=visit_id,
            )
        )

    db = _FakeAsyncDB(
        associations=assocs,
        children=children,
        records=[*arrivals, deleted_arrival],
    )

    projections = await resolve_labor_associations(db, originals, access, headers=LABOR_HEADERS)

    assert len(projections) == 15
    for row_id, expected_visit in expected_visits.items():
        assert projections[row_id]["visit_id"] == expected_visit
        assert projections[row_id]["access_version"] == 7
    # Exactly one batched query per table regardless of the 15 rows.
    assert db.table_queries == ["baby_labor_associations", "baby_children", "baby_records"]


def test_attach_labor_association_strips_unauthorized_and_never_mutates():
    row = _record(app_user_id="parent_a", space_id=uuid4(), generation=1, child_id=None)
    base = {
        "id": str(row.id),
        "child_id": None,
        "data": {"birth_step": "check"},
        LABOR_ASSOCIATION_FIELD: {"stale": True},
    }
    base_snapshot = deepcopy(base)

    stripped = attach_labor_association(base, row, {})
    assert LABOR_ASSOCIATION_FIELD not in stripped
    assert base == base_snapshot

    valid_proj = {
        row.id: {
            "child_id": str(uuid4()),
            "child_space_id": str(uuid4()),
            "child_generation": 1,
            "access_version": 2,
            "revision": 1,
            "visit_id": None,
            "phase": "delivery",
            "time_precision": "exact",
        }
    }
    attached = attach_labor_association(base, row, valid_proj)
    assert attached[LABOR_ASSOCIATION_FIELD] == valid_proj[row.id]
    assert attached[LABOR_ASSOCIATION_FIELD] is not valid_proj[row.id]
    assert base == base_snapshot


def test_is_valid_labor_arrival_accepts_only_live_same_scope_arrival_steps():
    child_id = uuid4()
    space_id = uuid4()
    for step in ("left_home", "checked_in", "admitted"):
        arrival = _record(
            app_user_id="parent_b",
            space_id=space_id,
            generation=2,
            child_id=child_id,
            data={"birth_step": step},
        )
        assert (
            is_valid_labor_arrival(
                arrival,
                child_id=child_id,
                child_space_id=space_id,
                child_generation=2,
                is_family_space=True,
            )
            is True
        )
    for non_arrival in ("check", "labor", "sent_home", "other", None):
        row = _record(
            app_user_id="parent_b",
            space_id=space_id,
            generation=2,
            child_id=child_id,
            data={"birth_step": non_arrival} if non_arrival is not None else {},
        )
        assert (
            is_valid_labor_arrival(
                row,
                child_id=child_id,
                child_space_id=space_id,
                child_generation=2,
                is_family_space=True,
            )
            is False
        )


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_resolve_labor_associations_end_to_end(baby_api, monkeypatch):
    """DB-gated verification against disposable PostgreSQL with real access_for and migration 074 tables."""
    monkeypatch.setattr("app.domains.baby.access.get_settings", lambda: baby_api.settings)
    baby_api.settings.baby_family_enabled = True

    async with baby_api.engine.begin() as conn:
        await conn.run_sync(lambda sync_conn: BabyLaborAssociation.metadata.create_all(sync_conn, tables=list(LABOR_TABLES)))

    try:
        async with baby_api.sessions() as db:
            family = BabySpace(id=uuid4(), kind="family", generation=2, created_by="owner")
            db.add(family)
            await db.flush()
            db.add_all(
                [
                    BabySpaceMember(space_id=family.id, app_user_id="owner", role="parent", access_version=3),
                    BabySpaceMember(space_id=family.id, app_user_id="other", role="parent", access_version=1),
                ]
            )
            await db.commit()

        async with baby_api.sessions() as db:
            owner_family_write = await access_for(db, "owner", client="3", space_id=family.id, write=True)
            child = BabyChild(
                id=uuid4(),
                app_user_id="owner",
                space_id=family.id,
                generation=2,
                name="Synthetic Baby",
                creation_hash="h_child",
            )
            await touch(child, owner_family_write.target)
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
                creation_hash="h_arrival_a",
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
                creation_hash="h_arrival_b",
            )
            await touch(arrival_a, owner_family_write.target)
            await touch(arrival_b, owner_family_write.target)
            await db.commit()

        async with baby_api.sessions() as db:
            owner_member = await db.get(BabyMembership, "owner")
            owner_personal_write = await access_for(
                db, "owner", client="3", space_id=owner_member.personal_space_id, write=True
            )
            original = BabyRecord(
                id=uuid4(),
                app_user_id="owner",
                space_id=owner_personal_write.target.id,
                generation=owner_personal_write.target.generation,
                kind="journal",
                title="Private check",
                body="",
                child_id=None,
                occurred_at=NOW,
                data={"birth_step": "check", "check": {"dilation_cm": 4}, "just_me": True},
                creation_hash="h_private_check",
            )
            await touch(original, owner_personal_write.target)
            await db.flush()
            await upsert_labor_association(
                db,
                record_id=original.id,
                app_user_id="owner",
                personal_space_id=owner_personal_write.target.id,
                personal_generation=owner_personal_write.target.generation,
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

        async with baby_api.sessions() as db:
            live_original = await db.get(BabyRecord, original.id)
            owner_access = await access_for(db, "owner", client="3")
            partner_access = await access_for(db, "other", client="3")
            old_client_access = await access_for(db, "owner", client="2")

            resolved = await resolve_labor_associations(
                db, [live_original], owner_access, headers=LABOR_HEADERS
            )
            assert resolved == {
                original.id: {
                    "child_id": str(child.id),
                    "child_space_id": str(family.id),
                    "child_generation": 2,
                    "access_version": 3,
                    "revision": 1,
                    "visit_id": str(arrival_a.id),
                    "phase": "delivery",
                    "time_precision": "exact",
                }
            }
            assert await resolve_labor_associations(db, [live_original], owner_access, headers={"X-Baby-Client": "3"}) == {}
            assert await resolve_labor_associations(db, [live_original], old_client_access, headers=LABOR_HEADERS) == {}
            assert await resolve_labor_associations(db, [live_original], partner_access, headers=LABOR_HEADERS) == {}

        # Soft-deleting arrival_a must clear visit_id to None without guessing arrival_b.
        async with baby_api.sessions() as db:
            await db.execute(
                update(BabyRecord).where(BabyRecord.id == arrival_a.id).values(deleted_at=NOW)
            )
            await db.commit()

        async with baby_api.sessions() as db:
            live_original = await db.get(BabyRecord, original.id)
            owner_access = await access_for(db, "owner", client="3")
            resolved = await resolve_labor_associations(
                db, [live_original], owner_access, headers=LABOR_HEADERS
            )
            assert resolved[original.id]["visit_id"] is None

        # Demoting owner to caregiver must fail closed.
        async with baby_api.sessions() as db:
            await db.execute(
                update(BabySpaceMember)
                .where(BabySpaceMember.space_id == family.id, BabySpaceMember.app_user_id == "owner")
                .values(role="caregiver", access_version=4)
            )
            await db.commit()

        async with baby_api.sessions() as db:
            live_original = await db.get(BabyRecord, original.id)
            owner_access = await access_for(db, "owner", client="3")
            assert await resolve_labor_associations(db, [live_original], owner_access, headers=LABOR_HEADERS) == {}
    finally:
        async with baby_api.engine.begin() as conn:
            await conn.run_sync(lambda sync_conn: BabyLaborAssociation.metadata.drop_all(sync_conn, tables=list(reversed(LABOR_TABLES))))
