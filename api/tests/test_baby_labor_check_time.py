"""Synthetic PostgreSQL tests for the author-only batched read of a private Check's saved time (#1114)."""

from __future__ import annotations

from contextlib import contextmanager
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from sqlalchemy import event, select, update

from app.domains.baby.access import access_for, touch
from app.domains.baby.labor_check_time import resolve_labor_check_times
from app.domains.baby.labor_storage import (
    BabyLaborAssociation,
    BabyLaborRevision,
    append_labor_revision,
    clear_visit_anchor,
    detach_space_associations,
)
from app.domains.baby.models import BabyRecord, BabySpaceMember
from tests import test_baby_integration as shared
from tests import test_baby_labor_check_create as checks

pytestmark = pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")
baby_api = shared.baby_api
LABOR_HEADERS = {"X-Baby-Client": "3", "X-Baby-Labor": "1"}


@contextmanager
def statements(baby_api):
    """Every SQL statement the block sends, with its parameters."""
    sent = []

    def record(_conn, _cursor, statement, parameters, *_args):
        sent.append((statement, parameters))

    event.listen(baby_api.engine.sync_engine, "before_cursor_execute", record)
    try:
        yield sent
    finally:
        event.remove(baby_api.engine.sync_engine, "before_cursor_execute", record)


async def _check(baby_api, family_id, child_id, *, zone="Pacific/Guam", precision="approximate", **kwargs):
    submitted = checks.check_request(uuid4(), child_id, family_id, time_precision=precision, **kwargs)
    submitted["event_timezone"] = zone
    return (await checks._committed(baby_api, family_id, submitted)).original.id


async def _times(baby_api, record_ids, *, actor="owner", headers=LABOR_HEADERS, client="3"):
    async with baby_api.sessions() as db:
        access = await access_for(db, actor, client=client)
        rows = list(await db.scalars(select(BabyRecord).where(BabyRecord.id.in_(record_ids))))
        return {key: value.to_dict() for key, value in
                (await resolve_labor_check_times(db, rows, access, headers=headers)).items()}


async def _bump_record(baby_api, record_id, **values):
    async with baby_api.sessions() as db:
        await db.execute(update(BabyRecord).where(BabyRecord.id == record_id)
                         .values(revision=BabyRecord.revision + 1, **values))
        await db.commit()


async def _append(baby_api, record_id, *, lifecycle_id=None, revision=2, **changes):
    """Write a later immutable revision through the storage helper, so its digest stays valid."""
    async with baby_api.sessions() as db:
        latest = await db.scalar(select(BabyLaborRevision).where(BabyLaborRevision.record_id == record_id)
                                 .order_by(BabyLaborRevision.revision.desc()).limit(1))
        snapshot = {key: value for key, value in {**latest.snapshot, **changes}.items() if value is not None}
        await append_labor_revision(
            db, record_id=record_id, app_user_id=latest.app_user_id, actor_user_id=latest.actor_user_id,
            space_id=latest.space_id, generation=latest.generation, lifecycle_id=lifecycle_id or latest.lifecycle_id,
            revision=revision, operation_id=str(uuid4()), snapshot=snapshot)
        await db.commit()


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_guam_midnight_and_same_offset_zones_keep_their_own_names(baby_api):
    family_id, child_id, arrival_id = await checks._family(baby_api)
    # Both 14:30 UTC on Dec 13: just after midnight on Dec 14 in two different +10:00 zones.
    guam = await _check(baby_api, family_id, child_id, visit_id=arrival_id)
    brisbane = await _check(baby_api, family_id, child_id, zone="Australia/Brisbane", precision="exact")

    times = await _times(baby_api, [guam, brisbane])
    assert times == {
        guam: {"event_timezone": "Pacific/Guam", "occurred_at": "2026-12-14T00:30:00+10:00",
               "time_precision": "approximate"},
        brisbane: {"event_timezone": "Australia/Brisbane", "occurred_at": "2026-12-14T00:30:00+10:00",
                   "time_precision": "exact"},
    }
    # Zone, local time and precision only: no child, visit, family space or content.
    assert all(str(value) not in repr(times) for value in (child_id, family_id, arrival_id, "Synthetic"))

    # One revision query for any batch size, with one array parameter rather than one bind per record.
    async with baby_api.sessions() as db:
        access = await access_for(db, "owner", client="3")
        rows = list(await db.scalars(select(BabyRecord).where(BabyRecord.id.in_([guam, brisbane]))))
        with statements(baby_api) as sent:
            assert set(await resolve_labor_check_times(
                db, rows, access, headers=LABOR_HEADERS, storage_available=True)) == {guam, brisbane}
    [(_, parameters)] = sent
    assert [value for value in parameters if isinstance(value, list)] == [sorted([guam, brisbane])]
    assert len(parameters) == 2


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_time_and_precision_survive_detach_demotion_and_link_only_bumps(baby_api):
    family_id, child_id, arrival_id = await checks._family(baby_api)
    record_id = await _check(baby_api, family_id, child_id, visit_id=arrival_id)
    expected = await _times(baby_api, [record_id])
    assert expected[record_id]["time_precision"] == "approximate"

    # The anchor disappears and the record revision moves for the link alone: the time is unchanged.
    async with baby_api.sessions() as db:
        assert await clear_visit_anchor(db, visit_id=arrival_id) == 1
        await db.commit()
    await _bump_record(baby_api, record_id)
    assert await _times(baby_api, [record_id]) == expected

    # Demotion, then losing the family link entirely, keeps the personal time and its precision.
    async with baby_api.sessions() as db:
        await db.execute(update(BabySpaceMember).where(
            BabySpaceMember.space_id == family_id, BabySpaceMember.app_user_id == "owner",
        ).values(role="caregiver", access_version=BabySpaceMember.access_version + 1))
        await db.commit()
    assert await _times(baby_api, [record_id]) == expected
    async with baby_api.sessions() as db:
        assert await detach_space_associations(db, app_user_id="owner", child_space_id=family_id) == 1
        await db.commit()
        assert await db.get(BabyLaborAssociation, record_id) is None
    assert await _times(baby_api, [record_id]) == expected


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_changed_stale_and_ambiguous_history_fails_closed(baby_api):
    family_id, child_id, _ = await checks._family(baby_api)
    moved, ahead, twin, other_life, gone, tampered, malformed = [
        await _check(baby_api, family_id, child_id) for _ in range(7)]
    kept = await _check(baby_api, family_id, child_id)

    # The record's instant changed without a matching revision.
    await _bump_record(baby_api, moved, occurred_at=datetime(2026, 12, 13, 15, 30, tzinfo=UTC))
    # A revision newer than the record.
    await _append(baby_api, ahead)
    # Two lifecycles at the same top revision.
    await _bump_record(baby_api, twin)
    await _append(baby_api, twin)
    await _append(baby_api, twin, lifecycle_id=uuid4())
    # The top revision is from a lifecycle the surviving association does not hold.
    await _bump_record(baby_api, other_life)
    await _append(baby_api, other_life, lifecycle_id=uuid4())
    async with baby_api.sessions() as db:
        await db.execute(BabyLaborRevision.__table__.delete().where(BabyLaborRevision.record_id == gone))
        await db.execute(update(BabyLaborRevision).where(BabyLaborRevision.record_id == malformed)
                         .values(content_digest="é" * 64))
        # Immutable history edited in place no longer matches its digest.
        await db.execute(update(BabyLaborRevision).where(BabyLaborRevision.record_id == tampered)
                         .values(snapshot=BabyLaborRevision.snapshot.op("||")({"event_timezone": "Asia/Tokyo"})))
        await db.commit()

    assert set(await _times(baby_api, [moved, ahead, twin, other_life, gone, tampered, malformed, kept])) == {kept}


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.parametrize("changes", [
    # An unchanged later revision still projects.
    {},
    {"event_timezone": None},
    {"event_timezone": "localtime"},
    {"event_timezone": "posix/Pacific/Guam"},
    {"event_timezone": "Pacific/Nowhere"},
    {"event_timezone": "+10:00"},
    # Guam is never +09:00, and a naive or unparsable time names no instant.
    {"occurred_at": "2026-12-13T23:30:00+09:00"},
    {"occurred_at": "2026-12-14T00:30:00"},
    {"occurred_at": "Dec 14"},
    {"occurred_at": None},
    {"time_precision": "range"},
    {"time_precision": "unknown"},
    {"time_precision": None},
    {"time_precision": ["exact"]},
    {"time_precision": {"value": "exact"}},
    {"kind": "note"},
    {"data": {"birth_step": "water"}},
])
@pytest.mark.asyncio
async def test_malformed_saved_time_fails_closed(baby_api, changes):
    family_id, child_id, _ = await checks._family(baby_api)
    record_id = await _check(baby_api, family_id, child_id)
    await _bump_record(baby_api, record_id)
    control = await _check(baby_api, family_id, child_id, precision="exact")
    expected = await _times(baby_api, [record_id, control])
    assert set(expected) == {record_id, control}
    await _append(baby_api, record_id, **changes)
    if changes:
        del expected[record_id]
    assert await _times(baby_api, [record_id, control]) == expected


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_legacy_partner_caregiver_and_deleted_reads_get_nothing(baby_api):
    family_id, child_id, _ = await checks._family(baby_api)
    record_id = await _check(baby_api, family_id, child_id)
    assert set(await _times(baby_api, [record_id])) == {record_id}

    # Without the labor capability nothing is projected or queried.
    async with baby_api.sessions() as db:
        access = await access_for(db, "owner", client="3")
        rows = list(await db.scalars(select(BabyRecord).where(BabyRecord.id == record_id)))
        for headers in (None, {"X-Baby-Client": "3"}, {"X-Baby-Client": "3", "X-Baby-Labor": "2"}):
            with statements(baby_api) as sent:
                assert await resolve_labor_check_times(db, rows, access, headers=headers) == {}
            assert sent == []
    assert await _times(baby_api, [record_id], client="2") == {}
    # The partner, as parent and then as caregiver, never gets the author's time.
    assert await _times(baby_api, [record_id], actor="other") == {}
    async with baby_api.sessions() as db:
        await db.execute(update(BabySpaceMember).where(
            BabySpaceMember.space_id == family_id, BabySpaceMember.app_user_id == "other",
        ).values(role="caregiver", access_version=BabySpaceMember.access_version + 1))
        await db.commit()
    assert await _times(baby_api, [record_id], actor="other") == {}
    # A deleted original projects nothing.
    async with baby_api.sessions() as db:
        await db.execute(update(BabyRecord).where(BabyRecord.id == record_id).values(deleted_at=datetime.now(UTC)))
        await db.commit()
    assert await _times(baby_api, [record_id]) == {}


@pytest.mark.parametrize("baby_api", [73], indirect=True)
@pytest.mark.asyncio
async def test_before_migration_074_no_labor_table_is_read(baby_api):
    baby_api.settings.baby_family_enabled = True
    async with baby_api.sessions() as db:
        personal = (await access_for(db, "owner", client="2", write=True)).target
        row = BabyRecord(
            id=uuid4(), app_user_id="owner", space_id=personal.id, generation=personal.generation, kind="journal",
            title="Check", body="", occurred_at=datetime(2026, 12, 13, 14, 30, tzinfo=UTC),
            creation_hash=f"check-time-{uuid4()}", data={"birth_step": "check", "check": {}, "just_me": True})
        await touch(row, personal)
        await db.commit()
    async with baby_api.sessions() as db:
        access = await access_for(db, "owner", client="3")
        with statements(baby_api) as sent:
            assert await resolve_labor_check_times(db, [row], access, headers=LABOR_HEADERS) == {}
    assert sent and all("to_regclass" in statement for statement, _ in sent)


# The capable reads that carry the saved time (#1114): list, one record, changes and labor link refresh.
ROUTE_HEADERS = {**LABOR_HEADERS, "X-Baby-Generation": "1"}
ORDINARY_HEADERS = {"X-Baby-Client": "3", "X-Baby-Generation": "1"}
GUAM = {"event_timezone": "Pacific/Guam", "occurred_at": "2026-12-14T00:30:00+10:00",
        "time_precision": "approximate"}
BRISBANE = {"event_timezone": "Australia/Brisbane", "occurred_at": "2026-12-14T00:30:00+10:00",
            "time_precision": "exact"}


def _without(item, *fields):
    return {key: value for key, value in item.items() if key not in fields}


async def _route_reads(baby_api, record_ids, headers, *, owner="owner"):
    """Each route's projection of ``record_ids``, keyed by route then record ID."""
    who = {**headers, "X-Test-Owner": owner}
    listed = await baby_api.client.get("/api/v1/baby/records", params={"limit": 100}, headers=who)
    assert listed.status_code == 200, listed.text
    reads = {"list": {item["id"]: item for item in listed.json()["items"] if item["id"] in map(str, record_ids)}}
    reads["record"] = {}
    for record_id in record_ids:
        one = await baby_api.client.get(f"/api/v1/baby/records/{record_id}", headers=who)
        if one.status_code == 200:
            reads["record"][str(record_id)] = one.json()
    if headers.get("X-Baby-Client") == "3":
        changed = await baby_api.client.get("/api/v1/baby/changes", headers=who)
        assert changed.status_code == 200, changed.text
        reads["changes"] = {item["id"]: item for space in changed.json()["spaces"] for item in space["items"]
                            if item["id"] in map(str, record_ids)}
    if headers.get("X-Baby-Labor") == "1":
        refreshed = await baby_api.client.post("/api/v1/baby/labor/links/refresh", headers=who,
                                               json={"record_ids": [str(value) for value in record_ids]})
        if refreshed.status_code == 200:
            reads["refresh"] = {item["id"]: item for item in refreshed.json()["records"]}
    return reads


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_capable_author_reads_saved_time_on_every_route_and_nothing_else_changes(baby_api):
    family_id, child_id, arrival_id = await checks._family(baby_api)
    guam = await _check(baby_api, family_id, child_id, visit_id=arrival_id)
    brisbane = await _check(baby_api, family_id, child_id, zone="Australia/Brisbane", precision="exact")
    expected = {str(guam): GUAM, str(brisbane): BRISBANE}

    capable = await _route_reads(baby_api, [guam, brisbane], ROUTE_HEADERS)
    assert set(capable) == {"list", "record", "changes", "refresh"}
    for route, items in capable.items():
        assert {key: item.get("labor_check_time") for key, item in items.items()} == expected, route
        # The association still holds the visit link; the time is separate and holds no identifier.
        if route != "list":
            assert items[str(guam)]["labor_association"]["visit_id"] == str(arrival_id), route
        assert all(str(value) not in repr(item["labor_check_time"]) for item in items.values()
                   for value in (child_id, family_id, arrival_id))
    # Other records on the same pages keep their shape.
    listed = await baby_api.client.get("/api/v1/baby/records", params={"limit": 100}, headers=ROUTE_HEADERS)
    assert all("labor_check_time" not in item for item in listed.json()["items"]
               if item["id"] not in expected)

    # Without the capability every existing read is exactly what it was, field for field.
    ordinary = await _route_reads(baby_api, [guam, brisbane], ORDINARY_HEADERS)
    assert set(ordinary) == {"list", "record", "changes"}
    for route, items in ordinary.items():
        assert items and all("labor_check_time" not in item for item in items.values()), route
        assert {key: _without(item, "labor_check_time", "labor_association")
                for key, item in capable[route].items()} == items, route
    legacy = await _route_reads(baby_api, [guam, brisbane], {"X-Baby-Client": "2", "X-Baby-Labor": "1",
                                                             "X-Baby-Generation": "1"})
    assert all("labor_check_time" not in item for items in legacy.values() for item in items.values())

    # The partner never reads the author's private checks, or their time, on any route.
    partner = await _route_reads(baby_api, [guam, brisbane], ROUTE_HEADERS, owner="other")
    assert partner["list"] == partner["record"] == partner["changes"] == {}
    assert partner.get("refresh", {}) == {}


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_saved_time_survives_link_loss_on_every_route(baby_api):
    family_id, child_id, arrival_id = await checks._family(baby_api)
    record_id = await _check(baby_api, family_id, child_id, visit_id=arrival_id)
    async with baby_api.sessions() as db:
        assert await clear_visit_anchor(db, visit_id=arrival_id) == 1
        assert await detach_space_associations(db, app_user_id="owner", child_space_id=family_id) == 1
        await db.commit()

    after = await _route_reads(baby_api, [record_id], ROUTE_HEADERS)
    assert set(after) == {"list", "record", "changes", "refresh"}
    for route, items in after.items():
        item = items[str(record_id)]
        assert item["labor_check_time"] == GUAM, route
        # Without the link no child, visit or association comes back with it.
        assert "labor_association" not in item and item["child_id"] is None, route
        assert "own_event_id" not in item["data"] and "event_id" not in item["data"], route


@pytest.mark.parametrize("baby_api", [76], indirect=True)
@pytest.mark.asyncio
async def test_batched_reads_issue_one_revision_query_per_route(baby_api):
    family_id, child_id, _ = await checks._family(baby_api)
    record_ids = [await _check(baby_api, family_id, child_id) for _ in range(5)]

    for route, call in (
        ("list", lambda: baby_api.client.get("/api/v1/baby/records", params={"limit": 100},
                                             headers=ROUTE_HEADERS)),
        ("changes", lambda: baby_api.client.get("/api/v1/baby/changes", headers=ROUTE_HEADERS)),
        ("refresh", lambda: baby_api.client.post("/api/v1/baby/labor/links/refresh", headers=ROUTE_HEADERS,
                                                 json={"record_ids": [str(value) for value in record_ids]})),
    ):
        with statements(baby_api) as sent:
            reply = await call()
        assert reply.status_code == 200, (route, reply.text)
        revision_reads = [statement for statement, _ in sent if "baby_labor_revisions" in statement]
        assert len(revision_reads) == 1, route
        body = reply.json()
        items = body.get("items") or body.get("records") or [
            item for space in body["spaces"] for item in space["items"]]
        assert {item["id"] for item in items if item.get("labor_check_time") == GUAM} == set(map(str, record_ids))


@pytest.mark.parametrize("baby_api", [73], indirect=True)
@pytest.mark.asyncio
async def test_routes_before_migration_074_read_no_labor_table_and_keep_their_shape(baby_api):
    baby_api.settings.baby_family_enabled = True
    async with baby_api.sessions() as db:
        personal = (await access_for(db, "owner", client="2", write=True)).target
        row = BabyRecord(
            id=uuid4(), app_user_id="owner", space_id=personal.id, generation=personal.generation, kind="journal",
            title="Check", body="", occurred_at=datetime(2026, 12, 13, 14, 30, tzinfo=UTC),
            creation_hash=f"check-time-{uuid4()}", data={"birth_step": "check", "check": {}, "just_me": True})
        await touch(row, personal)
        await db.commit()

    with statements(baby_api) as sent:
        capable = await _route_reads(baby_api, [row.id], ROUTE_HEADERS)
    assert not any("baby_labor_" in statement for statement, _ in sent)
    ordinary = await _route_reads(baby_api, [row.id], ORDINARY_HEADERS)
    # Refresh needs 074 and still refuses; every other read is unchanged.
    assert "refresh" not in capable
    assert {route: items for route, items in capable.items()} == ordinary
