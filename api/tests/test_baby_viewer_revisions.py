"""#1240: a caregiver's queued edit isn't held up by a parent's change to photos the caregiver can't see."""
import importlib
import json

import pytest
from sqlalchemy import text

from app.domains.baby.models import BabyAttachment, BabySpaceMember
from app.domains.baby.viewer_revisions import BabyRecordViewerRevision, forget_role
from tests import test_baby_access as foundation
from tests import test_baby_care_widget as widget_tests
from tests import test_baby_family_recheck as recheck
from tests import test_baby_family_records as records
from tests import test_baby_integration as shared
from tests.test_baby_care_kinds import allow_new_kinds
from tests.test_baby_diaper_photos import make_caregiver
from tests.test_baby_family_attachments import upload  # noqa: F401 - a fixture

baby_api, family, pytestmark = foundation.baby_api, foundation.family, foundation.pytestmark
widget, care = widget_tests.widget, widget_tests.care
API = "/api/v1/baby"


@pytest.fixture(autouse=True)
async def switched_on(baby_api, monkeypatch):
    await allow_new_kinds(baby_api)
    # As after migration 077, whose own run is checked at the end of this file.
    async with baby_api.sessions() as db:
        for ddl in importlib.import_module("migrations.077_add_baby_viewer_revisions").DDL:
            await db.execute(text(ddl))
        await db.commit()
    baby_api.settings.baby_viewer_revision_epoch = 1
    monkeypatch.setattr("app.domains.baby.viewer_revisions.get_settings", lambda: baby_api.settings)


def mine_and_theirs(family):
    return records.headers(family), records.headers(family, "other")


async def save(c, headers, kind, data, title="Diaper"):
    body = shared.payload(kind, title=title, body="", data=data)
    saved = await c.post(f"{API}/records", headers=headers, json=body)
    assert saved.status_code == 200, saved.text
    return saved.json()


async def read(c, headers, record):
    answer = await c.get(f"{API}/records/{record['id']}", headers=headers)
    assert answer.status_code == 200, answer.text
    return answer.json()


async def parent_sets_photos(c, family, record, photos):
    current = await read(c, records.headers(family), record)
    edited = await c.patch(f"{API}/records/{record['id']}", headers=records.headers(family),
                           json={"revision": current["revision"], "data": {**current["data"], "attachment_ids": photos}})
    assert edited.status_code == 200, edited.text
    return edited.json()


async def photographed_diaper(baby_api, family, upload):  # noqa: F811
    first = await upload()
    diaper = await save(baby_api.client, records.headers(family), "diaper", {"type": "dirty", "attachment_ids": [first]})
    await make_caregiver(baby_api, family)
    return diaper, first


@pytest.mark.parametrize("hidden_change", [False, True])
async def test_a_queued_caregiver_edit_lands_the_same_with_or_without_a_hidden_photo_change(baby_api, family, upload, hidden_change):  # noqa: F811
    c, (mine, theirs) = baby_api.client, mine_and_theirs(family)
    diaper, first = await photographed_diaper(baby_api, family, upload)
    seen = await read(c, theirs, diaper)
    photos = [first]
    if hidden_change:
        # Offline, the caregiver queues an edit. Meanwhile a parent adds a photo, then takes the first one off.
        second = await upload()
        await parent_sets_photos(c, family, diaper, [first, second])
        await parent_sets_photos(c, family, diaper, [second])
        photos = [second]
        assert await read(c, theirs, diaper) == seen
    # An older build's edit leaves the list out; a newer one sends the empty list it sees. Neither is asked to reload.
    edited = await c.patch(f"{API}/records/{diaper['id']}", headers=theirs,
                           json={"revision": seen["revision"], "title": "Messy", "data": {"type": "both"}})
    assert edited.status_code == 200, edited.text
    assert edited.json()["revision"] == seen["revision"] + 1 and "attachment_ids" not in edited.json()["data"]
    chained = await c.patch(f"{API}/records/{diaper['id']}", headers=theirs,
                            json={"revision": edited.json()["revision"], "data": {"type": "wet", "attachment_ids": []}})
    assert chained.status_code == 200, chained.text
    parent = await read(c, mine, diaper)
    assert parent["title"] == "Messy" and parent["data"] == {"type": "wet", "attachment_ids": photos}
    assert parent["revision"] == chained.json()["revision"] + (2 if hidden_change else 0)
    async with baby_api.sessions() as db:
        assert (await db.get(BabyAttachment, photos[0])).state == "ready"


async def test_a_visible_edit_counts_even_when_put_back(baby_api, family, upload):  # noqa: F811
    c, (mine, theirs) = baby_api.client, mine_and_theirs(family)
    diaper, first = await photographed_diaper(baby_api, family, upload)
    seen = await read(c, theirs, diaper)
    for kind in ("wet", "dirty"):
        current = await read(c, mine, diaper)
        assert (await c.patch(f"{API}/records/{diaper['id']}", headers=mine,
                              json={"revision": current["revision"], "data": {**current["data"], "type": kind}})).status_code == 200
    # And a photo change made together with a visible one counts too.
    current = await read(c, mine, diaper)
    second = await upload()
    assert (await c.patch(f"{API}/records/{diaper['id']}", headers=mine, json={
        "revision": current["revision"], "title": "Changed", "data": {**current["data"], "attachment_ids": [first, second]}})).status_code == 200
    stale = await c.patch(f"{API}/records/{diaper['id']}", headers=theirs, json={"revision": seen["revision"], "data": {"type": "both"}})
    assert stale.status_code == 409
    assert (await read(c, theirs, diaper))["revision"] == seen["revision"] + 3


async def keep_deletes(baby_api):
    """A deployment with 072 and shared recovery available (#1241)."""
    baby_api.settings.baby_shared_photo_holds_enabled = True
    async with baby_api.sessions() as db:
        for ddl in importlib.import_module("migrations.072_add_baby_recently_deleted").DDL:
            await db.execute(text(ddl))
        await db.commit()


@pytest.mark.parametrize("hidden_change", [False, True])
async def test_a_queued_caregiver_delete_lands_the_same_and_keeps_the_parents_photos(baby_api, family, upload, hidden_change):  # noqa: F811
    c, (mine, theirs) = baby_api.client, mine_and_theirs(family)
    await keep_deletes(baby_api)
    diaper, first = await photographed_diaper(baby_api, family, upload)
    seen = await read(c, theirs, diaper)
    photos = [first]
    if hidden_change:
        # Offline, the caregiver queues a delete while a parent adds a photo they can't see.
        photos = [first, await upload()]
        await parent_sets_photos(c, family, diaper, photos)
    deleted = await c.delete(f"{API}/records/{diaper['id']}?revision={seen['revision']}", headers=theirs)
    assert (deleted.status_code, deleted.content) == (204, b""), deleted.text
    # The latest photos, the hidden one too, are the parents' to recover; the caregiver sees nothing either way.
    items = (await c.get(f"{API}/trash", headers={**mine, "X-Baby-Client": "3"})).json()["items"]
    assert [(item["kind"], item["entry"]["kind"], item["entry"].get("deleted"), sorted(f["id"] for f in item["files"]))
            for item in items] == [("file", "diaper", True, [photo]) for photo in photos]
    assert all("deleted_by" not in item for item in items)
    assert (await c.get(f"{API}/trash", headers={**theirs, "X-Baby-Client": "3"})).json()["items"] == []
    for item, photo in zip(items, photos, strict=True):
        assert (await c.get(f"{API}/trash/{item['id']}/files/{photo}", headers={**theirs, "X-Baby-Client": "3"})).status_code == 404
    async with baby_api.sessions() as db:
        assert {(await db.get(BabyAttachment, photo)).state for photo in photos} == {"deleted"}


async def test_a_queued_caregiver_delete_after_a_visible_edit_is_an_ordinary_conflict(baby_api, family, upload):  # noqa: F811
    c, (mine, theirs) = baby_api.client, mine_and_theirs(family)
    await keep_deletes(baby_api)
    diaper, first = await photographed_diaper(baby_api, family, upload)
    seen = await read(c, theirs, diaper)
    current = await read(c, mine, diaper)
    second = await upload()
    assert (await c.patch(f"{API}/records/{diaper['id']}", headers=mine, json={
        "revision": current["revision"], "data": {**current["data"], "type": "wet", "attachment_ids": [first, second]}})).status_code == 200
    stale = await c.delete(f"{API}/records/{diaper['id']}?revision={seen['revision']}", headers=theirs)
    assert stale.status_code == 409
    assert (await read(c, mine, diaper))["data"]["attachment_ids"] == [first, second]
    assert (await c.get(f"{API}/trash", headers={**mine, "X-Baby-Client": "3"})).json()["items"] == []
    # Removed from the family before the queued delete arrives, they can't delete at all, and nothing is erased.
    async with baby_api.sessions() as db:
        (await db.get(BabySpaceMember, (family, "other"))).status = "removed"
        await db.commit()
    fresh = await read(c, mine, diaper)
    gone = await c.delete(f"{API}/records/{diaper['id']}?revision={fresh['revision']}", headers=theirs)
    assert gone.status_code in (403, 404, 409)
    async with baby_api.sessions() as db:
        assert {(await db.get(BabyAttachment, photo)).state for photo in (first, second)} == {"ready"}


async def test_a_parent_taking_off_a_caregivers_own_milestone_photo_is_a_change_for_them(baby_api, family, upload):  # noqa: F811
    c, (mine, theirs) = baby_api.client, mine_and_theirs(family)
    await make_caregiver(baby_api, family)
    own = await recheck.upload(baby_api, family, "other", mine["X-Baby-Generation"])
    milestone = await save(c, theirs, "milestone", {"attachment_ids": [own]}, title="First tooth")
    seen = await read(c, theirs, milestone)
    # A parent's own photo on it isn't shown to the caregiver: no change for them.
    parents = await upload()
    await parent_sets_photos(c, family, milestone, [own, parents])
    assert (await read(c, theirs, milestone))["revision"] == seen["revision"]
    # Taking the caregiver's own photo off is one they see.
    await parent_sets_photos(c, family, milestone, [parents])
    assert (await read(c, theirs, milestone))["revision"] == seen["revision"] + 1
    stale = await c.patch(f"{API}/records/{milestone['id']}", headers=theirs, json={"revision": seen["revision"], "title": "Tooth"})
    assert stale.status_code == 409


async def test_each_caregiver_has_their_own_view(baby_api, family, upload):  # noqa: F811
    c, mine = baby_api.client, records.headers(family)
    await recheck.add_user(baby_api, "helper")
    async with baby_api.sessions() as db:
        db.add(BabySpaceMember(space_id=family, app_user_id="helper", role="caregiver"))
        await db.commit()
    await make_caregiver(baby_api, family)
    helper = records.headers(family, "helper")
    own = await recheck.upload(baby_api, family, "other", mine["X-Baby-Generation"])
    milestone = await save(c, records.headers(family, "other"), "milestone", {"attachment_ids": [own]}, title="First tooth")
    before = await read(c, helper, milestone)
    # The other caregiver takes their own photo off: the helper never saw it.
    edited = await c.patch(f"{API}/records/{milestone['id']}", headers=records.headers(family, "other"),
                           json={"revision": 1, "data": {"attachment_ids": []}})
    assert edited.status_code == 200 and edited.json()["revision"] == 2, edited.text
    assert (await read(c, helper, milestone))["revision"] == before["revision"]


async def test_changes_leave_out_a_row_whose_only_news_is_hidden(baby_api, family, upload):  # noqa: F811
    c, (_, theirs) = baby_api.client, mine_and_theirs(family)
    diaper, first = await photographed_diaper(baby_api, family, upload)
    page = (await c.get(f"{API}/changes", headers=theirs)).json()["spaces"]
    cursor = {item["id"]: item["cursor"] for item in page}
    await parent_sets_photos(c, family, diaper, [first, await upload()])
    later = (await c.get(f"{API}/changes", headers=theirs, params={"cursor": json.dumps(cursor)})).json()
    family_page = next(item for item in later["spaces"] if item["id"] == str(family))
    assert not [item for item in family_page["items"] if item.get("id") == diaper["id"]]
    assert (await read(c, theirs, diaper))["updated_at"] == diaper["updated_at"]


async def test_losing_access_or_changing_role_refuses_the_old_base(baby_api, family, upload):  # noqa: F811
    c, (mine, theirs) = baby_api.client, mine_and_theirs(family)
    diaper, first = await photographed_diaper(baby_api, family, upload)
    seen = await read(c, theirs, diaper)
    await parent_sets_photos(c, family, diaper, [first, await upload()])
    # Made a parent, their revisions are the record's own from now on: the caregiver-era base no longer matches.
    async with baby_api.sessions() as db:
        (await db.get(BabySpaceMember, (family, "other"))).role = "parent"
        await forget_role(db, family, "other")
        await db.commit()
        assert not (await db.execute(text("SELECT 1 FROM baby_record_viewer_revisions"))).all()
    assert (await read(c, theirs, diaper))["revision"] == (await read(c, mine, diaper))["revision"]
    stale = await c.patch(f"{API}/records/{diaper['id']}", headers=theirs, json={"revision": seen["revision"], "data": {"type": "both"}})
    assert stale.status_code == 409
    # Removed from the family, they can't save at all.
    async with baby_api.sessions() as db:
        (await db.get(BabySpaceMember, (family, "other"))).status = "removed"
        await db.commit()
    gone = await c.patch(f"{API}/records/{diaper['id']}", headers=theirs, json={"revision": seen["revision"], "data": {"type": "both"}})
    assert gone.status_code in (403, 404, 409)


@pytest.mark.parametrize("state", ["off", "before_migration", "new_epoch"])
async def test_off_before_its_migration_or_after_a_new_epoch_a_caregiver_reloads_as_before(baby_api, family, upload, state):  # noqa: F811
    c, (mine, theirs) = baby_api.client, mine_and_theirs(family)
    diaper, first = await photographed_diaper(baby_api, family, upload)
    seen = await read(c, theirs, diaper)
    if state == "off":
        baby_api.settings.baby_viewer_revision_epoch = 0
    elif state == "before_migration":
        async with baby_api.sessions() as db:
            await db.execute(text("DROP TABLE baby_record_viewer_revisions"))
            await db.commit()
    await parent_sets_photos(c, family, diaper, [first, await upload()])
    if state == "new_epoch":
        baby_api.settings.baby_viewer_revision_epoch = 2
    assert (await read(c, theirs, diaper))["revision"] == (await read(c, mine, diaper))["revision"]
    stale = await c.patch(f"{API}/records/{diaper['id']}", headers=theirs, json={"revision": seen["revision"], "data": {"type": "both"}})
    assert stale.status_code == 409


async def test_a_parent_permanently_deleting_a_hidden_photo_is_no_change_for_a_caregiver(baby_api, family, upload):  # noqa: F811
    c, (mine, theirs) = baby_api.client, mine_and_theirs(family)
    diaper, first = await photographed_diaper(baby_api, family, upload)
    seen = await read(c, theirs, diaper)
    assert (await c.delete(f"{API}/attachments/{first}", headers=mine)).status_code == 204
    assert (await read(c, theirs, diaper))["revision"] == seen["revision"]
    async with baby_api.sessions() as db:
        row = await db.get(BabyRecordViewerRevision, (diaper["id"], "other"))
        assert row is not None and row.hidden_revisions == [(await read(c, mine, diaper))["revision"]]


async def test_a_parent_removing_and_restoring_a_hidden_photo_is_no_change_for_a_caregiver(baby_api, family, upload):  # noqa: F811
    c, (mine, theirs) = baby_api.client, mine_and_theirs(family)
    async with baby_api.sessions() as db:
        for ddl in importlib.import_module("migrations.072_add_baby_recently_deleted").DDL:
            await db.execute(text(ddl))
        await db.commit()
    diaper, first = await photographed_diaper(baby_api, family, upload)
    second = await upload()
    await parent_sets_photos(c, family, diaper, [first, second])
    seen = await read(c, theirs, diaper)
    await parent_sets_photos(c, family, diaper, [first])
    items = (await c.get(f"{API}/trash", headers=mine)).json()["items"]
    assert len(items) == 1
    restored = await c.post(f"{API}/trash/{items[0]['id']}/restore", headers=mine)
    assert restored.status_code == 200, restored.text
    assert (await read(c, mine, diaper))["data"]["attachment_ids"] == [first, second]
    assert (await read(c, theirs, diaper))["revision"] == seen["revision"]
    edited = await c.patch(f"{API}/records/{diaper['id']}", headers=theirs, json={"revision": seen["revision"], "data": {"type": "wet"}})
    assert edited.status_code == 200, edited.text


async def test_migration_077_needs_073_not_labor_storage_is_idempotent_and_reverts(baby_api):
    migration = importlib.import_module("migrations.077_add_baby_viewer_revisions")
    engine, settings = baby_api.sessions.kw["bind"], baby_api.settings
    with pytest.raises(RuntimeError, match="Baby073 must precede Baby077"):
        await migration.run_migration(configured=settings, migration_engine=engine)
    async with baby_api.sessions() as db:
        await db.execute(text("INSERT INTO schema_migrations VALUES (73, 'test predecessor')"))
        await db.commit()
    for _ in range(2):
        await migration.run_migration(configured=settings, migration_engine=engine)
    async with baby_api.sessions() as db:
        assert await db.scalar(text("SELECT name FROM schema_migrations WHERE version=77"))
    await migration.revert_migration(migration_engine=engine)
    async with baby_api.sessions() as db:
        assert not await db.scalar(text("SELECT to_regclass('public.baby_record_viewer_revisions') IS NOT NULL"))
        assert not await db.scalar(text("SELECT 1 FROM schema_migrations WHERE version=77"))


@pytest.mark.parametrize("erase", [False, True])
async def test_hidden_photo_removal_does_not_reset_or_send_an_id_to_caregiver(baby_api, family, upload, erase):  # noqa: F811
    c, (mine, theirs) = baby_api.client, mine_and_theirs(family)
    diaper, photo = await photographed_diaper(baby_api, family, upload)
    pages = (await c.get(f"{API}/changes", headers=theirs)).json()["spaces"]
    params = {field: json.dumps({page["id"]: page[field] for page in pages}) for field in ("cursor", "access_version")}
    if erase:
        assert (await c.delete(f"{API}/attachments/{photo}", headers=mine)).status_code == 204
    else:
        await parent_sets_photos(c, family, diaper, [])
    changes = (await c.get(f"{API}/changes", headers=theirs, params=params)).json()
    page = next(item for item in changes["spaces"] if item["id"] == str(family))
    assert not page["reset"]
    assert not [item for item in page["items"] if item["id"] in (photo, diaper["id"])]


async def test_explicit_erase_of_a_shared_moment_invalidates_caregiver_cache(baby_api, family, upload):  # noqa: F811
    c, (mine, theirs) = baby_api.client, mine_and_theirs(family)
    photo, keep = await upload(), await upload()
    await save(c, mine, "journal", {"moment": True, "caregivers": True, "attachment_ids": [photo, keep]}, "Park")
    await make_caregiver(baby_api, family)
    pages = (await c.get(f"{API}/changes", headers=theirs)).json()["spaces"]
    page = next(p for p in pages if p["id"] == str(family))
    assert any(item["id"] == photo for item in page["items"])
    assert (await c.delete(f"{API}/attachments/{photo}", headers=mine)).status_code == 204
    params = {field: json.dumps({page["id"]: page[field]}) for field in ("cursor", "access_version")}
    changes = (await c.get(f"{API}/changes", headers=theirs, params=params)).json()
    assert next(p for p in changes["spaces"] if p["id"] == str(family))["reset"]


@pytest.mark.usefixtures("upload")
async def test_explicit_erase_of_caregivers_own_milestone_photo_is_visible(baby_api, family):
    c, (mine, theirs) = baby_api.client, mine_and_theirs(family)
    await make_caregiver(baby_api, family)
    own = await recheck.upload(baby_api, family, "other", mine["X-Baby-Generation"])
    milestone = await save(c, theirs, "milestone", {"attachment_ids": [own]}, title="First tooth")
    seen = await read(c, theirs, milestone)
    assert (await c.delete(f"{API}/attachments/{own}", headers=mine)).status_code == 204
    assert (await read(c, theirs, milestone))["revision"] == seen["revision"] + 1


async def test_export_and_moved_reply_use_the_caregivers_visible_revision(baby_api, family, upload):  # noqa: F811
    c, (_, theirs) = baby_api.client, mine_and_theirs(family)
    diaper, first = await photographed_diaper(baby_api, family, upload)
    seen = await read(c, theirs, diaper)
    await parent_sets_photos(c, family, diaper, [first, await upload()])
    exported = await c.get(f"{API}/export", headers=theirs)
    assert exported.status_code == 200, exported.text
    record = next(row for row in exported.json()["records"] if row["id"] == diaper["id"])
    assert record["revision"] == seen["revision"] and record["updated_at"] == seen["updated_at"]
    personal = await recheck.invites.personal(baby_api, "other")
    moved = await c.patch(f"{API}/records/{diaper['id']}", headers=records.headers(personal, "other", 1),
                          json={"revision": seen["revision"], "title": "Earlier edit"})
    assert moved.status_code == 409, moved.text
    detail = moved.json()
    assert detail["code"] == "moved"
    assert detail["revision"] == detail["record"]["revision"] == seen["revision"]
    assert "attachment_ids" not in detail["record"]["data"]


async def test_hidden_update_does_not_reorder_the_first_page_or_consume_a_slot(baby_api, family, upload):  # noqa: F811
    c, (mine, theirs) = baby_api.client, mine_and_theirs(family)
    first, photo = await photographed_diaper(baby_api, family, upload)

    async def page(cursor):
        result = await c.get(f"{API}/changes", headers=theirs,
                             params={"cursor": json.dumps({str(family): cursor}), "limit": 1})
        return next(p for p in result.json()["spaces"] if p["id"] == str(family))

    before = await page(0)
    assert before["items"][0]["id"] == first["id"]
    second = await save(c, mine, "diaper", {"type": "wet"}, "Later")
    await parent_sets_photos(c, family, first, [photo, await upload()])
    first_page = await page(0)
    assert first_page["items"] == before["items"]
    second_page = await page(first_page["cursor"])
    assert [item["id"] for item in second_page["items"]] == [second["id"]]
    assert not second_page["has_more"]


async def test_split_retry_uses_caregiver_revision_after_hidden_edit(baby_api, family, upload):  # noqa: F811
    c, (mine, theirs) = baby_api.client, mine_and_theirs(family)
    data = {"timezone": "Pacific/Guam", "category": "other", "recurrence": {"frequency": "daily"}}
    original = await save(c, mine, "event", data, "Playtime")
    await make_caregiver(baby_api, family)
    new = shared.payload("event", title="Games", body="", occurred_at="2026-10-21T12:00:00+10:00", data=data)
    split = {"revision": 1, "from_start": new["occurred_at"], "event": new}
    path = f"{API}/events/{original['id']}/split"
    first = await c.post(path, headers=theirs, json=split)
    assert first.status_code == 200, first.text
    parent = await parent_sets_photos(c, family, new, [await upload()])
    retry = await c.post(path, headers=theirs, json=split)
    revision = retry.json()["event"]["revision"]
    assert revision == first.json()["event"]["revision"] == 1
    path = f"{API}/records/{new['id']}"
    assert (await c.patch(path, headers=mine, json={"revision": parent["revision"], "title": "Park"})).status_code == 200
    assert (await c.patch(path, headers=theirs, json={"revision": revision, "title": "Home"})).status_code == 409


@pytest.mark.parametrize("labor_first", [False, True])
async def test_erasing_labor_photo_linked_to_shared_moment_is_invisible(baby_api, family, upload, labor_first):  # noqa: F811
    c, (mine, theirs) = baby_api.client, mine_and_theirs(family)
    photo, keep = await upload(), await upload()
    rows = [{"birth_step": "check", "check": {"dilation_cm": 4}, "attachment_ids": [photo]},
            {"moment": True, "caregivers": True, "attachment_ids": [photo, keep]}]
    for data in rows if labor_first else reversed(rows):
        saved = await save(c, mine, "journal", data, "Note")
        if data.get("moment"):
            moment = saved
    await make_caregiver(baby_api, family)
    before = await read(c, theirs, moment)
    assert before["data"]["attachment_ids"] == [keep]
    pages = (await c.get(f"{API}/changes", headers=theirs)).json()["spaces"]
    page = next(p for p in pages if p["id"] == str(family))
    assert (await c.delete(f"{API}/attachments/{photo}", headers=mine)).status_code == 204
    assert (await read(c, theirs, moment))["revision"] == before["revision"]
    params = {field: json.dumps({page["id"]: page[field]}) for field in ("cursor", "access_version")}
    changes = (await c.get(f"{API}/changes", headers=theirs, params=params)).json()
    after = next(p for p in changes["spaces"] if p["id"] == str(family))
    assert not after["reset"] and not after["items"]


async def test_calendar_and_repeat_retries_keep_the_caregiver_revision(baby_api, family, upload):  # noqa: F811
    c, (mine, theirs) = baby_api.client, mine_and_theirs(family)
    event = await save(c, mine, "event", {"timezone": "Pacific/Guam", "category": "other",
                                         "recurrence": {"frequency": "daily"}}, "Reading")
    await make_caregiver(baby_api, family)
    await parent_sets_photos(c, family, event, [await upload()])
    listing = await c.get(f"{API}/events", headers=theirs, params={"from": "2026-10-20", "to": "2026-10-22"})
    assert {item["revision"] for item in listing.json()["items"]} == {1}
    path = f"{API}/events/{event['id']}"
    change = {"revision": 1, "original_start": event["occurred_at"], "cancelled": True}
    for _ in range(2):
        result = await c.put(path + "/occurrences", headers=theirs, json=change)
        assert result.status_code == 200, result.text
        assert result.json()["revision"] == 2
    for _ in range(2):
        result = await c.delete(path + "/occurrences", headers=theirs,
                                params={"revision": 2, "original_start": event["occurred_at"]})
        assert result.json()["revision"] == 3
    for _ in range(2):
        result = await c.post(path + "/end-series", headers=theirs, json={"revision": 3, "from_date": "2026-10-23"})
        assert result.json()["revision"] == 4


@pytest.mark.parametrize("delete", [True, False])
async def test_hidden_unlink_during_visible_change_does_not_reset_caregiver(baby_api, family, upload, delete):  # noqa: F811
    c, (mine, theirs) = baby_api.client, mine_and_theirs(family)
    diaper, photo = await photographed_diaper(baby_api, family, upload)
    pages = (await c.get(f"{API}/changes", headers=theirs)).json()["spaces"]
    params = {field: json.dumps({p["id"]: p[field] for p in pages}) for field in ("cursor", "access_version")}
    path = f"{API}/records/{diaper['id']}"
    if delete:
        await keep_deletes(baby_api)
        result = await c.delete(path, headers=theirs, params={"revision": diaper["revision"]})
        assert result.status_code == 204, result.text
    else:
        result = await c.patch(path, headers=mine, json={"revision": diaper["revision"], "title": "Changed",
                                                        "data": {**diaper["data"], "attachment_ids": []}})
        assert result.status_code == 200, result.text
    changes = (await c.get(f"{API}/changes", headers=theirs, params=params)).json()
    page = next(p for p in changes["spaces"] if p["id"] == str(family))
    assert not page["reset"]
    assert [item["id"] for item in page["items"]] == [diaper["id"]]
    assert photo not in json.dumps(page)


@pytest.mark.parametrize("baby_api", [68], indirect=True)
@pytest.mark.parametrize("visible_edit", [False, True])
async def test_hidden_parent_photo_keeps_caregiver_widget_undo(care, upload, visible_edit):  # noqa: F811
    await keep_deletes(care.api)
    await make_caregiver(care.api, care.family)
    logged = (await care.log(widget_tests.diaper())).json()
    parent = await parent_sets_photos(care.api.client, care.family, logged, [await upload()])
    assert parent["revision"] == 2
    if visible_edit:
        edited = await care.api.client.patch(f"{API}/records/{logged['id']}", headers=records.headers(care.family),
                                             json={"revision": 2, "title": "Change"})
        assert edited.status_code == 200, edited.text
    undone = await care.undo(logged["id"])
    assert undone.status_code == (404 if visible_edit else 204), undone.text


@pytest.mark.parametrize("delete,visible", [(True, False), (False, False), (True, True), (False, True)])
async def test_shown_milestone_resets_only_for_visible_removals(baby_api, family, upload, delete, visible):  # noqa: F811
    c, (mine, theirs) = baby_api.client, mine_and_theirs(family)
    photo = await upload()
    await save(c, mine, "journal", {"birth_step": "check", "check": {"dilation_cm": 4}, "attachment_ids": [photo]})
    photos = [photo, await upload()] if visible else [photo]
    milestone = await save(c, mine, "milestone", {"caregivers": True, "attachment_ids": photos}, "First tooth")
    await make_caregiver(baby_api, family)
    pages = (await c.get(f"{API}/changes", headers=theirs)).json()["spaces"]
    params = {field: json.dumps({p["id"]: p[field] for p in pages}) for field in ("cursor", "access_version")}
    path = f"{API}/records/{milestone['id']}"
    if delete:
        result = await c.delete(path, headers=mine, params={"revision": 1})
        assert result.status_code == 204, result.text
    else:
        result = await c.patch(path, headers=mine, json={"revision": 1, "title": "Tooth",
                                                        "data": {**milestone["data"], "attachment_ids": []}})
        assert result.status_code == 200, result.text
    changes = (await c.get(f"{API}/changes", headers=theirs, params=params)).json()
    page = next(p for p in changes["spaces"] if p["id"] == str(family))
    assert page["reset"] is visible
    assert photo not in json.dumps(page)


@pytest.mark.parametrize("with_photo", [True, False])
async def test_deleted_shared_moment_resets_even_without_a_visible_photo(baby_api, family, upload, with_photo):  # noqa: F811
    c, (mine, theirs) = baby_api.client, mine_and_theirs(family)
    photos = [await upload()] if with_photo else []
    if photos:
        await save(c, mine, "journal", {"birth_step": "check", "check": {"dilation_cm": 4}, "attachment_ids": photos})
    moment = await save(c, mine, "journal", {"moment": True, "caregivers": True, "attachment_ids": photos}, "Park")
    await make_caregiver(baby_api, family)
    pages = (await c.get(f"{API}/changes", headers=theirs)).json()["spaces"]
    page = next(p for p in pages if p["id"] == str(family))
    assert moment["id"] in [item["id"] for item in page["items"]]
    params = {field: json.dumps({page["id"]: page[field]}) for field in ("cursor", "access_version")}
    result = await c.delete(f"{API}/records/{moment['id']}", headers=mine, params={"revision": 1})
    assert result.status_code == 204, result.text
    changes = (await c.get(f"{API}/changes", headers=theirs, params=params)).json()
    assert next(p for p in changes["spaces"] if p["id"] == str(family))["reset"]


async def test_hidden_photo_revision_allows_care_edit_but_not_child_assignment(baby_api, family, upload):  # noqa: F811
    from tests.test_baby_family_unassigned import add_child

    c, (mine, theirs) = baby_api.client, mine_and_theirs(family)
    child = await add_child(c, family, "Older", "2020-05-01")
    diaper, first = await photographed_diaper(baby_api, family, upload)
    seen = await read(c, theirs, diaper)
    assert seen["child_id"] is None
    second = await upload()
    await parent_sets_photos(c, family, diaper, [first, second])
    path = f"{API}/records/{diaper['id']}"
    refused = await c.patch(path, headers=theirs, json={"revision": seen["revision"], "child_id": child})
    assert refused.status_code == 403, refused.text
    edited = await c.patch(path, headers=theirs, json={"revision": seen["revision"], "title": "Changed"})
    assert edited.status_code == 200, edited.text
    parent = await read(c, mine, diaper)
    assert parent["child_id"] is None and parent["data"]["attachment_ids"] == [first, second]
