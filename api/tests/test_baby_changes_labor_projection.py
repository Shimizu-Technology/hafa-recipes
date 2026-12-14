"""Focused tests for #1114 GET /api/v1/baby/changes labor_association projection."""

from __future__ import annotations

import json
from copy import deepcopy
from datetime import UTC, datetime
from types import SimpleNamespace
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import update
from starlette.datastructures import Headers

from app.domains.baby import changes as changes_mod
from app.domains.baby import labor_projection as labor_projection_mod
from app.domains.baby.access import BabyAccess, SpaceAccess, access_for, touch
from app.domains.baby.dependencies import get_db
from app.domains.baby.labor_projection import LABOR_ASSOCIATION_FIELD
from app.domains.baby.labor_storage import (
    LABOR_TABLE_NAMES,
    LABOR_TABLES,
    BabyLaborAssociation,
    labor_storage_available,
    upsert_labor_association,
)
from app.domains.baby.models import (
    BabyChild,
    BabyMembership,
    BabyRecord,
    BabySpace,
    BabySpaceMember,
)
from app.models.identity import AppUser
from tests import test_baby_integration as shared

baby_api = shared.baby_api

NOW = datetime(2026, 12, 13, 14, 0, tzinfo=UTC)
LABOR_HEADERS = {"X-Baby-Client": "3", "X-Baby-Labor": "1"}
LEGACY_HEADERS = {"X-Baby-Client": "3"}


def _request(headers: dict[str, str] | None) -> SimpleNamespace | None:
    if headers is None:
        return None
    return SimpleNamespace(headers=Headers(headers))


def _space(
    *,
    kind: str,
    created_by: str,
    change_seq: int = 10,
    generation: int = 1,
    status: str = "active",
    space_id: UUID | None = None,
) -> SimpleNamespace:
    return SimpleNamespace(
        id=space_id or uuid4(),
        kind=kind,
        created_by=created_by,
        change_seq=change_seq,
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
    client: str = "3",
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
    change_seq: int,
    generation: int = 1,
    kind: str = "journal",
    child_id: UUID | None = None,
    data: dict | None = None,
    deleted_at: datetime | None = None,
    record_id: UUID | None = None,
    revision: int = 1,
    title: str = "Synthetic entry",
) -> SimpleNamespace:
    return SimpleNamespace(
        id=record_id or uuid4(),
        app_user_id=app_user_id,
        space_id=space_id,
        generation=generation,
        kind=kind,
        title=title,
        body="",
        child_id=child_id,
        occurred_at=NOW,
        data=dict(data) if data is not None else {"birth_step": "check", "check": {"dilation_cm": 5}, "just_me": True},
        revision=revision,
        deleted_at=deleted_at,
        change_seq=change_seq,
        created_at=NOW,
        updated_at=NOW,
    )


def _moved_out(*, space_id: UUID, record_id: UUID, seq: int) -> SimpleNamespace:
    return SimpleNamespace(space_id=space_id, record_id=record_id, seq=seq)


def _child(
    *,
    app_user_id: str,
    space_id: UUID,
    change_seq: int = 1,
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
        due_date=None,
        birth_date=None,
        details={},
        revision=1,
        deleted_at=deleted_at,
        change_seq=change_seq,
        created_at=NOW,
        updated_at=NOW,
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


class _FakeChangesDB:
    """In-memory async session stub for non-DB tests of GET /changes."""

    def __init__(
        self,
        *,
        records: list[SimpleNamespace] | None = None,
        children: list[SimpleNamespace] | None = None,
        moved_out: list[SimpleNamespace] | None = None,
        associations: list[SimpleNamespace] | None = None,
        existing_tables: set[str] | None = None,
    ):
        self.records = list(records or [])
        self.children = list(children or [])
        self.moved_out = list(moved_out or [])
        self.associations = list(associations or [])
        self.existing_tables = (
            {f"public.{name}" for name in LABOR_TABLE_NAMES}
            if existing_tables is None
            else set(existing_tables)
        )
        self.table_queries: list[str] = []
        self.scalar_queries: list[tuple[str, dict | None]] = []
        self.rolled_back = False

    def _space_bounds(self, stmt) -> tuple[UUID | None, int | None, int | None, int | None]:
        compiled = stmt.compile()
        params = compiled.params
        space_id = None
        start = None
        ceiling = None
        limit = getattr(stmt, "_limit_clause", None)
        limit_val = getattr(limit, "value", None)
        for key, value in params.items():
            if "space_id" in key and isinstance(value, UUID):
                space_id = value
            elif ("change_seq" in key or "seq" in key) and isinstance(value, int):
                if start is None:
                    start = value
                else:
                    ceiling = value
        return space_id, start, ceiling, limit_val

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
        sql = str(stmt)

        if table_name == "baby_labor_associations":
            return list(self.associations)
        if table_name == "baby_children":
            if "baby_children.change_seq >" in sql:
                space_id, start, ceiling, limit_val = self._space_bounds(stmt)
                rows = [
                    row
                    for row in self.children
                    if row.space_id == space_id and start < row.change_seq <= ceiling
                ]
                rows.sort(key=lambda row: row.change_seq)
                return rows[:limit_val] if limit_val is not None else rows
            return [row for row in self.children if row.deleted_at is None]
        if table_name == "baby_records":
            if "baby_records.change_seq >" in sql:
                space_id, start, ceiling, limit_val = self._space_bounds(stmt)
                rows = [
                    row
                    for row in self.records
                    if row.space_id == space_id and start < row.change_seq <= ceiling
                ]
                rows.sort(key=lambda row: row.change_seq)
                return rows[:limit_val] if limit_val is not None else rows
            return [row for row in self.records if row.deleted_at is None]
        if table_name == "baby_moved_out":
            space_id, start, ceiling, limit_val = self._space_bounds(stmt)
            rows = [
                row
                for row in self.moved_out
                if row.space_id == space_id and start < row.seq <= ceiling
            ]
            rows.sort(key=lambda row: row.seq)
            return rows[:limit_val] if limit_val is not None else rows
        return []

    async def execute(self, stmt):
        # No membership links here, so no membership keys; test_baby_membership_key.py covers them on PostgreSQL.
        # No saved Check revisions either; test_baby_labor_check_time.py covers those on PostgreSQL.
        return _NoRows()

    async def rollback(self):
        self.rolled_back = True


class _NoRows(list):
    def all(self):
        return []


def _patch_non_labor_helpers(monkeypatch):
    async def _empty_set(*args, **kwargs):
        return set()

    async def _empty_dict(*args, **kwargs):
        return {}

    monkeypatch.setattr(changes_mod, "readable_journal_children", _empty_set)
    monkeypatch.setattr(changes_mod, "readable_visit_events", _empty_set)
    monkeypatch.setattr(changes_mod, "caregiver_labor_attachments", _empty_set)
    monkeypatch.setattr(changes_mod, "today_lists", _empty_dict)


def _space_page(result: dict, space_id: UUID) -> dict:
    return next(space for space in result["spaces"] if space["id"] == str(space_id))


def _by_id(page: dict) -> dict[str, dict]:
    return {str(item["id"]): item for item in page["items"]}


@pytest.mark.asyncio
async def test_unit_changes_resolves_once_for_live_personal_records_only(monkeypatch):
    _patch_non_labor_helpers(monkeypatch)
    personal = _space(kind="personal", created_by="parent_a", change_seq=5, generation=2)
    family = _space(kind="family", created_by="parent_b", change_seq=3, generation=3)
    access = _access(
        actor="parent_a",
        personal_space=personal,
        grants=(_grant(personal, access_version=1), _grant(family, role="parent", access_version=4)),
    )
    child = _child(app_user_id="parent_b", space_id=family.id, change_seq=1, generation=3)
    arrival = _record(
        app_user_id="parent_b",
        space_id=family.id,
        change_seq=2,
        generation=3,
        child_id=child.id,
        data={"birth_step": "checked_in"},
        title="Checked in",
    )
    live_check = _record(
        app_user_id="parent_a",
        space_id=personal.id,
        change_seq=1,
        generation=2,
        child_id=None,
        data={"birth_step": "check", "check": {"dilation_cm": 5}, "just_me": True},
        title="Private check",
    )
    plain_journal = _record(
        app_user_id="parent_a",
        space_id=personal.id,
        change_seq=2,
        generation=2,
        child_id=None,
        data={"just_me": True},
        title="Personal note",
    )
    deleted_check = _record(
        app_user_id="parent_a",
        space_id=personal.id,
        change_seq=3,
        generation=2,
        child_id=None,
        deleted_at=NOW,
        data={"birth_step": "check", "just_me": True},
        title="Deleted check",
    )
    moved_tombstone = _moved_out(space_id=personal.id, record_id=uuid4(), seq=4)
    assoc_live = _assoc(
        record_id=live_check.id,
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
    assoc_deleted = _assoc(
        record_id=deleted_check.id,
        app_user_id="parent_a",
        personal_space_id=personal.id,
        personal_generation=2,
        child_id=child.id,
        child_space_id=family.id,
        child_generation=3,
        visit_id=arrival.id,
    )

    db = _FakeChangesDB(
        records=[live_check, plain_journal, deleted_check, arrival],
        children=[child],
        moved_out=[moved_tombstone],
        associations=[assoc_live, assoc_deleted],
    )
    live_data_before = deepcopy(live_check.data)

    resolver_calls: list[tuple[list[UUID], object, object]] = []
    real_resolver = changes_mod.resolve_labor_associations

    async def spy_resolver(session, rows, resolved_access, *, headers=None, storage_available=None):
        rows_list = list(rows)
        resolver_calls.append(([r.id for r in rows_list], resolved_access, headers))
        return await real_resolver(
            session, rows_list, resolved_access, headers=headers, storage_available=storage_available
        )

    monkeypatch.setattr(changes_mod, "resolve_labor_associations", spy_resolver)

    req = _request(LABOR_HEADERS)
    result = await changes_mod.changes(db, access, cursor="{}", access_version="{}", limit=100, request=req)

    assert db.rolled_back is True
    # Resolver called exactly once (personal page only), with live personal records only,
    # receiving the full locked changes_access and request headers.
    assert len(resolver_calls) == 1
    assert resolver_calls[0][0] == [live_check.id, plain_journal.id]
    assert resolver_calls[0][1] is access
    assert resolver_calls[0][2] is req.headers

    personal_items = _by_id(_space_page(result, personal.id))
    assert personal_items[str(live_check.id)][LABOR_ASSOCIATION_FIELD] == {
        "child_id": str(child.id),
        "child_space_id": str(family.id),
        "child_generation": 3,
        "access_version": 4,
        "revision": 2,
        "visit_id": str(arrival.id),
        "phase": "delivery",
        "time_precision": "exact",
    }
    assert personal_items[str(live_check.id)]["child_id"] is None
    assert LABOR_ASSOCIATION_FIELD not in personal_items[str(live_check.id)]["data"]
    assert live_check.data == live_data_before

    assert LABOR_ASSOCIATION_FIELD not in personal_items[str(plain_journal.id)]
    assert personal_items[str(deleted_check.id)]["removed"] is True
    assert LABOR_ASSOCIATION_FIELD not in personal_items[str(deleted_check.id)]
    assert personal_items[str(moved_tombstone.record_id)]["removed"] is True
    assert LABOR_ASSOCIATION_FIELD not in personal_items[str(moved_tombstone.record_id)]

    family_items = _by_id(_space_page(result, family.id))
    assert LABOR_ASSOCIATION_FIELD not in family_items[str(arrival.id)]
    assert result["cursor"] == {str(personal.id): 5, str(family.id): 3}
    assert result["has_more"] is False


@pytest.mark.asyncio
async def test_unit_changes_skips_resolver_on_reset_tombstone_only_and_family_pages(monkeypatch):
    _patch_non_labor_helpers(monkeypatch)
    personal = _space(kind="personal", created_by="parent_a", change_seq=3, generation=1)
    family = _space(kind="family", created_by="parent_b", change_seq=2, generation=1)
    access = _access(
        actor="parent_a",
        personal_space=personal,
        grants=(_grant(personal, access_version=2), _grant(family, role="parent", access_version=1)),
    )
    deleted_check = _record(
        app_user_id="parent_a",
        space_id=personal.id,
        change_seq=1,
        generation=1,
        child_id=None,
        deleted_at=NOW,
    )
    tombstone = _moved_out(space_id=personal.id, record_id=uuid4(), seq=2)
    family_arrival = _record(
        app_user_id="parent_b",
        space_id=family.id,
        change_seq=1,
        generation=1,
        child_id=uuid4(),
        data={"birth_step": "left_home"},
    )

    calls = 0

    async def fail_if_called(*args, **kwargs):
        nonlocal calls
        calls += 1
        return {}

    monkeypatch.setattr(changes_mod, "resolve_labor_associations", fail_if_called)

    # 1) Personal page is reset (access_version mismatch), family page has live record.
    db_reset = _FakeChangesDB(records=[family_arrival])
    reset_result = await changes_mod.changes(
        db_reset,
        access,
        cursor="{}",
        access_version=json.dumps({str(personal.id): 1}),
        limit=100,
        request=_request(LABOR_HEADERS),
    )
    assert _space_page(reset_result, personal.id)["reset"] is True
    assert _space_page(reset_result, personal.id)["items"] == []
    assert calls == 0

    # 2) Personal page has only a soft-deleted record and a moved-out tombstone.
    db_tombstones = _FakeChangesDB(records=[deleted_check, family_arrival], moved_out=[tombstone])
    tomb_result = await changes_mod.changes(
        db_tombstones,
        access,
        cursor="{}",
        access_version="{}",
        limit=100,
        request=_request(LABOR_HEADERS),
    )
    personal_items = _by_id(_space_page(tomb_result, personal.id))
    assert personal_items[str(deleted_check.id)]["removed"] is True
    assert personal_items[str(tombstone.record_id)]["removed"] is True
    assert all(LABOR_ASSOCIATION_FIELD not in item for item in personal_items.values())
    assert calls == 0


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "headers",
    [None, LEGACY_HEADERS, {"X-Baby-Client": "3", "X-Baby-Labor": "0"}, {"X-Baby-Client": "3", "X-Baby-Labor": "2"}],
)
async def test_unit_changes_legacy_headers_omit_projection_and_skip_labor_queries(monkeypatch, headers):
    _patch_non_labor_helpers(monkeypatch)
    personal = _space(kind="personal", created_by="parent_a", change_seq=2, generation=1)
    family = _space(kind="family", created_by="parent_b", change_seq=2, generation=1)
    access = _access(
        actor="parent_a",
        personal_space=personal,
        grants=(_grant(personal), _grant(family, role="parent", access_version=1)),
    )
    child = _child(app_user_id="parent_b", space_id=family.id, generation=1)
    live_check = _record(
        app_user_id="parent_a", space_id=personal.id, change_seq=1, generation=1, child_id=None
    )
    assoc = _assoc(
        record_id=live_check.id,
        app_user_id="parent_a",
        personal_space_id=personal.id,
        personal_generation=1,
        child_id=child.id,
        child_space_id=family.id,
        child_generation=1,
    )
    db = _FakeChangesDB(records=[live_check], children=[child], associations=[assoc])

    result = await changes_mod.changes(
        db, access, cursor="{}", access_version="{}", limit=100, request=_request(headers)
    )

    personal_items = _by_id(_space_page(result, personal.id))
    assert LABOR_ASSOCIATION_FIELD not in personal_items[str(live_check.id)]
    assert "baby_labor_associations" not in db.table_queries
    assert db.scalar_queries == []


@pytest.mark.asyncio
async def test_unit_changes_pre_074_storage_unavailable_omits_projection(monkeypatch):
    _patch_non_labor_helpers(monkeypatch)
    personal = _space(kind="personal", created_by="parent_a", change_seq=2, generation=1)
    family = _space(kind="family", created_by="parent_b", change_seq=2, generation=1)
    access = _access(
        actor="parent_a",
        personal_space=personal,
        grants=(_grant(personal), _grant(family, role="parent", access_version=1)),
    )
    child = _child(app_user_id="parent_b", space_id=family.id, generation=1)
    live_check = _record(
        app_user_id="parent_a", space_id=personal.id, change_seq=1, generation=1, child_id=None
    )
    assoc = _assoc(
        record_id=live_check.id,
        app_user_id="parent_a",
        personal_space_id=personal.id,
        personal_generation=1,
        child_id=child.id,
        child_space_id=family.id,
        child_generation=1,
    )
    db = _FakeChangesDB(
        records=[live_check],
        children=[child],
        associations=[assoc],
        existing_tables=set(),
    )

    result = await changes_mod.changes(
        db, access, cursor="{}", access_version="{}", limit=100, request=_request(LABOR_HEADERS)
    )

    personal_items = _by_id(_space_page(result, personal.id))
    assert str(live_check.id) in personal_items
    assert LABOR_ASSOCIATION_FIELD not in personal_items[str(live_check.id)]
    assert "baby_labor_associations" not in db.table_queries


@pytest.mark.asyncio
async def test_unit_changes_missing_arrival_and_grant_changes(monkeypatch):
    _patch_non_labor_helpers(monkeypatch)
    personal = _space(kind="personal", created_by="parent_a", change_seq=2, generation=1)
    family = _space(kind="family", created_by="parent_b", change_seq=3, generation=2)
    child = _child(app_user_id="parent_b", space_id=family.id, generation=2)
    deleted_arrival = _record(
        app_user_id="parent_b",
        space_id=family.id,
        change_seq=1,
        generation=2,
        child_id=child.id,
        deleted_at=NOW,
        data={"birth_step": "checked_in"},
    )
    other_arrival = _record(
        app_user_id="parent_b",
        space_id=family.id,
        change_seq=2,
        generation=2,
        child_id=child.id,
        data={"birth_step": "admitted"},
    )
    live_check = _record(
        app_user_id="parent_a", space_id=personal.id, change_seq=1, generation=1, child_id=None
    )
    assoc = _assoc(
        record_id=live_check.id,
        app_user_id="parent_a",
        personal_space_id=personal.id,
        personal_generation=1,
        child_id=child.id,
        child_space_id=family.id,
        child_generation=2,
        visit_id=deleted_arrival.id,
    )

    # Active parent grant with bumped access_version=5 and deleted arrival -> visit_id is None (no guessing).
    parent_access = _access(
        actor="parent_a",
        personal_space=personal,
        grants=(_grant(personal), _grant(family, role="parent", access_version=5)),
    )
    db = _FakeChangesDB(
        records=[live_check, deleted_arrival, other_arrival],
        children=[child],
        associations=[assoc],
    )
    result = await changes_mod.changes(
        db, parent_access, cursor="{}", access_version="{}", limit=100, request=_request(LABOR_HEADERS)
    )
    projected = _by_id(_space_page(result, personal.id))[str(live_check.id)][LABOR_ASSOCIATION_FIELD]
    assert projected["visit_id"] is None
    assert projected["access_version"] == 5
    assert projected["child_id"] == str(child.id)

    # Demoted to caregiver -> personal record stays, labor_association omitted.
    caregiver_access = _access(
        actor="parent_a",
        personal_space=personal,
        grants=(_grant(personal), _grant(family, role="caregiver", access_version=6)),
    )
    db_cg = _FakeChangesDB(
        records=[live_check, other_arrival],
        children=[child],
        associations=[assoc],
    )
    cg_result = await changes_mod.changes(
        db_cg, caregiver_access, cursor="{}", access_version="{}", limit=100, request=_request(LABOR_HEADERS)
    )
    assert LABOR_ASSOCIATION_FIELD not in _by_id(_space_page(cg_result, personal.id))[str(live_check.id)]

    # Revoked from family space -> personal record stays, labor_association omitted.
    revoked_access = _access(
        actor="parent_a",
        personal_space=personal,
        grants=(_grant(personal),),
    )
    db_revoked = _FakeChangesDB(
        records=[live_check],
        children=[child],
        associations=[assoc],
    )
    revoked_result = await changes_mod.changes(
        db_revoked, revoked_access, cursor="{}", access_version="{}", limit=100, request=_request(LABOR_HEADERS)
    )
    assert LABOR_ASSOCIATION_FIELD not in _by_id(_space_page(revoked_result, personal.id))[str(live_check.id)]


@pytest.mark.asyncio
async def test_unit_changes_paging_resolves_once_per_personal_page_and_preserves_cursors(monkeypatch):
    _patch_non_labor_helpers(monkeypatch)
    personal = _space(kind="personal", created_by="parent_a", change_seq=4, generation=1)
    family = _space(kind="family", created_by="parent_b", change_seq=2, generation=1)
    access = _access(
        actor="parent_a",
        personal_space=personal,
        grants=(_grant(personal), _grant(family, role="parent", access_version=2)),
    )
    child = _child(app_user_id="parent_b", space_id=family.id, generation=1)
    arrival = _record(
        app_user_id="parent_b",
        space_id=family.id,
        change_seq=1,
        generation=1,
        child_id=child.id,
        data={"birth_step": "checked_in"},
    )
    check_1 = _record(app_user_id="parent_a", space_id=personal.id, change_seq=1, generation=1, child_id=None)
    note_2 = _record(
        app_user_id="parent_a", space_id=personal.id, change_seq=2, generation=1, child_id=None, data={"just_me": True}
    )
    check_3 = _record(app_user_id="parent_a", space_id=personal.id, change_seq=3, generation=1, child_id=None)
    assocs = [
        _assoc(
            record_id=check_1.id,
            app_user_id="parent_a",
            personal_space_id=personal.id,
            personal_generation=1,
            child_id=child.id,
            child_space_id=family.id,
            child_generation=1,
            visit_id=arrival.id,
        ),
        _assoc(
            record_id=check_3.id,
            app_user_id="parent_a",
            personal_space_id=personal.id,
            personal_generation=1,
            child_id=child.id,
            child_space_id=family.id,
            child_generation=1,
            visit_id=None,
        ),
    ]

    seen_batches: list[list[UUID]] = []
    real_resolver = changes_mod.resolve_labor_associations

    async def spy_resolver(session, rows, resolved_access, *, headers=None, storage_available=None):
        rows_list = list(rows)
        seen_batches.append([r.id for r in rows_list])
        return await real_resolver(
            session, rows_list, resolved_access, headers=headers, storage_available=storage_available
        )

    monkeypatch.setattr(changes_mod, "resolve_labor_associations", spy_resolver)

    db1 = _FakeChangesDB(records=[check_1, note_2, check_3, arrival], children=[child], associations=assocs)
    page1 = await changes_mod.changes(
        db1, access, cursor="{}", access_version="{}", limit=2, request=_request(LABOR_HEADERS)
    )
    p1_personal = _space_page(page1, personal.id)
    assert p1_personal["has_more"] is True
    assert p1_personal["cursor"] == 2
    assert page1["has_more"] is True
    assert [str(item["id"]) for item in p1_personal["items"]] == [str(check_1.id), str(note_2.id)]
    assert p1_personal["items"][0][LABOR_ASSOCIATION_FIELD]["visit_id"] == str(arrival.id)
    assert LABOR_ASSOCIATION_FIELD not in p1_personal["items"][1]

    db2 = _FakeChangesDB(records=[check_1, note_2, check_3, arrival], children=[child], associations=assocs)
    page2 = await changes_mod.changes(
        db2,
        access,
        cursor=json.dumps(page1["cursor"]),
        access_version="{}",
        limit=2,
        request=_request(LABOR_HEADERS),
    )
    p2_personal = _space_page(page2, personal.id)
    assert p2_personal["has_more"] is False
    assert p2_personal["cursor"] == 4
    assert page2["has_more"] is False
    assert [str(item["id"]) for item in p2_personal["items"]] == [str(check_3.id)]
    assert p2_personal["items"][0][LABOR_ASSOCIATION_FIELD]["visit_id"] is None
    assert p2_personal["items"][0][LABOR_ASSOCIATION_FIELD]["child_id"] == str(child.id)

    assert seen_batches == [[check_1.id, note_2.id], [check_3.id]]


@pytest.mark.asyncio
async def test_unit_changes_http_route_passes_request_headers_through_fastapi(monkeypatch):
    _patch_non_labor_helpers(monkeypatch)
    personal = _space(kind="personal", created_by="parent_a", change_seq=2, generation=1)
    family = _space(kind="family", created_by="parent_b", change_seq=2, generation=1)
    access = _access(
        actor="parent_a",
        personal_space=personal,
        grants=(_grant(personal), _grant(family, role="parent", access_version=3)),
    )
    child = _child(app_user_id="parent_b", space_id=family.id, generation=1)
    arrival = _record(
        app_user_id="parent_b",
        space_id=family.id,
        change_seq=1,
        generation=1,
        child_id=child.id,
        data={"birth_step": "checked_in"},
    )
    live_check = _record(
        app_user_id="parent_a", space_id=personal.id, change_seq=1, generation=1, child_id=None
    )
    assoc = _assoc(
        record_id=live_check.id,
        app_user_id="parent_a",
        personal_space_id=personal.id,
        personal_generation=1,
        child_id=child.id,
        child_space_id=family.id,
        child_generation=1,
        visit_id=arrival.id,
    )

    monkeypatch.setattr(
        "app.domains.baby.security.get_settings",
        lambda: SimpleNamespace(baby_api_enabled=True, environment="test"),
    )
    app = FastAPI()
    app.include_router(changes_mod.router, prefix="/api/v1/baby")

    async def override_db():
        yield _FakeChangesDB(records=[live_check, arrival], children=[child], associations=[assoc])

    async def override_access():
        return access

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[changes_mod.changes_access] = override_access

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        capable = await client.get("/api/v1/baby/changes", headers=LABOR_HEADERS)
        assert capable.status_code == 200, capable.text
        capable_item = _by_id(_space_page(capable.json(), personal.id))[str(live_check.id)]
        assert capable_item[LABOR_ASSOCIATION_FIELD]["child_id"] == str(child.id)
        assert capable_item[LABOR_ASSOCIATION_FIELD]["visit_id"] == str(arrival.id)
        assert capable_item[LABOR_ASSOCIATION_FIELD]["access_version"] == 3

        legacy = await client.get("/api/v1/baby/changes", headers=LEGACY_HEADERS)
        assert legacy.status_code == 200, legacy.text
        legacy_item = _by_id(_space_page(legacy.json(), personal.id))[str(live_check.id)]
        assert LABOR_ASSOCIATION_FIELD not in legacy_item


async def _fetch_changes(
    api,
    *,
    actor: str = "owner",
    labor: bool = True,
    cursors: dict | None = None,
    versions: dict | None = None,
    limit: int = 100,
) -> dict:
    headers = {"X-Baby-Client": "3", "X-Test-Owner": actor}
    if labor:
        headers["X-Baby-Labor"] = "1"
    params = {
        "cursor": json.dumps(cursors or {}),
        "access_version": json.dumps(versions or {}),
        "limit": limit,
    }
    response = await api.client.get("/api/v1/baby/changes", headers=headers, params=params)
    assert response.status_code == 200, response.text
    return response.json()


async def _seed_family_and_checks(baby_api, *, with_074: bool):
    baby_api.settings.baby_family_enabled = True
    async with baby_api.sessions() as db:
        db.add(AppUser(id="caregiver"))
        await db.commit()
    resp = await baby_api.client.post("/api/v1/baby/bootstrap", headers={"X-Test-Owner": "caregiver"})
    assert resp.status_code == 200, resp.text

    async with baby_api.sessions() as db:
        family = BabySpace(id=uuid4(), kind="family", generation=2, created_by="owner")
        db.add(family)
        await db.flush()
        db.add_all(
            [
                BabySpaceMember(space_id=family.id, app_user_id="owner", role="parent", access_version=1),
                BabySpaceMember(space_id=family.id, app_user_id="other", role="parent", access_version=1),
                BabySpaceMember(space_id=family.id, app_user_id="caregiver", role="caregiver", access_version=1),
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
            creation_hash="h_changes_child",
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
            creation_hash="h_changes_arrival_a",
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
            creation_hash="h_changes_arrival_b",
        )
        await touch(arrival_a, family_write.target)
        await touch(arrival_b, family_write.target)
        await db.commit()

    async with baby_api.sessions() as db:
        owner_member = await db.get(BabyMembership, "owner")
        personal_write = await access_for(
            db, "owner", client="3", space_id=owner_member.personal_space_id, write=True
        )
        check_a = BabyRecord(
            id=uuid4(),
            app_user_id="owner",
            space_id=personal_write.target.id,
            generation=personal_write.target.generation,
            kind="journal",
            title="Private check A",
            body="",
            child_id=None,
            occurred_at=NOW,
            data={"birth_step": "check", "check": {"dilation_cm": 5}, "just_me": True},
            creation_hash="h_changes_check_a",
        )
        plain_note = BabyRecord(
            id=uuid4(),
            app_user_id="owner",
            space_id=personal_write.target.id,
            generation=personal_write.target.generation,
            kind="journal",
            title="Ordinary personal note",
            body="",
            child_id=None,
            occurred_at=NOW,
            data={"just_me": True},
            creation_hash="h_changes_plain_note",
        )
        deleted_check = BabyRecord(
            id=uuid4(),
            app_user_id="owner",
            space_id=personal_write.target.id,
            generation=personal_write.target.generation,
            kind="journal",
            title="Deleted private check",
            body="",
            child_id=None,
            occurred_at=NOW,
            deleted_at=NOW,
            data={"birth_step": "check", "just_me": True},
            creation_hash="h_changes_deleted_check",
        )
        await touch(check_a, personal_write.target)
        await touch(plain_note, personal_write.target)
        await touch(deleted_check, personal_write.target)
        await db.flush()
        if with_074:
            for row in (check_a, deleted_check):
                await upsert_labor_association(
                    db,
                    record_id=row.id,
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
        personal_space_id = personal_write.target.id

    return SimpleNamespace(
        personal_space_id=personal_space_id,
        family_id=family.id,
        child_id=child.id,
        arrival_a_id=arrival_a.id,
        arrival_b_id=arrival_b.id,
        check_a_id=check_a.id,
        plain_note_id=plain_note.id,
        deleted_check_id=deleted_check.id,
    )


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_changes_pre_074_omits_labor_association_and_preserves_shape(baby_api):
    async with baby_api.sessions() as db:
        assert await labor_storage_available(db) is False

    seeded = await _seed_family_and_checks(baby_api, with_074=False)

    capable = await _fetch_changes(baby_api, actor="owner", labor=True)
    legacy = await _fetch_changes(baby_api, actor="owner", labor=False)

    assert capable == legacy
    personal_items = _by_id(_space_page(capable, seeded.personal_space_id))
    assert str(seeded.check_a_id) in personal_items
    assert personal_items[str(seeded.check_a_id)]["child_id"] is None
    assert all(
        LABOR_ASSOCIATION_FIELD not in item
        for space in capable["spaces"]
        for item in space["items"]
    )


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_changes_with_074_author_projection_partner_and_caregiver_exclusion(baby_api):
    async with baby_api.engine.begin() as conn:
        await conn.run_sync(
            lambda sync_conn: BabyLaborAssociation.metadata.create_all(sync_conn, tables=list(LABOR_TABLES))
        )

    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)

        # Capable author gets top-level labor_association only on live personal private check.
        author_page = await _fetch_changes(baby_api, actor="owner", labor=True)
        personal_items = _by_id(_space_page(author_page, seeded.personal_space_id))
        check_item = personal_items[str(seeded.check_a_id)]
        assert check_item[LABOR_ASSOCIATION_FIELD] == {
            "child_id": str(seeded.child_id),
            "child_space_id": str(seeded.family_id),
            "child_generation": 2,
            "access_version": 1,
            "revision": 1,
            "visit_id": str(seeded.arrival_a_id),
            "phase": "delivery",
            "time_precision": "exact",
        }
        assert check_item["child_id"] is None
        assert LABOR_ASSOCIATION_FIELD not in check_item["data"]
        assert LABOR_ASSOCIATION_FIELD not in personal_items[str(seeded.plain_note_id)]
        assert personal_items[str(seeded.deleted_check_id)]["removed"] is True
        assert LABOR_ASSOCIATION_FIELD not in personal_items[str(seeded.deleted_check_id)]

        family_items = _by_id(_space_page(author_page, seeded.family_id))
        assert str(seeded.arrival_a_id) in family_items
        assert all(LABOR_ASSOCIATION_FIELD not in item for item in family_items.values())

        # Legacy client (no X-Baby-Labor) preserves identical cursors and omits labor_association.
        legacy_page = await _fetch_changes(baby_api, actor="owner", labor=False)
        assert legacy_page["cursor"] == author_page["cursor"]
        assert all(
            LABOR_ASSOCIATION_FIELD not in item
            for space in legacy_page["spaces"]
            for item in space["items"]
        )

        # Partner sees shared family rows only — never author's private check or any labor_association.
        partner_page = await _fetch_changes(baby_api, actor="other", labor=True)
        partner_items = [item for space in partner_page["spaces"] for item in space["items"]]
        assert str(seeded.check_a_id) not in {item["id"] for item in partner_items}
        assert str(seeded.arrival_a_id) in {item["id"] for item in partner_items}
        assert all(LABOR_ASSOCIATION_FIELD not in item for item in partner_items)

        # Caregiver sees neither author's private check nor any labor_association.
        caregiver_page = await _fetch_changes(baby_api, actor="caregiver", labor=True)
        caregiver_items = [item for space in caregiver_page["spaces"] for item in space["items"]]
        assert str(seeded.check_a_id) not in {item["id"] for item in caregiver_items}
        assert all(LABOR_ASSOCIATION_FIELD not in item for item in caregiver_items)
    finally:
        async with baby_api.engine.begin() as conn:
            await conn.run_sync(
                lambda sync_conn: BabyLaborAssociation.metadata.drop_all(
                    sync_conn, tables=list(reversed(LABOR_TABLES))
                )
            )


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_changes_with_074_missing_arrival_and_grant_changes(baby_api):
    async with baby_api.engine.begin() as conn:
        await conn.run_sync(
            lambda sync_conn: BabyLaborAssociation.metadata.create_all(sync_conn, tables=list(LABOR_TABLES))
        )

    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)

        # Soft-deleting arrival_a clears visit_id to None without guessing arrival_b.
        async with baby_api.sessions() as db:
            await db.execute(
                update(BabyRecord).where(BabyRecord.id == seeded.arrival_a_id).values(deleted_at=NOW)
            )
            await db.commit()

        after_delete = await _fetch_changes(baby_api, actor="owner", labor=True)
        check_item = _by_id(_space_page(after_delete, seeded.personal_space_id))[str(seeded.check_a_id)]
        assert check_item[LABOR_ASSOCIATION_FIELD]["visit_id"] is None
        assert check_item[LABOR_ASSOCIATION_FIELD]["child_id"] == str(seeded.child_id)

        # Bumping owner's family access_version updates labor_association.access_version
        # while a stale family access_version resets only the family page cleanly.
        async with baby_api.sessions() as db:
            await db.execute(
                update(BabySpaceMember)
                .where(BabySpaceMember.space_id == seeded.family_id, BabySpaceMember.app_user_id == "owner")
                .values(access_version=2)
            )
            await db.commit()

        after_bump = await _fetch_changes(
            baby_api,
            actor="owner",
            labor=True,
            versions={str(seeded.family_id): 1},
        )
        assert _space_page(after_bump, seeded.family_id)["reset"] is True
        bumped_check = _by_id(_space_page(after_bump, seeded.personal_space_id))[str(seeded.check_a_id)]
        assert bumped_check[LABOR_ASSOCIATION_FIELD]["access_version"] == 2

        # Demoting owner to caregiver removes labor_association while keeping the personal record.
        async with baby_api.sessions() as db:
            await db.execute(
                update(BabySpaceMember)
                .where(BabySpaceMember.space_id == seeded.family_id, BabySpaceMember.app_user_id == "owner")
                .values(role="caregiver", access_version=3)
            )
            await db.commit()

        after_demotion = await _fetch_changes(baby_api, actor="owner", labor=True)
        demoted_check = _by_id(_space_page(after_demotion, seeded.personal_space_id))[str(seeded.check_a_id)]
        assert LABOR_ASSOCIATION_FIELD not in demoted_check

        # Revoking owner from the family space removes the family space and omits labor_association.
        async with baby_api.sessions() as db:
            await db.execute(
                update(BabySpaceMember)
                .where(BabySpaceMember.space_id == seeded.family_id, BabySpaceMember.app_user_id == "owner")
                .values(status="removed", access_version=4)
            )
            await db.commit()

        after_revoke = await _fetch_changes(
            baby_api,
            actor="owner",
            labor=True,
            cursors={str(seeded.family_id): 1},
        )
        assert str(seeded.family_id) in after_revoke["removed_space_ids"]
        revoked_check = _by_id(_space_page(after_revoke, seeded.personal_space_id))[str(seeded.check_a_id)]
        assert LABOR_ASSOCIATION_FIELD not in revoked_check
    finally:
        async with baby_api.engine.begin() as conn:
            await conn.run_sync(
                lambda sync_conn: BabyLaborAssociation.metadata.drop_all(
                    sync_conn, tables=list(reversed(LABOR_TABLES))
                )
            )


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
async def test_db_changes_with_074_paging_across_personal_pages(baby_api):
    async with baby_api.engine.begin() as conn:
        await conn.run_sync(
            lambda sync_conn: BabyLaborAssociation.metadata.create_all(sync_conn, tables=list(LABOR_TABLES))
        )

    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=True)
        async with baby_api.sessions() as db:
            personal_write = await access_for(
                db, "owner", client="3", space_id=seeded.personal_space_id, write=True
            )
            check_b = BabyRecord(
                id=uuid4(),
                app_user_id="owner",
                space_id=personal_write.target.id,
                generation=personal_write.target.generation,
                kind="journal",
                title="Private check B",
                body="",
                child_id=None,
                occurred_at=NOW,
                data={"birth_step": "check", "check": {"dilation_cm": 6}, "just_me": True},
                creation_hash="h_changes_check_b",
            )
            check_c = BabyRecord(
                id=uuid4(),
                app_user_id="owner",
                space_id=personal_write.target.id,
                generation=personal_write.target.generation,
                kind="journal",
                title="Private check C",
                body="",
                child_id=None,
                occurred_at=NOW,
                data={"birth_step": "water", "just_me": True},
                creation_hash="h_changes_check_c",
            )
            await touch(check_b, personal_write.target)
            await touch(check_c, personal_write.target)
            await db.flush()
            await upsert_labor_association(
                db,
                record_id=check_b.id,
                app_user_id="owner",
                personal_space_id=personal_write.target.id,
                personal_generation=personal_write.target.generation,
                child_id=seeded.child_id,
                child_space_id=seeded.family_id,
                child_generation=2,
                visit_id=seeded.arrival_b_id,
                phase="delivery",
                time_precision="approximate",
                expected_lifecycle_id=None,
                expected_revision=None,
            )
            await upsert_labor_association(
                db,
                record_id=check_c.id,
                app_user_id="owner",
                personal_space_id=personal_write.target.id,
                personal_generation=personal_write.target.generation,
                child_id=seeded.child_id,
                child_space_id=seeded.family_id,
                child_generation=2,
                visit_id=None,
                phase="delivery",
                time_precision="exact",
                expected_lifecycle_id=None,
                expected_revision=None,
            )
            await db.commit()

        cursors: dict = {}
        seen_personal: list[dict] = []
        seen_family: list[dict] = []
        page_count = 0
        for _ in range(10):
            page = await _fetch_changes(baby_api, actor="owner", labor=True, cursors=cursors, limit=2)
            page_count += 1
            seen_personal.extend(_space_page(page, seeded.personal_space_id)["items"])
            seen_family.extend(_space_page(page, seeded.family_id)["items"])
            cursors = page["cursor"]
            if not page["has_more"]:
                break

        assert page_count >= 3
        assert [item["seq"] for item in seen_personal] == sorted({item["seq"] for item in seen_personal})
        personal_by_id = {item["id"]: item for item in seen_personal}
        assert len(personal_by_id) == len(seen_personal)
        assert personal_by_id[str(seeded.check_a_id)][LABOR_ASSOCIATION_FIELD]["visit_id"] == str(seeded.arrival_a_id)
        assert personal_by_id[str(check_b.id)][LABOR_ASSOCIATION_FIELD]["visit_id"] == str(seeded.arrival_b_id)
        assert personal_by_id[str(check_b.id)][LABOR_ASSOCIATION_FIELD]["time_precision"] == "approximate"
        assert personal_by_id[str(check_c.id)][LABOR_ASSOCIATION_FIELD]["visit_id"] is None
        assert LABOR_ASSOCIATION_FIELD not in personal_by_id[str(seeded.plain_note_id)]
        assert personal_by_id[str(seeded.deleted_check_id)]["removed"] is True
        assert LABOR_ASSOCIATION_FIELD not in personal_by_id[str(seeded.deleted_check_id)]
        assert all(LABOR_ASSOCIATION_FIELD not in item for item in seen_family)

        # Follow-up poll at final cursor returns empty pages cleanly.
        tail = await _fetch_changes(baby_api, actor="owner", labor=True, cursors=cursors, limit=2)
        assert tail["has_more"] is False
        assert all(space["items"] == [] for space in tail["spaces"])
    finally:
        async with baby_api.engine.begin() as conn:
            await conn.run_sync(
                lambda sync_conn: BabyLaborAssociation.metadata.drop_all(
                    sync_conn, tables=list(reversed(LABOR_TABLES))
                )
            )


@pytest.mark.asyncio
@pytest.mark.parametrize("family_role", ["parent", "caregiver"])
@pytest.mark.parametrize("headers", [LABOR_HEADERS, LEGACY_HEADERS])
async def test_unit_changes_mixed_page_checks_labor_links_against_current_parent_grants(
    monkeypatch, family_role, headers
):
    personal = _space(kind="personal", created_by="parent_a", change_seq=4, generation=1)
    family = _space(kind="family", created_by="parent_b", change_seq=0, generation=1)
    access = _access(
        actor="parent_a",
        personal_space=personal,
        grants=(_grant(personal), _grant(family, role=family_role, access_version=2)),
    )
    child_id, visit_id = uuid4(), uuid4()
    linked = {"own_event_id": str(visit_id), "just_me": True}
    labor_checks = [
        _record(app_user_id="parent_a", space_id=personal.id, change_seq=seq, child_id=child_id,
                data={"birth_step": "check", **linked})
        for seq in (1, 3)
    ]
    ordinary = _record(app_user_id="parent_a", space_id=personal.id, change_seq=2, child_id=child_id, data=linked)
    unlinked_check = _record(app_user_id="parent_a", space_id=personal.id, change_seq=4)
    db = _FakeChangesDB(records=[*labor_checks, ordinary, unlinked_check], associations=[])

    async def caregiver_journal_children(_db, rows, _access):
        # #1027: ordinary Journal reads still allow caregiver family access.
        return {row.child_id for row in rows if row.child_id}

    async def caregiver_visit_links(_db, rows, _access):
        return {row.id for row in rows if row.data.get("own_event_id")}

    parent_calls = []

    def parent_only(rows, link_access, value):
        parent_calls.append(([row.id for row in rows], {grant.role for grant in link_access.spaces}))
        return {value(row) for row in rows} if family.id in {grant.id for grant in link_access.spaces} else set()

    async def parent_children(_db, rows, link_access):
        return parent_only(rows, link_access, lambda row: row.child_id)

    async def parent_visits(_db, rows, link_access):
        return parent_only(rows, link_access, lambda row: row.id)

    _patch_non_labor_helpers(monkeypatch)
    monkeypatch.setattr(changes_mod, "readable_journal_children", caregiver_journal_children)
    monkeypatch.setattr(changes_mod, "readable_visit_events", caregiver_visit_links)
    monkeypatch.setattr(labor_projection_mod, "readable_journal_children", parent_children)
    monkeypatch.setattr(labor_projection_mod, "readable_visit_events", parent_visits)

    result = await changes_mod.changes(
        db, access, cursor="{}", access_version="{}", limit=100, request=_request(headers)
    )
    items = _by_id(_space_page(result, personal.id))

    capable = headers is LABOR_HEADERS
    keeps_labor_links = family_role == "parent" or not capable
    for check in labor_checks:
        assert items[str(check.id)]["child_id"] == (child_id if keeps_labor_links else None)
        assert ("own_event_id" in items[str(check.id)]["data"]) is keeps_labor_links
        assert check.data["own_event_id"] == str(visit_id)
    assert items[str(ordinary.id)]["child_id"] == child_id
    assert items[str(ordinary.id)]["data"]["own_event_id"] == str(visit_id)
    assert items[str(unlinked_check.id)]["child_id"] is None
    # One batched check per read for every labor original on the page, never per row.
    expected = [labor_checks[0].id, labor_checks[1].id, unlinked_check.id]
    assert parent_calls == ([(expected, {"parent"})] * 2 if capable else [])


@pytest.mark.asyncio
@pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
@pytest.mark.parametrize("with_074", [False, True])
async def test_db_labor_links_follow_parent_grants_on_changes_and_record_reads(baby_api, with_074):
    if with_074:
        async with baby_api.engine.begin() as conn:
            await conn.run_sync(
                lambda sync_conn: BabyLaborAssociation.metadata.create_all(sync_conn, tables=list(LABOR_TABLES))
            )
    try:
        seeded = await _seed_family_and_checks(baby_api, with_074=with_074)
        async with baby_api.sessions() as db:
            family_write = await access_for(db, "owner", client="3", space_id=seeded.family_id, write=True)
            appointment = BabyRecord(
                id=uuid4(), app_user_id="other", space_id=seeded.family_id, generation=2, kind="event",
                child_id=seeded.child_id, title="Synthetic appointment", body="", occurred_at=NOW, data={},
                creation_hash="h_links_event",
            )
            await touch(appointment, family_write.target)
            personal_write = await access_for(
                db, "owner", client="3", space_id=seeded.personal_space_id, write=True
            )
            links = {"own_event_id": str(appointment.id)}
            legacy_check = BabyRecord(
                id=uuid4(), app_user_id="owner", space_id=seeded.personal_space_id,
                generation=personal_write.target.generation, kind="journal", title="Legacy check",
                body="Keep this note", child_id=seeded.child_id, occurred_at=NOW,
                data={"birth_step": "check", **links}, creation_hash="h_links_legacy_check",
            )
            ordinary = BabyRecord(
                id=uuid4(), app_user_id="owner", space_id=seeded.personal_space_id,
                generation=personal_write.target.generation, kind="journal", title="Visit note",
                body="", child_id=seeded.child_id, occurred_at=NOW, data=dict(links),
                creation_hash="h_links_ordinary",
            )
            await touch(legacy_check, personal_write.target)
            await touch(ordinary, personal_write.target)
            await db.commit()
        child_id, event_id = str(seeded.child_id), str(appointment.id)
        ids = (str(legacy_check.id), str(ordinary.id))

        def links_of(item):
            return item["child_id"], item["data"].get("own_event_id")

        async def changes_links(*, labor, limit=100):
            cursors, found = {}, {}
            for _ in range(20):
                page = await _fetch_changes(baby_api, labor=labor, cursors=cursors, limit=limit)
                for item in _space_page(page, seeded.personal_space_id)["items"]:
                    if item["id"] in ids:
                        found[item["id"]] = links_of(item)
                cursors = page["cursor"]
                if not page["has_more"]:
                    return found
            raise AssertionError("changes did not finish paging")

        async def record_links(*, labor):
            found = {}
            for record_id in ids:
                response = await baby_api.client.get(
                    f"/api/v1/baby/records/{record_id}",
                    headers=LABOR_HEADERS if labor else LEGACY_HEADERS,
                )
                assert response.status_code == 200, response.text
                found[record_id] = links_of(response.json())
            return found

        async def assert_links(*, labor, check, note):
            expected = {ids[0]: check, ids[1]: note}
            assert await changes_links(labor=labor) == expected
            assert await changes_links(labor=labor, limit=1) == expected
            assert await record_links(labor=labor) == expected

        async def set_owner(**values):
            async with baby_api.sessions() as db:
                await db.execute(
                    update(BabySpaceMember)
                    .where(BabySpaceMember.space_id == seeded.family_id, BabySpaceMember.app_user_id == "owner")
                    .values(**values)
                )
                await db.commit()

        linked, unlinked = (child_id, event_id), (None, None)
        for labor in (True, False):
            await assert_links(labor=labor, check=linked, note=linked)

        # A demoted author keeps her check, but its legacy links need a current parent grant.
        # Ordinary Journal and older readers keep the caregiver links #1027 allows.
        await set_owner(role="caregiver", access_version=2)
        await assert_links(labor=True, check=unlinked, note=linked)
        await assert_links(labor=False, check=linked, note=linked)

        await set_owner(status="removed", access_version=3)
        for labor in (True, False):
            await assert_links(labor=labor, check=unlinked, note=unlinked)

        await set_owner(status="active", role="parent", access_version=4)
        for labor in (True, False):
            await assert_links(labor=labor, check=linked, note=linked)
    finally:
        if with_074:
            async with baby_api.engine.begin() as conn:
                await conn.run_sync(
                    lambda sync_conn: BabyLaborAssociation.metadata.drop_all(
                        sync_conn, tables=list(reversed(LABOR_TABLES))
                    )
                )
