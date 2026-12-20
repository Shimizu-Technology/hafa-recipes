"""Spit-up and vomit: their own entry, linked to the feed they followed, counted beside intake and never taken off it."""

import importlib
import json
from datetime import datetime
from types import SimpleNamespace
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import pytest
from pydantic import ValidationError
from sqlalchemy import select, text

from app.domains.baby import router as baby_router
from app.domains.baby.ask_tools import permissions_for
from app.domains.baby.chat import care_kinds, care_summary
from app.domains.baby.models import BabyRecord
from app.domains.baby.schemas import RecordCreate
from app.domains.baby.stats import custom_days, summarize
from app.domains.baby.trash import BabyTrash
from app.models.identity import AppUser
from tests import test_baby_ask_tools as ask
from tests import test_baby_family_recheck as recheck
from tests import test_baby_family_records as records
from tests import test_baby_integration as shared
from tests import test_baby_stats as stats

baby_api, shared_privacy_api, privacy_api, fam = recheck.baby_api, recheck.shared_privacy_api, recheck.privacy_api, recheck.fam
needs_database = recheck.pytestmark
migrated = pytest.mark.parametrize("baby_api", [79], indirect=True)
unmigrated = pytest.mark.parametrize("baby_api", [77], indirect=True)
migration = importlib.import_module("migrations.079_add_baby_spit_up_kind")
API = "/api/v1/baby"
GUAM = ZoneInfo("Pacific/Guam")
DATA = {"type": "spit_up", "size": "small"}
BOTTLE = {"method": "bottle", "amount": 90, "unit": "ml", "contents": "breast_milk"}
NONE = {"count": 0, "vomits": 0, "most": 0, "flagged": 0}


@pytest.fixture(autouse=True)
def current_settings(request, monkeypatch):
    """Caregiver revisions (077) on, as in production, for the tests with a database."""
    if "baby_api" in request.fixturenames:
        api = request.getfixturevalue("baby_api")
        api.settings.baby_viewer_revision_epoch = 1
        api.settings.baby_new_kinds_enabled = True
        monkeypatch.setattr("app.domains.baby.viewer_revisions.get_settings", lambda: api.settings)


def entry(data, **changes):
    return RecordCreate.model_validate({"kind": "spit_up", "title": "Spit-up", "occurred_at": "2026-12-19T08:00:00+10:00",
                                        "data": data, **changes})


def test_each_field_is_kept_and_what_is_unset_stays_off_the_wire():
    assert entry(DATA).data == DATA
    assert entry({**DATA, "feed_id": None, "bile": False, "blood": False, "attachment_ids": []}).data == DATA
    feed, photo = str(uuid4()), str(uuid4())
    full = {"type": "vomit", "size": "most", "feed_id": feed, "bile": True, "blood": True, "attachment_ids": [photo]}
    assert entry(full).data == full
    for size in ("small", "half", "most"):
        assert entry({**DATA, "size": size}).data["size"] == size


@pytest.mark.parametrize("bad", [
    {}, {"type": "spit_up"}, {"size": "small"}, {**DATA, "type": "reflux"}, {**DATA, "size": "all"}, {**DATA, "size": None},
    {**DATA, "bile": "yes"}, {**DATA, "bile": 1}, {**DATA, "blood": "true"}, {**DATA, "feed_id": "not-an-id"},
    {**DATA, "amount": 30}, {**DATA, "note": "milky"}, {**DATA, "attachment_ids": [str(uuid4()) for _ in range(21)]},
])
def test_anything_else_is_refused(bad):
    with pytest.raises(ValidationError):
        entry(bad)


def at(day, hour, minute=0):
    return datetime(2026, 11, day, hour, minute, tzinfo=GUAM)


def spat(moment, **data):
    return stats.row("spit_up", moment, **{**DATA, **data})


def test_stats_count_each_day_and_the_range_on_the_parents_calendar():
    rows = [
        spat(at(1, 23, 59), type="vomit", size="most", bile=True, blood=True),  # Last minute of Nov 1 in Guam, flagged once.
        spat(at(2, 0)),  # Midnight is Nov 2, though it's still Nov 1 in UTC.
        spat(at(2, 12), size="most"),
        spat(at(2, 13), blood=True),
        spat(at(3, 0)),  # After the range.
        spat(datetime(2026, 10, 31, 23, 59, tzinfo=GUAM)),  # Before it.
    ]
    result = summarize(rows, custom_days(at(1, 0).date(), at(2, 0).date(), GUAM, at(4, 20)), GUAM, checkup=True)
    assert [day["spit_ups"] for day in result["days"]] == [
        {"count": 1, "vomits": 1, "most": 1, "flagged": 1}, {"count": 3, "vomits": 0, "most": 1, "flagged": 1}]
    assert result["spit_ups"] == {"count": 4, "vomits": 1, "most": 2, "flagged": 2}


def test_a_spit_up_changes_no_other_number():
    span = custom_days(at(1, 0).date(), at(4, 0).date(), GUAM, at(4, 20))
    logged = stats.week_rows()
    plain = summarize(logged, span, GUAM, checkup=True)
    # Nov 3 has nothing else logged, so it mustn't start counting toward any average.
    beside = summarize([*logged, spat(at(1, 14, 10), size="most"), spat(at(3, 9), type="vomit")], span, GUAM, checkup=True)
    assert plain["spit_ups"] == NONE and all(day["spit_ups"] == NONE for day in plain["days"])
    assert beside["spit_ups"]["count"] == 2
    for result in (plain, beside):
        for part in (result, *result["days"]):
            part.pop("spit_ups")
    assert beside == plain


@pytest.mark.parametrize("question", ["How often did she spit up this week?", "Did she vomit?", "When did she last throw up?", "Has he been puking?", "Did she spit up?", "Did she throw up?", "She throws up after every feed, is that normal?"])
def test_ask_may_read_the_logs_for_a_spit_up_question(question):
    assert "logs" in permissions_for(question)


def test_ask_says_what_was_logged_in_words():
    assert care_kinds("how often did she spit up?") == ["spit_up"]
    row = SimpleNamespace(kind="spit_up", data={"type": "vomit", "size": "half", "bile": True, "blood": True})
    assert care_summary(row) == "Vomit · About half the feed · Green or yellow (bile) · Blood"
    row.data = DATA
    assert care_summary(row) == "Spit-up · A little"


async def born(c, headers, name="Juniper", **dates):
    made = await c.post(f"{API}/children", headers=headers, json={"name": name, **(dates or {"birth_date": "2026-10-11"})})
    assert made.status_code == 200, made.text
    return made.json()["id"]


async def save(c, headers, kind, child_id, data, **changes):
    response = await c.post(f"{API}/records", headers=headers, json=shared.payload(kind, child_id=child_id, data=data, **changes))
    assert response.status_code == 200, response.text
    return response.json()


async def edit(c, headers, record, **changes):
    return await c.patch(f"{API}/records/{record['id']}", headers=headers, json={"revision": record["revision"], **changes})


async def refused(c, headers, child_id, data, reason):
    response = await c.post(f"{API}/records", headers=headers, json=shared.payload("spit_up", child_id=child_id, data=data))
    assert response.status_code == 422, response.text
    assert response.json()["detail"] == reason


@needs_database
@migrated
async def test_it_needs_a_born_baby_and_a_feed_of_the_same_baby_in_the_same_space(fam):
    c, h = fam.c, fam.h
    juniper, twin = await born(c, h), await born(c, h, "Sage")
    waiting, undated = await born(c, h, "Later", due_date="2027-03-01"), await c.post(f"{API}/children", headers=h, json={"name": "Undated"})
    for child in (None, waiting, undated.json()["id"]):
        await refused(c, h, child, DATA, "Choose a baby who's been born")
    feed = await save(c, h, "feeding", juniper, BOTTLE)
    saved = await save(c, h, "spit_up", juniper, {**DATA, "feed_id": feed["id"]}, occurred_at="2026-10-20T12:30:00+10:00")
    assert saved["data"] == {**DATA, "feed_id": feed["id"]} and saved["occurred_at"].startswith("2026-10-20T")

    link = "Choose a feed of the same baby"
    mine = records.headers(fam.personal, generation=1)
    private = await save(c, mine, "feeding", await born(c, mine), BOTTLE)
    gone = await save(c, h, "feeding", juniper, BOTTLE)
    assert (await c.delete(f"{API}/records/{gone['id']}?revision=1", headers=h)).status_code == 204
    for wrong in ((await save(c, h, "feeding", twin, BOTTLE))["id"], (await save(c, h, "diaper", juniper, {"type": "wet"}))["id"],
                  private["id"], gone["id"], saved["id"], str(uuid4())):
        await refused(c, h, juniper, {**DATA, "feed_id": wrong}, link)
        response = await edit(c, h, saved, data={**DATA, "feed_id": wrong})
        assert response.status_code == 422 and response.json()["detail"] == link
    response = await c.post(f"{API}/records", headers=h, json=shared.payload("spit_up", child_id=juniper, data={**DATA, "ml": 5}))
    assert response.status_code == 422
    assert (await edit(c, h, saved, child_id=None)).status_code == 422


@needs_database
@migrated
async def test_a_deleted_feed_leaves_it_whole_and_a_change_of_baby_drops_the_link(fam):
    c, h = fam.c, fam.h
    juniper, twin = await born(c, h), await born(c, h, "Sage")
    feed = await save(c, h, "feeding", juniper, BOTTLE)
    spit = await save(c, h, "spit_up", juniper, {**DATA, "feed_id": feed["id"]})
    assert (await c.delete(f"{API}/records/{feed['id']}?revision=1", headers=h)).status_code == 204
    kept = (await c.get(f"{API}/records/{spit['id']}", headers=h)).json()
    assert kept["data"]["feed_id"] == feed["id"] and kept["revision"] == 1
    # Sent back as read, it still saves. Left out, it's cleared.
    changed = await edit(c, h, kept, data={**kept["data"], "size": "half"}, body="Milky")
    assert changed.status_code == 200 and changed.json()["data"]["feed_id"] == feed["id"], changed.text
    cleared = await edit(c, h, changed.json(), data=DATA)
    assert cleared.status_code == 200 and cleared.json()["data"] == DATA

    feed = await save(c, h, "feeding", juniper, BOTTLE)
    first, second = [await save(c, h, "spit_up", juniper, {**DATA, "feed_id": feed["id"]}) for _ in range(2)]
    moved = await edit(c, h, first, child_id=twin)
    assert moved.status_code == 200 and moved.json()["data"] == DATA, moved.text
    assert (await edit(c, h, feed, child_id=twin)).status_code == 200
    assert (await c.get(f"{API}/records/{second['id']}", headers=h)).json()["data"] == DATA


@needs_database
@migrated
async def test_stats_come_back_beside_feeds_and_the_calendar_summary_keeps_its_keys(fam, monkeypatch):
    c, h = fam.c, fam.h
    monkeypatch.setattr(baby_router, "now", lambda: at(4, 20))
    juniper = await born(c, h)
    await save(c, h, "feeding", juniper, BOTTLE, occurred_at=at(1, 23).isoformat())
    window = {"range": "custom", "from": "2026-11-01", "to": "2026-11-02", "child_id": juniper}
    before = (await c.get(f"{API}/care/stats", headers=h, params=window)).json()
    assert before["spit_ups"] == NONE and [day["spit_ups"] for day in before["days"]] == [NONE, NONE]
    await save(c, h, "spit_up", juniper, {"type": "vomit", "size": "most", "bile": True}, occurred_at=at(1, 23, 59).isoformat())
    await save(c, h, "spit_up", juniper, DATA, occurred_at=at(2, 0).isoformat())
    # Another baby's is another baby's.
    await save(c, h, "spit_up", await born(c, h, "Sage"), DATA, occurred_at=at(2, 1).isoformat())
    after = (await c.get(f"{API}/care/stats", headers=h, params=window)).json()
    assert after["spit_ups"] == {"count": 2, "vomits": 1, "most": 1, "flagged": 1}
    assert [day["spit_ups"]["count"] for day in after["days"]] == [1, 1]
    for part in ("feeding", "diapers", "sleep"):
        assert after[part] == before[part]
    summary = (await c.get(f"{API}/care/summary", headers=h, params={key: window[key] for key in ("from", "to", "child_id")})).json()
    assert "spit_ups" not in summary and all("spit_ups" not in day for day in summary["days"])


@needs_database
@migrated
async def test_a_caregiver_logs_and_reads_it_without_photos_and_another_family_never_does(fam):
    c, h, hc = fam.c, fam.h, fam.hc
    juniper, photo = await born(c, h), await recheck.upload(fam.api, fam.family)
    feed = await save(c, h, "feeding", juniper, BOTTLE)
    saved = await save(c, h, "spit_up", juniper, {**DATA, "attachment_ids": [photo]})
    for headers, ids in ((fam.ho, [photo]), (hc, None)):
        read = await c.get(f"{API}/records/{saved['id']}", headers=headers)
        assert read.status_code == 200 and read.json()["data"].get("attachment_ids") == ids
        assert (await c.get(f"{API}/attachments/{photo}", headers=headers)).status_code == (200 if ids else 404)
        changes = await c.get(f"{API}/changes", headers=headers)
        exported = await c.get(f"{API}/export", headers=headers)
        assert saved["id"] in changes.text and (photo in changes.text) is bool(ids)
        assert saved["id"] in exported.text and (photo in exported.text) is bool(ids)
    # Their edit keeps the photo it never showed them, and they can't add one.
    edited = await edit(c, hc, saved, data={**DATA, "size": "most"})
    assert edited.status_code == 200 and "attachment_ids" not in edited.json()["data"], edited.text
    assert (await c.get(f"{API}/records/{saved['id']}", headers=h)).json()["data"] == {**DATA, "size": "most", "attachment_ids": [photo]}
    theirs = shared.payload("spit_up", child_id=juniper, data={**DATA, "attachment_ids": [photo]})
    assert (await c.post(f"{API}/records", headers=hc, json=theirs)).status_code == 403
    logged = await save(c, hc, "spit_up", juniper, {**DATA, "feed_id": feed["id"]})
    assert logged["data"]["feed_id"] == feed["id"]

    async with fam.api.sessions() as db:
        db.add(AppUser(id="outsider"))
        await db.commit()
    outsider = {"X-Test-Owner": "outsider", "X-Baby-Client": "2", "X-Baby-Generation": "1"}
    assert (await c.post(f"{API}/bootstrap", headers=outsider)).status_code == 200
    assert (await c.get(f"{API}/records/{saved['id']}", headers=outsider)).status_code == 404
    assert saved["id"] not in (await c.get(f"{API}/export", headers=outsider)).text
    own = await born(c, outsider)
    await refused(c, outsider, own, {**DATA, "feed_id": feed["id"]}, "Choose a feed of the same baby")
    assert (await c.get(f"{API}/care/stats", headers=outsider, params={"child_id": juniper})).status_code == 404


@needs_database
@migrated
async def test_a_photo_only_change_keeps_the_caregivers_revision(fam):
    c, h = fam.c, fam.h
    saved = await save(c, h, "spit_up", await born(c, h), DATA)
    photo = await recheck.upload(fam.api, fam.family)
    added = await edit(c, h, saved, data={**DATA, "attachment_ids": [photo]})
    assert added.status_code == 200 and added.json()["revision"] == 2
    seen = (await c.get(f"{API}/records/{saved['id']}", headers=fam.hc)).json()
    assert seen["revision"] == 1 and seen["data"] == DATA
    assert (await edit(c, fam.hc, seen, body="After the bottle")).status_code == 200


@needs_database
@migrated
async def test_photos_go_to_recently_deleted_and_come_back_as_a_diapers_do(fam):
    c, h = fam.c, fam.h
    juniper = await born(c, h)
    first, second = await recheck.upload(fam.api, fam.family), await recheck.upload(fam.api, fam.family)
    saved = await save(c, h, "spit_up", juniper, {**DATA, "attachment_ids": [first, second]})
    # An edit that doesn't mention photos changes none; taking one off keeps it for 30 days.
    plain = await edit(c, h, saved, data={**DATA, "size": "half"})
    assert plain.json()["data"]["attachment_ids"] == [first, second]
    removed = await edit(c, h, plain.json(), data={**DATA, "size": "half", "attachment_ids": [second]})
    assert removed.status_code == 200, removed.text
    item, = (await c.get(f"{API}/trash", headers=h)).json()["items"]
    assert (await c.get(f"{API}/trash", headers=fam.hc)).json()["items"] == []
    assert (await c.post(f"{API}/trash/{item['id']}/restore", headers=h, json={})).status_code == 200
    back = (await c.get(f"{API}/records/{saved['id']}", headers=h)).json()
    assert back["data"]["attachment_ids"] == [second, first]
    # Deleting the entry: it's gone from every list, and its photos are kept apart.
    gone = await c.delete(f"{API}/records/{saved['id']}?revision={back['revision']}", headers=h)
    assert gone.status_code == 204, gone.text
    assert (await c.get(f"{API}/records/{saved['id']}", headers=h)).status_code == 404
    async with fam.api.sessions() as db:
        assert {photo for row in await db.scalars(select(BabyTrash)) for photo in row.attachment_ids} == {first, second}


@needs_database
@migrated
async def test_making_a_family_takes_it_and_its_feed_and_erasing_baby_data_takes_both(baby_api):
    baby_api.settings.baby_family_enabled = baby_api.settings.baby_invites_enabled = True
    c = baby_api.client
    personal, _ = await ask.family_setup(baby_api)
    h = records.headers(personal, generation=1)
    juniper = await born(c, h)
    feed, gone = await save(c, h, "feeding", juniper, BOTTLE), await save(c, h, "feeding", juniper, BOTTLE)
    kept, dangling = [await save(c, h, "spit_up", juniper, {**DATA, "feed_id": linked["id"]}) for linked in (feed, gone)]
    assert (await c.delete(f"{API}/records/{gone['id']}?revision=1", headers=h)).status_code == 204
    made = await c.post(f"{API}/family/invites", headers=h, json={"publish_shared": True, "disclosure_version": 1})
    assert made.status_code == 201, made.text
    async with baby_api.sessions() as db:
        rows = {str(row.id): row for row in await db.scalars(select(BabyRecord).where(BabyRecord.kind == "spit_up"))}
        assert {str(row.space_id) for row in rows.values()} == {made.json()["space_id"]}
        # The link goes with its feed. One whose feed is gone isn't carried into the family.
        assert rows[kept["id"]].data["feed_id"] == feed["id"] and rows[dangling["id"]].data == DATA
    family = records.headers(made.json()["space_id"], generation=1)
    assert (await c.delete(f"{API}/family/{made.json()['space_id']}", headers=family)).status_code == 200
    async with baby_api.sessions() as db:
        assert not list(await db.scalars(select(BabyRecord).where(BabyRecord.kind == "spit_up")))


@needs_database
@migrated
async def test_ask_reads_the_newest_the_totals_and_the_day(fam):
    c, h = fam.c, fam.h
    juniper = await born(c, h)
    feed = await save(c, h, "feeding", juniper, BOTTLE, occurred_at=datetime.now(GUAM).isoformat())
    photo = await recheck.upload(fam.api, fam.family)
    saved = await save(c, h, "spit_up", juniper, {"type": "vomit", "size": "most", "bile": True, "feed_id": feed["id"],
                                                  "attachment_ids": [photo]}, occurred_at=datetime.now(GUAM).isoformat())
    tools = ask.make_tools(personal=fam.personal, family_on=True, child_id=UUID(juniper), question="How often did she spit up this week?")
    newest = await ask.run(fam.api, tools, "latest_care", child_id=juniper)
    assert newest["spit_up"] | {"record_id": saved["id"], "type": "vomit", "size": "most", "bile": True, "blood": False} == newest["spit_up"]
    week = await ask.run(fam.api, tools, "care_stats", range="7d", from_date=None, to_date=None, child_id=juniper)
    assert week["spit_ups"] == {"count": 1, "vomits": 1, "most": 1, "flagged": 1}
    assert week["coverage"]["spit_ups"] == {"status": "logged"} and week["feeding"]["bottle_ml"] == 90
    assert {"record_id": saved["id"], "kind": "spit_up"}.items() <= next(
        item for item in week["sources"]["records"] if item["kind"] == "spit_up").items()
    assert tools.citable[saved["id"]]["title"] in ("Spit-up", "Notes")
    day = await ask.run(fam.api, tools, "day_log", date=datetime.now(GUAM).date(), child_id=juniper)
    assert day["totals"]["spit_ups"]["count"] == 1 and saved["id"] in [item["id"] for item in day["entries"]]
    # Never a photo's id, nor the feed's in place of words.
    assert photo not in json.dumps([newest, week, day])


@needs_database
@unmigrated
async def test_until_the_migration_runs_a_save_waits_and_everything_else_works(fam):
    c, h = fam.c, fam.h
    juniper = await born(c, h)
    body = shared.payload("spit_up", child_id=juniper, data=DATA)
    waiting = await c.post(f"{API}/records", headers=h, json=body)
    # Retryable, so a phone keeps the entry queued and sends it again.
    assert waiting.status_code == 503 and "try again" in waiting.json()["detail"]
    assert (await save(c, h, "temperature", juniper, {"value": 37.1, "unit": "c"}))["kind"] == "temperature"
    result = await c.get(f"{API}/care/stats", headers=h, params={"child_id": juniper})
    assert result.status_code == 200 and result.json()["spit_ups"] == NONE
    for client in ({}, {"X-Baby-Client": "1"}):
        old = {"X-Test-Owner": "owner", "X-Baby-Generation": "1", **client}
        assert (await c.post(f"{API}/records", headers=old, json=body)).status_code == 422

    await migration.run_migration(configured=fam.api.settings, migration_engine=fam.api.engine)
    assert (await c.post(f"{API}/records", headers=h, json=body)).status_code == 200
    # Applied, an older build still can't write one or see one.
    fresh = shared.payload("spit_up", child_id=juniper, data=DATA)
    for client in ({}, {"X-Baby-Client": "1"}):
        old = {"X-Test-Owner": "owner", "X-Baby-Generation": "1", **client}
        assert (await c.post(f"{API}/records", headers=old, json=fresh)).status_code == 422
        assert (await c.get(f"{API}/records/{body['id']}", headers=old)).status_code == 404


async def definition(api):
    async with api.sessions() as db:
        return await db.scalar(text("SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='ck_baby_record_kind' AND convalidated"))


@needs_database
@unmigrated
async def test_migration_079_follows_077_reruns_needs_a_restore_point_and_never_drops_an_entry(fam, monkeypatch):
    api = fam.api
    juniper = await born(fam.c, fam.h)
    production = SimpleNamespace(baby_api_enabled=True, environment="production")
    monkeypatch.delenv("MIGRATION_079_RESTORE_POINT", raising=False)
    with pytest.raises(RuntimeError, match="MIGRATION_079_RESTORE_POINT"):
        await migration.run_migration(configured=production, migration_engine=api.engine)
    assert "spit_up" not in await definition(api)
    monkeypatch.setenv("MIGRATION_079_RESTORE_POINT", "synthetic-restore-point")
    for _ in range(2):
        await migration.run_migration(configured=production, migration_engine=api.engine)
    widened = await definition(api)
    assert all(f"'{kind}'" in widened for kind in migration.KINDS)
    # 055 run again on the wider constraint is still content with it.
    await importlib.import_module("migrations.055_expand_baby_record_kinds").run_migration(
        configured=api.settings, migration_engine=api.engine)

    saved = await save(fam.c, fam.h, "spit_up", juniper, DATA)
    with pytest.raises(RuntimeError, match="spit_up entries exist"):
        await migration.revert_migration(migration_engine=api.engine)
    assert (await fam.c.get(f"{API}/records/{saved['id']}", headers=fam.h)).status_code == 200
    async with api.sessions() as db:
        await db.delete(await db.get(BabyRecord, UUID(saved["id"])))
        await db.execute(text("DELETE FROM schema_migrations WHERE version=77"))
        await db.commit()
    await migration.revert_migration(migration_engine=api.engine)
    assert "spit_up" not in await definition(api)
    with pytest.raises(RuntimeError, match="Baby077 must precede Baby079"):
        await migration.run_migration(configured=production, migration_engine=api.engine)
