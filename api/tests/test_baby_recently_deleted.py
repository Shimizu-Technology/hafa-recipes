"""Recently Deleted (docs/hafa-baby/RECENTLY-DELETED.md): kept for the person who deleted it, hidden from everyone else."""
import importlib
import json
from datetime import timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select, text

from app.domains.baby import trash
from app.domains.baby.lifecycle import now
from app.domains.baby.models import BabyAttachment, BabyRecord
from app.domains.baby.trash import BabyTrash, purge_due
from app.models.deletion import DeletionCleanupJob
from tests import test_baby_family_recheck as recheck
from tests import test_baby_integration as shared

baby_api, shared_privacy_api, privacy_api, fam = recheck.baby_api, recheck.shared_privacy_api, recheck.privacy_api, recheck.fam
pytestmark = [recheck.pytestmark, pytest.mark.parametrize("baby_api", [72], indirect=True)]
API = recheck.API


async def save(fam, headers, kind="journal", **changes):
    saved = await fam.c.post(API + "/records", headers=headers, json=shared.payload(kind, **changes))
    assert saved.status_code == 200, saved.text
    return saved.json()


async def moment(fam, headers=None, photos=2, uploader="owner", title="First bath"):
    files = [await recheck.upload(fam.api, fam.family, uploader) for _ in range(photos)]
    record = await save(fam, headers or fam.h, title=title, body="She splashed",
                        data={"moment": True, "attachment_ids": files})
    return record, files


async def delete(fam, headers, record):
    gone = await fam.c.delete(f"{API}/records/{record['id']}?revision={record['revision']}", headers=headers)
    assert gone.status_code == 204, gone.text


async def listed(fam, headers):
    result = await fam.c.get(API + "/trash", headers=headers)
    assert result.status_code == 200, result.text
    return result.json()["items"]


async def held(fam):
    async with fam.api.sessions() as db:
        return list(await db.scalars(select(BabyTrash).order_by(BabyTrash.deleted_at)))


async def job_of(fam, item):
    async with fam.api.sessions() as db:
        return await db.get(DeletionCleanupJob, item.cleanup_job_id)


def reads(fam):
    """Every person's read headers: the deleter, the other parent and the caregiver."""
    return {who: {"X-Test-Owner": who, "X-Baby-Client": "3"} for who in ("owner", "other", "caregiver")}


async def test_a_deleted_moment_is_wiped_everywhere_and_kept_only_for_her(fam):
    record, files = await moment(fam)
    await delete(fam, fam.h, record)
    # The row and files look exactly as a delete always left them, so every read path and every older build sees that.
    async with fam.api.sessions() as db:
        row = await db.get(BabyRecord, UUID(record["id"]))
        assert (row.title, row.body, row.data, row.child_id) == ("", "", {}, None) and row.deleted_at is not None
        assert {(await db.get(BabyAttachment, UUID(value))).state for value in files} == {"deleted"}
    for who, headers in reads(fam).items():
        assert (await fam.c.get(f"{API}/records/{record['id']}", headers=headers)).status_code == 404
        listing = (await fam.c.get(API + "/records", headers=headers, params={"kind": "journal"})).json()["items"]
        assert record["id"] not in {item["id"] for item in listing}
        assert not (await fam.c.get(API + "/search", headers=headers, params={"q": "splashed"})).json()["items"]
        for value in files:
            assert (await fam.c.get(f"{API}/attachments/{value}/metadata", headers=headers)).status_code == 404
            assert (await fam.c.get(f"{API}/attachments/{value}", headers=headers)).status_code == 404
        exported = await fam.c.get(API + "/export", headers=headers)
        assert "splashed" not in exported.text and "First bath" not in exported.text
        changes = (await fam.c.get(API + "/changes", headers=headers)).json()
        texts = json.dumps(changes)
        assert "splashed" not in texts and "First bath" not in texts
    # Only she has it in Recently Deleted, with its photos.
    mine = await listed(fam, reads(fam)["owner"])
    assert [(item["kind"], item["entry"]["title"], item["entry"]["moment"]) for item in mine] == [("entry", "First bath", True)]
    assert [file["id"] for file in mine[0]["files"]] == files
    assert await listed(fam, reads(fam)["other"]) == [] and await listed(fam, reads(fam)["caregiver"]) == []
    for who in ("other", "caregiver"):
        assert (await fam.c.get(f"{API}/trash/{mine[0]['id']}/files/{files[0]}", headers=reads(fam)[who])).status_code == 404
        h = {"other": fam.ho, "caregiver": fam.hc}[who]
        assert (await fam.c.post(f"{API}/trash/{mine[0]['id']}/restore", headers=h)).status_code == 404
        assert (await fam.c.delete(f"{API}/trash/{mine[0]['id']}", headers=h)).status_code == 404
    thumb = await fam.c.get(f"{API}/trash/{mine[0]['id']}/files/{files[0]}", headers=reads(fam)["owner"], params={"size": "thumb"})
    assert thumb.status_code == 200 and thumb.headers["cache-control"] == "private, no-store"
    # Its files are erased in 30 days, not now.
    item = (await held(fam))[0]
    job = await job_of(fam, item)
    assert job.status == "queued" and job.next_attempt_at == item.purge_after == item.deleted_at + timedelta(days=30)
    assert sorted(prefix.split("/")[3] for prefix in job.storage_prefixes) == sorted(files)


async def test_restore_brings_the_moment_and_its_photos_back_for_the_family(fam):
    record, files = await moment(fam)
    await delete(fam, fam.h, record)
    item = (await listed(fam, reads(fam)["owner"]))[0]
    restored = await fam.c.post(f"{API}/trash/{item['id']}/restore", headers=fam.h)
    assert restored.status_code == 200, restored.text
    back = restored.json()["record"]
    assert (back["title"], back["body"], back["data"]["attachment_ids"], back["revision"]) == ("First bath", "She splashed", files, 3)
    other = await fam.c.get(f"{API}/records/{record['id']}", headers=reads(fam)["other"])
    assert other.status_code == 200 and other.json()["data"]["attachment_ids"] == files
    assert (await fam.c.get(f"{API}/attachments/{files[0]}", headers=reads(fam)["other"])).status_code == 200
    # A caregiver still doesn't see a moment nobody showed them.
    assert (await fam.c.get(f"{API}/records/{record['id']}", headers=reads(fam)["caregiver"])).status_code == 404
    changes = (await fam.c.get(API + "/changes", headers=reads(fam)["other"])).json()
    assert any(entry.get("id") == record["id"] and not entry.get("removed") for page in changes["spaces"] for entry in page["items"])
    assert await held(fam) == [] and await listed(fam, reads(fam)["owner"]) == []
    async with fam.api.sessions() as db:
        jobs = list(await db.scalars(select(DeletionCleanupJob).where(DeletionCleanupJob.kind == "baby_media",
            DeletionCleanupJob.next_attempt_at > now() + timedelta(days=1))))
        assert jobs == []
    # A second restore of the same item is gone.
    assert (await fam.c.post(f"{API}/trash/{item['id']}/restore", headers=fam.h)).status_code == 404


async def test_a_removed_photo_goes_back_on_its_entry(fam):
    record, files = await moment(fam)
    taken = await fam.c.patch(f"{API}/records/{record['id']}", headers=fam.h,
                              json={"revision": 1, "data": {**record["data"], "attachment_ids": files[:1]}})
    assert taken.status_code == 200, taken.text
    items = await listed(fam, reads(fam)["owner"])
    assert [(item["kind"], [file["id"] for file in item["files"]], item["record_id"]) for item in items] == [("file", files[1:], record["id"])]
    assert (await fam.c.get(f"{API}/attachments/{files[1]}", headers=reads(fam)["other"])).status_code == 404
    restored = await fam.c.post(f"{API}/trash/{items[0]['id']}/restore", headers=fam.h)
    assert restored.status_code == 200, restored.text
    assert restored.json()["record"]["data"]["attachment_ids"] == files
    assert (await fam.c.get(f"{API}/attachments/{files[1]}", headers=reads(fam)["other"])).status_code == 200


async def test_a_photo_whose_moment_she_also_deleted_brings_the_moment_back(fam):
    record, files = await moment(fam)
    taken = await fam.c.patch(f"{API}/records/{record['id']}", headers=fam.h,
                              json={"revision": 1, "data": {**record["data"], "attachment_ids": files[:1]}})
    await delete(fam, fam.h, taken.json())
    photo = next(item for item in await listed(fam, reads(fam)["owner"]) if item["kind"] == "file")
    restored = await fam.c.post(f"{API}/trash/{photo['id']}/restore", headers=fam.h)
    assert restored.status_code == 200, restored.text
    assert (restored.json()["record"]["id"], restored.json()["record"]["data"]["attachment_ids"]) == (record["id"], files)
    assert await held(fam) == []


async def test_a_photo_whose_moment_is_gone_comes_back_as_its_own_moment(fam):
    record, files = await moment(fam)
    taken = await fam.c.patch(f"{API}/records/{record['id']}", headers=fam.h,
                              json={"revision": 1, "data": {**record["data"], "attachment_ids": files[:1]}})
    # The other parent deleted the moment: it's in their Recently Deleted, not hers.
    await delete(fam, fam.ho, taken.json())
    photo = (await listed(fam, reads(fam)["owner"]))[0]
    restored = await fam.c.post(f"{API}/trash/{photo['id']}/restore", headers=fam.h)
    assert restored.status_code == 200, restored.text
    new = restored.json()["record"]
    assert new["id"] != record["id"] and new["space_id"] == str(fam.family)
    assert (new["kind"], new["data"], new["title"]) == ("journal", {"moment": True, "attachment_ids": files[1:]}, "")
    # The other parent's deleted moment is still theirs alone.
    assert [item["record_id"] for item in await listed(fam, reads(fam)["other"])] == [record["id"]]


async def test_purge_after_thirty_days_with_an_injected_clock(fam, monkeypatch):
    record, files = await moment(fam)
    await delete(fam, fam.h, record)
    item = (await held(fam))[0]
    day29, day30 = item.deleted_at + timedelta(days=29), item.deleted_at + timedelta(days=30)
    async with fam.api.sessions() as db:
        assert await purge_due(db, at=day29) == 0
    monkeypatch.setattr(trash, "now", lambda: day30)
    assert await listed(fam, reads(fam)["owner"]) == []
    assert (await fam.c.post(f"{API}/trash/{item.id}/restore", headers=fam.h)).status_code == 404
    async with fam.api.sessions() as db:
        assert await purge_due(db, at=day30) == 1
        assert await purge_due(db, at=day30) == 0
    assert await held(fam) == []
    # The files' own cleanup came due at the same moment, with or without the sweep.
    assert (await job_of(fam, item)).next_attempt_at == day30


async def test_restore_after_its_cleanup_started_is_too_late(fam):
    record, _ = await moment(fam)
    await delete(fam, fam.h, record)
    item = (await held(fam))[0]
    async with fam.api.sessions() as db:
        (await db.get(DeletionCleanupJob, item.cleanup_job_id)).status = "processing"
        await db.commit()
    assert (await fam.c.post(f"{API}/trash/{item.id}/restore", headers=fam.h)).status_code == 410
    async with fam.api.sessions() as db:
        assert (await db.get(BabyRecord, UUID(record["id"]))).deleted_at is not None


async def test_delete_now_erases_at_once(fam):
    record, _ = await moment(fam)
    await delete(fam, fam.h, record)
    item = (await held(fam))[0]
    assert (await fam.c.delete(f"{API}/trash/{item.id}", headers=fam.h)).status_code == 204
    assert await held(fam) == []
    assert (await job_of(fam, item)).next_attempt_at <= now()


async def test_care_logs_and_events_are_deleted_at_once_as_before(fam):
    child = (await fam.c.post(API + "/children", headers=fam.h, json={"name": "K"})).json()
    feed = await save(fam, fam.h, "feeding", child_id=child["id"], data={"method": "bottle", "amount": 60, "unit": "ml"})
    await delete(fam, fam.h, feed)
    assert await held(fam) == [] and await listed(fam, reads(fam)["owner"]) == []


async def test_leaving_the_family_erases_what_she_deleted_there(fam):
    record, _ = await moment(fam, fam.ho, uploader="other")
    await delete(fam, fam.ho, record)
    item = (await held(fam))[0]
    assert (await fam.c.post(f"{API}/family/{fam.family}/leave", headers=fam.ho)).status_code == 200
    assert await held(fam) == []
    assert (await job_of(fam, item)).next_attempt_at <= now()


async def test_a_removed_member_cant_restore_and_their_deletes_go(fam):
    record, _ = await moment(fam, fam.ho, uploader="other")
    await delete(fam, fam.ho, record)
    assert (await fam.c.delete(f"{API}/family/{fam.family}/members/other", headers=fam.h)).status_code == 200
    assert await held(fam) == []
    assert (await fam.c.get(API + "/trash", headers=reads(fam)["other"])).json()["items"] == []


async def test_erasing_baby_data_wipes_her_recently_deleted_at_once(fam):
    personal = {**fam.h, "X-Baby-Space": str(fam.personal)}
    note = await save(fam, personal, title="Private", body="Just mine")
    await delete(fam, personal, note)
    family_note, _ = await moment(fam)
    await delete(fam, fam.h, family_note)
    assert len(await held(fam)) == 2
    assert (await fam.c.delete(f"{API}/family/{fam.family}/members/other", headers=fam.h)).status_code == 200
    assert (await fam.c.delete(f"{API}/family/{fam.family}", headers=fam.h)).status_code == 200
    erase = await fam.c.delete(API + "/data?generation=1", headers={**fam.h, "X-Baby-Space": str(fam.personal)})
    assert erase.status_code == 200, erase.text
    assert await held(fam) == []


async def test_deleting_the_account_wipes_her_recently_deleted_at_once(fam):
    record, _ = await moment(fam, fam.ho, uploader="other")
    await delete(fam, fam.ho, record)
    item = (await held(fam))[0]
    assert (await fam.c.delete("/api/users/me", headers={"X-Test-Owner": "other"})).status_code in {200, 202, 204}
    assert await held(fam) == []
    job = await job_of(fam, item)
    assert job is None or job.next_attempt_at <= now() or job.status != "queued"


async def test_a_caregiver_sees_only_their_own_photos_and_parents_never_see_theirs(fam):
    child = (await fam.c.post(API + "/children", headers=fam.h, json={"name": "K"})).json()
    parents = await recheck.upload(fam.api, fam.family, "owner")
    milestone = await save(fam, fam.h, "milestone", title="Smiles", child_id=child["id"],
                           data={"milestone_id": "2m-social-1", "attachment_ids": [parents]})
    own = await recheck.upload(fam.api, fam.family, "caregiver")
    added = await fam.c.patch(f"{API}/records/{milestone['id']}", headers=fam.hc,
                              json={"revision": 1, "data": {"milestone_id": "2m-social-1", "attachment_ids": [own]}})
    assert added.status_code == 200, added.text
    await delete(fam, fam.hc, {"id": milestone["id"], "revision": 2})
    theirs = await listed(fam, reads(fam)["caregiver"])
    assert [file["id"] for file in theirs[0]["files"]] == [own]
    assert (await fam.c.get(f"{API}/trash/{theirs[0]['id']}/files/{parents}", headers=reads(fam)["caregiver"])).status_code == 404
    assert await listed(fam, reads(fam)["owner"]) == [] and await listed(fam, reads(fam)["other"]) == []
    restored = await fam.c.post(f"{API}/trash/{theirs[0]['id']}/restore", headers=fam.hc)
    assert restored.status_code == 200, restored.text
    # The parents' photo is back on it for the parents; the caregiver still reads only their own.
    assert restored.json()["record"]["data"]["attachment_ids"] == [own]
    parent_view = await fam.c.get(f"{API}/records/{milestone['id']}", headers=reads(fam)["owner"])
    assert sorted(parent_view.json()["data"]["attachment_ids"]) == sorted([parents, own])


async def test_a_parent_made_caregiver_no_longer_sees_their_deleted_moment(fam):
    record, _ = await moment(fam, fam.ho, uploader="other")
    await delete(fam, fam.ho, record)
    async with fam.api.sessions() as db:
        await db.execute(text("UPDATE baby_space_members SET role='caregiver' WHERE app_user_id='other'"))
        await db.commit()
    assert await listed(fam, reads(fam)["other"]) == []
    item = (await held(fam))[0]
    assert (await fam.c.post(f"{API}/trash/{item.id}/restore", headers=fam.ho)).status_code == 404


async def test_a_delete_from_an_older_build_is_kept_and_the_routes_stay_client_3(fam):
    record, _ = await moment(fam)
    older = {"X-Test-Owner": "owner", "X-Baby-Client": "2", "X-Baby-Generation": "1"}
    personal = await save(fam, older, title="Older", body="From build 61")
    await delete(fam, older, personal)
    assert {item["entry"]["title"] for item in await listed(fam, reads(fam)["owner"])} == {"Older"}
    assert (await fam.c.get(API + "/trash", headers={"X-Test-Owner": "owner", "X-Baby-Client": "2"})).status_code == 404
    boot = (await fam.c.get(API + "/bootstrap", headers={"X-Test-Owner": "owner", "X-Baby-Client": "3"})).json()
    assert boot["recently_deleted"] == {"days": 30}


async def test_restore_never_reaches_into_another_space(fam):
    record, _ = await moment(fam)
    await delete(fam, fam.h, record)
    item = (await held(fam))[0]
    wrong = {**fam.h, "X-Baby-Space": str(fam.personal)}
    assert (await fam.c.post(f"{API}/trash/{item.id}/restore", headers=wrong)).status_code == 422
    unknown = await fam.c.post(f"{API}/trash/{uuid4()}/restore", headers=fam.h)
    assert unknown.status_code == 404


async def test_before_072_deletes_go_at_once(fam):
    await importlib.import_module("migrations.072_add_baby_recently_deleted").revert_migration(migration_engine=fam.api.engine)
    record, files = await moment(fam)
    await delete(fam, fam.h, record)
    async with fam.api.sessions() as db:
        assert not await trash.table_exists(db)
        jobs = list(await db.scalars(select(DeletionCleanupJob).where(DeletionCleanupJob.kind == "baby_media",
                                                                       DeletionCleanupJob.next_attempt_at.is_(None))))
        assert {prefix for job in jobs for prefix in job.storage_prefixes if any(value in prefix for value in files)}
    boot = (await fam.c.get(API + "/bootstrap", headers={"X-Test-Owner": "owner", "X-Baby-Client": "3"})).json()
    assert "recently_deleted" not in boot
    assert (await fam.c.get(API + "/trash", headers=reads(fam)["owner"])).status_code == 404


async def test_migration_is_idempotent_and_reverts(fam):
    migration = importlib.import_module("migrations.072_add_baby_recently_deleted")
    await migration.run_migration(configured=fam.api.settings, migration_engine=fam.api.engine)
    await migration.revert_migration(migration_engine=fam.api.engine)
    async with fam.api.sessions() as db:
        assert not await trash.table_exists(db)
    record, _ = await moment(fam)
    await delete(fam, fam.h, record)
    await migration.run_migration(configured=fam.api.settings, migration_engine=fam.api.engine)
    async with fam.api.sessions() as db:
        assert await trash.table_exists(db)
