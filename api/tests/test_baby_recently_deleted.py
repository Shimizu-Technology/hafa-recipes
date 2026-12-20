"""Recently Deleted (docs/hafa-baby/RECENTLY-DELETED.md): a family's parents see what anyone deleted there, a caregiver
only their own milestone deletions, and a personal space only its owner."""
import importlib
import json
from datetime import timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import event, select, text

from app.domains.baby import trash
from app.domains.baby.lifecycle import now
from app.domains.baby.models import BabyAttachment, BabyChild, BabyImport, BabyRecord, BabySpace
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


async def test_a_deleted_moment_is_wiped_everywhere_and_kept_for_both_parents(fam):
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
    # Both parents have it in Recently Deleted, with its photos; the caregiver never sees a parent's.
    mine = await listed(fam, reads(fam)["owner"])
    assert [(item["kind"], item["entry"]["title"], item["entry"]["moment"]) for item in mine] == [("entry", "First bath", True)]
    assert [file["id"] for file in mine[0]["files"]] == files
    assert await listed(fam, reads(fam)["other"]) == mine and await listed(fam, reads(fam)["caregiver"]) == []
    assert (await fam.c.get(f"{API}/trash/{mine[0]['id']}/files/{files[0]}", headers=reads(fam)["other"])).status_code == 200
    assert (await fam.c.get(f"{API}/trash/{mine[0]['id']}/files/{files[0]}", headers=reads(fam)["caregiver"])).status_code == 404
    assert (await fam.c.post(f"{API}/trash/{mine[0]['id']}/restore", headers=fam.hc)).status_code == 404
    assert (await fam.c.delete(f"{API}/trash/{mine[0]['id']}", headers=fam.hc)).status_code == 404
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


@pytest.mark.parametrize("deleter", ["owner", "other"])
async def test_a_photo_whose_moment_was_deleted_never_brings_the_moment_back(fam, deleter):
    record, files = await moment(fam)
    taken = await fam.c.patch(f"{API}/records/{record['id']}", headers=fam.h,
                              json={"revision": 1, "data": {**record["data"], "attachment_ids": files[:1]}})
    await delete(fam, {"owner": fam.h, "other": fam.ho}[deleter], taken.json())
    photo = next(item for item in await listed(fam, reads(fam)["owner"]) if item["kind"] == "file")
    refused = await fam.c.post(f"{API}/trash/{photo['id']}/restore", headers=fam.h)
    assert (refused.status_code, refused.json()["detail"]) == (409, {"code": "restricted_only", "reason": "deleted"})
    # Nothing moved: the moment stays deleted and both items keep their own expiry.
    before = {row.id: row.purge_after for row in await held(fam)}
    async with fam.api.sessions() as db:
        assert (await db.get(BabyRecord, UUID(record["id"]))).deleted_at is not None
    alone = await fam.c.post(f"{API}/trash/{photo['id']}/restore", headers=fam.h, json={"to": "restricted"})
    assert alone.status_code == 200, alone.text
    new = alone.json()["record"]
    assert new["id"] != record["id"] and new["child_id"] is None
    recovered, = new["data"]["attachment_ids"]
    assert recovered not in files
    assert (new["title"], new["data"]) == ("Recovered photo", {"private_recovery": True, "attachment_ids": [recovered]})
    async with fam.api.sessions() as db:
        assert (await db.get(BabyRecord, UUID(record["id"]))).deleted_at is not None
    left = await held(fam)
    assert [(row.kind, row.purge_after) for row in left] == [("entry", before[left[0].id])]
    # The whole moment can still come back on its own, without the photo now on the recovered entry.
    back = await fam.c.post(f"{API}/trash/{left[0].id}/restore", headers=fam.h)
    assert back.status_code == 200, back.text
    assert back.json()["record"]["data"]["attachment_ids"] == files[:1]


async def test_a_photo_whose_moment_is_gone_comes_back_only_as_a_restricted_entry(fam):
    record, files = await moment(fam)
    taken = await fam.c.patch(f"{API}/records/{record['id']}", headers=fam.h,
                              json={"revision": 1, "data": {**record["data"], "attachment_ids": files[:1]}})
    # The other parent deleted the moment and erased it at once.
    await delete(fam, fam.ho, taken.json())
    entry = next(item for item in await listed(fam, reads(fam)["other"]) if item["kind"] == "entry")
    assert (await fam.c.delete(f"{API}/trash/{entry['id']}", headers=fam.ho)).status_code == 204
    photo = (await listed(fam, reads(fam)["owner"]))[0]
    refused = await fam.c.post(f"{API}/trash/{photo['id']}/restore", headers=fam.h)
    assert (refused.status_code, refused.json()["detail"]) == (409, {"code": "restricted_only", "reason": "deleted"})
    restored = await fam.c.post(f"{API}/trash/{photo['id']}/restore", headers=fam.h, json={"to": "restricted"})
    assert restored.status_code == 200, restored.text
    new = restored.json()["record"]
    assert new["id"] != record["id"] and new["space_id"] == str(fam.family)
    recovered, = new["data"]["attachment_ids"]
    assert recovered not in files
    assert (new["kind"], new["data"], new["title"]) == ("journal", {"private_recovery": True, "attachment_ids": [recovered]}, "Recovered photo")
    # Not a moment, so never shown to a caregiver or in Moments.
    assert (await fam.c.get(f"{API}/records/{new['id']}", headers=reads(fam)["caregiver"])).status_code == 404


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


@pytest.mark.parametrize("started", ["processing", "attempted", "due"])
async def test_restore_after_its_cleanup_started_is_too_late(fam, started):
    record, files = await moment(fam)
    await delete(fam, fam.h, record)
    item = (await held(fam))[0]
    async with fam.api.sessions() as db:
        job = await db.get(DeletionCleanupJob, item.cleanup_job_id)
        if started == "processing":
            job.status = "processing"
        elif started == "attempted":
            job.attempt_count = 1
        else:
            job.next_attempt_at = now() - timedelta(seconds=1)
        await db.commit()
    picture = await fam.c.get(f"{API}/trash/{item.id}/files/{files[0]}", headers=reads(fam)["owner"])
    assert picture.status_code == 404
    late = await fam.c.post(f"{API}/trash/{item.id}/restore", headers=fam.h)
    assert (late.status_code, late.json()["detail"]) == (410, {"code": "erased"})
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


async def test_a_deleted_diaper_keeps_only_its_photos_for_the_parents(fam):
    """#1241: the diaper goes for good, its photos stay 30 days for either parent, and come back only on their own."""
    child = (await fam.c.post(API + "/children", headers=fam.h, json={"name": "K"})).json()
    files = [await recheck.upload(fam.api, fam.family, "owner") for _ in range(2)]
    diaper = await save(fam, fam.h, "diaper", child_id=child["id"], data={"type": "dirty", "attachment_ids": files})
    await delete(fam, fam.h, diaper)
    items = await held(fam)
    assert len(items) == 2 and len({item.cleanup_job_id for item in items}) == 2
    for item in items:
        assert (item.kind, item.snapshot["deleted_entry"], item.snapshot["parents"]) == ("file", True, True)
        assert (await job_of(fam, item)).next_attempt_at == item.purge_after == item.deleted_at + timedelta(days=30)
    for who in ("owner", "other"):
        listed_items = await listed(fam, reads(fam)[who])
        assert [entry["files"][0]["id"] for entry in listed_items] == files
        for shown in listed_items:
            assert (shown["entry"]["kind"], shown["entry"]["deleted"], shown["entry"]["child_id"]) == ("diaper", True, child["id"])
            assert len(shown["files"]) == 1 and "deleted_by" not in shown
            path = f"{API}/trash/{shown['id']}/files/{shown['files'][0]['id']}?size=thumb"
            assert (await fam.c.get(path, headers=reads(fam)[who])).status_code == 200
    assert await listed(fam, reads(fam)["caregiver"]) == []
    for item in items:
        refused = await fam.c.post(f"{API}/trash/{item.id}/restore", headers=fam.h)
        assert refused.status_code == 409 and refused.json()["detail"] == {"code": "restricted_only", "reason": "deleted"}
        kept = await restore_photo(fam, item, to="restricted")
        assert kept.status_code == 200, kept.text
        new = kept.json()["record"]
        assert (new["kind"], new["child_id"], new["data"]["private_recovery"], len(new["data"]["attachment_ids"])) == ("journal", None, True, 1)
    async with fam.api.sessions() as db:
        assert (await db.get(BabyRecord, UUID(diaper["id"]))).deleted_at is not None
    assert await held(fam) == []


@pytest.mark.parametrize("later", [False, True])
async def test_deleted_diaper_marks_birth_day_photos_as_original_only(fam, later):
    fam.api.settings.baby_shared_photo_holds_enabled = True
    child = (await fam.c.post(API + "/children", headers=fam.h, json={"name": "K"})).json()
    photo = await recheck.upload(fam.api, fam.family, "owner")
    diaper = await save(fam, fam.h, "diaper", child_id=child["id"], data={"type": "wet", "attachment_ids": [photo]})
    if later:
        await save(fam, fam.h, data={"moment": True, "attachment_ids": [photo]})
        await delete(fam, fam.h, diaper)
        assert not (await listed(fam, reads(fam)["owner"]))[0]["entry"].get("original_only")
    await save(fam, fam.h, child_id=child["id"], data={"birth_step": "check", "check": {}, "attachment_ids": [photo]})
    if not later:
        await delete(fam, fam.h, diaper)
    shown, = await listed(fam, reads(fam)["owner"])
    assert shown["entry"]["original_only"] is True
    item, = await held(fam)
    refused = await restore_photo(fam, item, to="restricted")
    assert refused.json()["detail"]["code"] == "stays_on_entry"
    assert await stored(fam, photo)


@pytest.mark.parametrize("shared_holds", [False, True])
async def test_late_birth_day_link_does_not_trap_other_deleted_diaper_photos(fam, shared_holds):
    fam.api.settings.baby_shared_photo_holds_enabled = shared_holds
    child = await child_named(fam, "K")
    photo, other, only = [await recheck.upload(fam.api, fam.family, "owner") for _ in range(3)]
    await save(fam, fam.h, data={"moment": True, "attachment_ids": [photo, other]})
    diaper = await save(fam, fam.h, "diaper", child_id=child, data={"type": "wet", "attachment_ids": [photo, only, other]})
    if not shared_holds:
        refused = await fam.c.delete(f"{API}/records/{diaper['id']}?revision=1", headers=fam.h)
        assert refused.status_code == 409 and refused.json()["detail"]["code"] == "recovery_unavailable"
        assert await held(fam) == [] and await entry_photos(fam, diaper) == [photo, only, other]
        fam.api.settings.baby_shared_photo_holds_enabled = True
    await delete(fam, fam.h, diaper)
    await save(fam, fam.h, child_id=child, data={"birth_step": "check", "check": {}, "attachment_ids": [photo]})
    visible = await listed(fam, reads(fam)["owner"])
    expected = {only: False, other: False, photo: True}
    assert all(len(item["files"]) == 1 for item in visible)
    assert {item["files"][0]["id"]: bool(item["entry"].get("original_only")) for item in visible} == expected
    assert await listed(fam, reads(fam)["caregiver"]) == []
    for item in await held(fam):
        restored = await restore_photo(fam, item, to="restricted")
        if item.attachment_ids == [photo]:
            assert restored.status_code == 409 and restored.json()["detail"]["code"] == "stays_on_entry"
        else:
            assert restored.status_code == 200, restored.text
            data = restored.json()["record"]["data"]
            assert data["private_recovery"] and len(data["attachment_ids"]) == 1
    assert await stored(fam, photo) and await stored(fam, other)


async def test_revived_photo_cannot_block_recovery_of_another_retired_photo(fam):
    fam.api.settings.baby_shared_photo_holds_enabled = True
    child = await child_named(fam, "K")
    photo, only = [await recheck.upload(fam.api, fam.family, "owner") for _ in range(2)]
    moment = await save(fam, fam.h, data={"moment": True, "attachment_ids": [photo]})
    diaper = await save(fam, fam.h, "diaper", child_id=child, data={"type": "wet", "attachment_ids": [photo, only]})
    await delete(fam, fam.h, moment)
    earlier, = await held(fam)
    await delete(fam, fam.h, diaper)
    async with fam.api.sessions() as db:
        assert (await db.get(BabyAttachment, UUID(photo))).state == "deleted"
    assert (await fam.c.post(f"{API}/trash/{earlier.id}/restore", headers=fam.h)).status_code == 200
    await save(fam, fam.h, child_id=child, data={"birth_step": "check", "check": {}, "attachment_ids": [photo]})
    protected, ordinary = await listed(fam, reads(fam)["owner"])
    assert protected["entry"]["original_only"] and not ordinary["entry"].get("original_only")
    by_photo = {item.attachment_ids[0]: item for item in await held(fam)}
    blocked = await restore_photo(fam, by_photo[photo], to="restricted")
    assert blocked.status_code == 409 and blocked.json()["detail"]["code"] == "stays_on_entry"
    kept = await restore_photo(fam, by_photo[only], to="restricted")
    assert kept.status_code == 200 and kept.json()["record"]["data"]["private_recovery"]
    remaining, = await held(fam)
    assert remaining.attachment_ids == [photo] and remaining.purge_after == by_photo[photo].purge_after


async def test_a_deleted_visit_keeps_its_photos_and_its_papers_go_as_before(fam):
    photo, paper = [await recheck.upload(fam.api, fam.family, "owner") for _ in range(2)]
    async with fam.api.sessions() as db:
        (await db.get(BabyAttachment, UUID(paper))).mime_type = "application/pdf"
        await db.commit()
    visit = await save(fam, fam.h, "event", title="Checkup",
                       data={"category": "appointment", "timezone": "Pacific/Guam", "attachment_ids": [photo, paper]})
    await delete(fam, fam.h, visit)
    item, = await held(fam)
    assert (item.kind, item.attachment_ids, item.snapshot["kind"]) == ("file", [photo], "event")
    async with fam.api.sessions() as db:
        assert {key: (await db.get(BabyAttachment, UUID(key))).state for key in (photo, paper)} == {photo: "deleted", paper: "deleted"}
        jobs = list(await db.scalars(select(DeletionCleanupJob).where(DeletionCleanupJob.kind == "baby_media")))
    due_now = {prefix for job in jobs if job.next_attempt_at is None or job.next_attempt_at <= now()
               for prefix in job.storage_prefixes}
    assert any(paper in prefix for prefix in due_now) and not any(photo in prefix for prefix in due_now)


async def test_a_caregivers_delete_is_the_same_with_or_without_the_parents_hidden_photos(fam):
    fam.api.settings.baby_shared_photo_holds_enabled = True
    child = (await fam.c.post(API + "/children", headers=fam.h, json={"name": "K"})).json()
    photo = await recheck.upload(fam.api, fam.family, "owner")
    plain = await save(fam, fam.h, "diaper", child_id=child["id"], data={"type": "wet"})
    pictured = await save(fam, fam.h, "diaper", child_id=child["id"], data={"type": "wet", "attachment_ids": [photo]})
    answers = []
    for record in (plain, pictured):
        seen = await fam.c.get(f"{API}/records/{record['id']}", headers=fam.hc)
        gone = await fam.c.delete(f"{API}/records/{record['id']}?revision={seen.json()['revision']}", headers=fam.hc)
        answers.append((gone.status_code, gone.content))
    assert answers == [(204, b"")] * 2
    item, = await held(fam)
    assert (item.deleted_by, item.attachment_ids, item.snapshot["parents"]) == ("caregiver", [photo], True)
    assert await listed(fam, reads(fam)["caregiver"]) == []
    for path in (f"/trash/{item.id}/files/{photo}", f"/attachments/{photo}"):
        assert (await fam.c.get(API + path, headers=reads(fam)["caregiver"])).status_code == 404
    assert (await fam.c.post(f"{API}/trash/{item.id}/restore", headers=fam.hc)).status_code == 404
    assert (await fam.c.delete(f"{API}/trash/{item.id}", headers=fam.hc)).status_code == 404
    # Only the parents recover it, and nothing says who deleted the diaper.
    shown, = await listed(fam, reads(fam)["other"])
    assert shown["entry"]["deleted"] is True and "deleted_by" not in shown
    assert (await restore_photo(fam, item, headers=fam.ho, to="restricted")).status_code == 200


@pytest.mark.parametrize("reference", ["moment", "import"])
async def test_paused_shared_recovery_refuses_without_disclosing_hidden_photos(fam, reference):
    fam.api.settings.baby_shared_photo_holds_enabled = False
    photo = await recheck.upload(fam.api, fam.family, "owner")
    if reference == "moment":
        await save(fam, fam.h, data={"moment": True, "attachment_ids": [photo]})
    else:
        async with fam.api.sessions() as db:
            db.add(BabyImport(app_user_id="owner", space_id=fam.family, generation=1, consent_epoch=1,
                              creation_hash="a" * 64, request={"attachment_ids": [photo]}, record_id=uuid4(), status="queued"))
            await db.commit()
    pictured = await save(fam, fam.h, "diaper", data={"type": "wet", "attachment_ids": [photo]})
    plain = await save(fam, fam.h, "diaper", data={"type": "wet"})
    for headers, row in ((fam.hc, plain), (fam.hc, pictured), (fam.h, pictured)):
        result = await fam.c.delete(f"{API}/records/{row['id']}?revision=1", headers=headers)
        assert (result.status_code, result.json()["detail"]) == (409, {"code": "recovery_unavailable"})
    assert await held(fam) == [] and await entry_photos(fam, pictured) == [photo]
    await delete(fam, fam.h, plain)
    fam.api.settings.baby_shared_photo_holds_enabled = True
    await delete(fam, fam.hc, pictured)
    item, = await held(fam)
    assert item.snapshot["shared"] == [photo] and item.cleanup_job_id is None
    assert await listed(fam, reads(fam)["caregiver"]) == []


async def test_paused_shared_recovery_covers_every_photo_capable_caregiver_delete(fam):
    from app.domains.baby.access import CAREGIVER_KINDS, HIDDEN_PHOTO_KINDS
    from app.domains.baby.schemas import DATA_MODELS

    # A kind gaining photo support must protect even a hidden link before allowing caregiver deletes.
    for kind in CAREGIVER_KINDS - trash.KEPT_KINDS:
        if "attachment_ids" in DATA_MODELS[kind].model_fields:
            assert kind in HIDDEN_PHOTO_KINDS

    fam.api.settings.baby_shared_photo_holds_enabled = False
    photo = await recheck.upload(fam.api, fam.family, "owner")
    await save(fam, fam.h, data={"moment": True, "attachment_ids": [photo]})
    # Only a bottle holds a feed's photos (#1242), so a nursing feed hints at none and a caregiver still deletes it.
    nursing = {"method": "breast", "side": "left"}
    pictured = await fam.c.post(f"{API}/records", headers=fam.h, json=shared.payload(
        "feeding", data={**nursing, "attachment_ids": [photo]}))
    assert pictured.status_code == 422, pictured.text
    plain = await save(fam, fam.h, "feeding", data=nursing)
    await delete(fam, fam.hc, plain)


async def test_without_recovery_a_photographed_log_is_never_deleted(fam):
    await importlib.import_module("migrations.072_add_baby_recently_deleted").revert_migration(migration_engine=fam.api.engine)
    photo = await recheck.upload(fam.api, fam.family, "owner")
    diaper = await save(fam, fam.h, "diaper", data={"type": "wet", "attachment_ids": [photo]})
    plain = await save(fam, fam.h, "diaper", data={"type": "wet"})
    refused = await fam.c.delete(f"{API}/records/{diaper['id']}?revision=1", headers=fam.h)
    assert refused.status_code == 409 and refused.json()["detail"] == {"code": "recovery_unavailable"}
    # A caregiver is refused alike, photos or not, so the answer never hints at hidden ones.
    for record in (plain, diaper):
        caregiver = await fam.c.delete(f"{API}/records/{record['id']}?revision=1", headers=fam.hc)
        assert caregiver.status_code == 409 and caregiver.json()["detail"] == {"code": "recovery_unavailable"}
    # A bottle too, pictured or not (#1242).
    bottle = {"method": "bottle", "amount": 60, "unit": "ml"}
    for data in (bottle, {**bottle, "attachment_ids": [await recheck.upload(fam.api, fam.family, "owner")]}):
        feed = await save(fam, fam.h, "feeding", data=data)
        refused = await fam.c.delete(f"{API}/records/{feed['id']}?revision=1", headers=fam.hc)
        assert refused.status_code == 409 and refused.json()["detail"] == {"code": "recovery_unavailable"}
    feed = await save(fam, fam.h, "feeding", data={"method": "breast", "side": "left"})
    await delete(fam, fam.hc, feed)
    await delete(fam, fam.h, plain)
    async with fam.api.sessions() as db:
        assert (await db.get(BabyRecord, UUID(diaper["id"]))).deleted_at is None
        assert (await db.get(BabyAttachment, UUID(photo))).state == "ready"


async def test_a_parent_can_still_erase_a_deleted_diapers_photos_at_once(fam):
    photo = await recheck.upload(fam.api, fam.family, "owner")
    diaper = await save(fam, fam.h, "diaper", data={"type": "dirty", "attachment_ids": [photo]})
    await delete(fam, fam.h, diaper)
    item, = await held(fam)
    assert (await fam.c.delete(f"{API}/trash/{item.id}", headers=fam.ho)).status_code == 204
    assert await held(fam) == []
    assert (await job_of(fam, item)).next_attempt_at <= now()


async def test_leaving_the_family_ends_her_view_and_the_family_keeps_it(fam):
    record, files = await moment(fam, fam.ho, uploader="other")
    await delete(fam, fam.ho, record)
    item = (await held(fam))[0]
    assert (await fam.c.post(f"{API}/family/{fam.family}/leave", headers=fam.ho)).status_code == 200
    assert (await fam.c.get(API + "/trash", headers=reads(fam)["other"])).json()["items"] == []
    assert (await fam.c.get(f"{API}/trash/{item.id}/files/{files[0]}", headers=reads(fam)["other"])).status_code == 404
    # Her entries stay the family's, and so does what she deleted there: the other parent can still take it back.
    assert [entry["id"] for entry in await listed(fam, reads(fam)["owner"])] == [str(item.id)]
    assert (await job_of(fam, item)).next_attempt_at == item.purge_after
    restored = await fam.c.post(f"{API}/trash/{item.id}/restore", headers=fam.h)
    assert restored.status_code == 200 and restored.json()["record"]["data"]["attachment_ids"] == files


async def test_a_removed_member_cant_see_or_restore_what_the_family_keeps(fam):
    record, _ = await moment(fam, fam.ho, uploader="other")
    await delete(fam, fam.ho, record)
    item = (await held(fam))[0]
    assert (await fam.c.delete(f"{API}/family/{fam.family}/members/other", headers=fam.h)).status_code == 200
    assert (await fam.c.get(API + "/trash", headers=reads(fam)["other"])).json()["items"] == []
    assert (await fam.c.post(f"{API}/trash/{item.id}/restore", headers=fam.ho)).status_code in {403, 404}
    assert (await fam.c.delete(f"{API}/trash/{item.id}", headers=fam.ho)).status_code in {403, 404}
    assert [entry["id"] for entry in await listed(fam, reads(fam)["owner"])] == [str(item.id)]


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


async def test_deleting_the_family_makes_its_held_files_due_now(fam):
    record, _ = await moment(fam)
    await delete(fam, fam.h, record)
    item = (await held(fam))[0]
    assert (await fam.c.delete(f"{API}/family/{fam.family}/members/other", headers=fam.h)).status_code == 200
    assert (await fam.c.delete(f"{API}/family/{fam.family}", headers=fam.h)).status_code == 200
    async with fam.api.sessions() as db:
        assert await db.get(BabySpace, fam.family) is None
    assert await held(fam) == [] and (await job_of(fam, item)).next_attempt_at <= now()


async def test_deleting_the_account_keeps_family_deletes_as_a_former_members(fam):
    record, _ = await moment(fam, fam.ho, uploader="other")
    await delete(fam, fam.ho, record)
    item = (await held(fam))[0]
    assert (await fam.c.delete("/api/users/me", headers={"X-Test-Owner": "other"})).status_code in {200, 202, 204}
    # The family's entries stay as a former member's, and so does what they deleted there.
    kept = await held(fam)
    assert [(row.id, row.deleted_by) for row in kept] == [(item.id, None)]
    assert [entry["id"] for entry in await listed(fam, reads(fam)["owner"])] == [str(item.id)]
    assert (await job_of(fam, item)).next_attempt_at == item.purge_after


async def test_deleting_the_account_erases_her_personal_recently_deleted_at_once(fam):
    personal = {**fam.h, "X-Baby-Space": str(fam.personal)}
    files = [await recheck.upload(fam.api, fam.personal, "owner")]
    note = await save(fam, personal, title="Private", body="Just mine", data={"moment": True, "attachment_ids": files})
    await delete(fam, personal, note)
    item = (await held(fam))[0]
    assert (await fam.c.delete("/api/users/me", headers={"X-Test-Owner": "owner"})).status_code in {200, 202, 204}
    assert await held(fam) == []
    job = await job_of(fam, item)
    assert job is None or job.next_attempt_at <= now() or job.status != "queued"


async def caregivers_milestone(fam, *, link_labor=False, delete_labor=False, keep_live=False):
    """A milestone with the parents' photo, a caregiver's own photo added, then deleted by the caregiver."""
    child = (await fam.c.post(API + "/children", headers=fam.h, json={"name": "K"})).json()
    parents = await recheck.upload(fam.api, fam.family, "owner")
    milestone = await save(fam, fam.h, "milestone", title="Smiles", child_id=child["id"],
                           data={"milestone_id": "2m-social-1", "attachment_ids": [parents]})
    own = await recheck.upload(fam.api, fam.family, "caregiver")
    added = await fam.c.patch(f"{API}/records/{milestone['id']}", headers=fam.hc,
                              json={"revision": 1, "data": {"milestone_id": "2m-social-1", "attachment_ids": [own]}})
    assert added.status_code == 200, added.text
    if keep_live:
        await save(fam, fam.h, title="A third entry", data={"attachment_ids": [own]})
    if link_labor or delete_labor:
        step = await save(fam, fam.h, child_id=child["id"],
                          data={"birth_step": "check", "check": {}, "attachment_ids": [own]})
    await delete(fam, fam.hc, {"id": milestone["id"], "revision": 2})
    if delete_labor:
        await delete(fam, fam.h, step)
    return milestone, parents, own


async def test_a_caregiver_sees_only_their_own_photos_and_restores_the_parents_with_it(fam):
    milestone, parents, own = await caregivers_milestone(fam)
    theirs = await listed(fam, reads(fam)["caregiver"])
    assert [(item["kind"], [file["id"] for file in item["files"]]) for item in theirs] == [("entry", [own])]
    assert (await fam.c.get(f"{API}/trash/{theirs[0]['id']}/files/{parents}", headers=reads(fam)["caregiver"])).status_code == 404
    # Both parents see the caregiver's delete, and the parents' photo it took off, as its own item.
    for who in ("owner", "other"):
        items = await listed(fam, reads(fam)[who])
        assert sorted((item["kind"], tuple(file["id"] for file in item["files"])) for item in items) == sorted(
            [("entry", (own,)), ("file", (parents,))])
    restored = await fam.c.post(f"{API}/trash/{theirs[0]['id']}/restore", headers=fam.hc)
    assert restored.status_code == 200, restored.text
    # The parents' photo is back on it for the parents; the caregiver still reads only their own.
    assert restored.json()["record"]["data"]["attachment_ids"] == [own]
    parent_view = await fam.c.get(f"{API}/records/{milestone['id']}", headers=reads(fam)["owner"])
    assert sorted(parent_view.json()["data"]["attachment_ids"]) == sorted([parents, own])
    assert await held(fam) == [] and await listed(fam, reads(fam)["owner"]) == []
    for job in await recheck_jobs(fam):
        assert job.next_attempt_at is None or job.next_attempt_at <= now() + timedelta(days=1)


async def recheck_jobs(fam):
    async with fam.api.sessions() as db:
        return list(await db.scalars(select(DeletionCleanupJob).where(DeletionCleanupJob.kind == "baby_media",
                                                                      DeletionCleanupJob.status == "queued")))


async def test_a_caregivers_delete_keeps_the_parents_photo_out_of_reach_for_30_days(fam):
    milestone, parents, own = await caregivers_milestone(fam)
    async with fam.api.sessions() as db:
        photo = await db.get(BabyAttachment, UUID(parents))
        # Retired with the milestone: it no longer counts against the allowance, and isn't anyone's unused upload.
        assert photo.state == "deleted"
        receipt = await db.get(DeletionCleanupJob, photo.cleanup_job_id) if photo.cleanup_job_id else None
        old = now() - timedelta(days=8)
        photo.created_at = old
        if receipt is not None:
            receipt.updated_at = old
        await db.commit()
    apart = next(row for row in await held(fam) if row.snapshot.get("parents"))
    assert (apart.kind, apart.attachment_ids, apart.deleted_by) == ("file", [parents], "caregiver")
    assert (await job_of(fam, apart)).next_attempt_at == apart.purge_after
    # A later upload reclaims nothing of it, and export never lists it.
    await recheck.upload(fam.api, fam.family, "owner")
    assert (await job_of(fam, apart)).next_attempt_at == apart.purge_after
    async with fam.api.sessions() as db:
        assert not [job for job in await db.scalars(select(DeletionCleanupJob).where(
            DeletionCleanupJob.kind == "baby_media", DeletionCleanupJob.id != apart.cleanup_job_id))
            if any(parents in prefix for prefix in job.storage_prefixes)]
    for who in ("owner", "other", "caregiver"):
        assert parents not in (await fam.c.get(API + "/export", headers=reads(fam)[who])).text
    # The caregiver can neither see nor erase it.
    assert (await fam.c.delete(f"{API}/trash/{apart.id}", headers=fam.hc)).status_code == 404
    mine = (await listed(fam, reads(fam)["caregiver"]))[0]
    assert (await fam.c.delete(f"{API}/trash/{mine['id']}", headers=fam.hc)).status_code == 204
    assert (await job_of(fam, apart)).next_attempt_at == apart.purge_after
    # A parent takes it back; with the milestone erased, only as a restricted entry of its own.
    restored = await fam.c.post(f"{API}/trash/{apart.id}/restore", headers=fam.ho, json={"to": "restricted"})
    assert restored.status_code == 200, restored.text
    recovered, = restored.json()["record"]["data"]["attachment_ids"]
    assert recovered != parents
    assert (await fam.c.get(f"{API}/attachments/{recovered}?size=journal", headers=reads(fam)["owner"])).status_code == 200


async def test_a_parent_restores_a_caregivers_deleted_milestone_with_every_photo(fam):
    milestone, parents, own = await caregivers_milestone(fam)
    entry = next(item for item in await listed(fam, reads(fam)["other"]) if item["kind"] == "entry")
    restored = await fam.c.post(f"{API}/trash/{entry['id']}/restore", headers=fam.ho)
    assert restored.status_code == 200, restored.text
    assert sorted(restored.json()["record"]["data"]["attachment_ids"]) == sorted([parents, own])
    assert await held(fam) == []


async def test_quota_reclaim_never_takes_a_file_recently_deleted_holds(fam):
    record, files = await moment(fam, photos=1)
    await delete(fam, fam.h, record)
    item = (await held(fam))[0]
    async with fam.api.sessions() as db:
        # However it got there, a held file that reads as an old unused upload is still held.
        photo = await db.get(BabyAttachment, UUID(files[0]))
        photo.state, photo.created_at = "ready", now() - timedelta(days=8)
        if photo.cleanup_job_id:
            (await db.get(DeletionCleanupJob, photo.cleanup_job_id)).updated_at = now() - timedelta(days=8)
        await db.commit()
    await recheck.upload(fam.api, fam.family, "owner")
    async with fam.api.sessions() as db:
        assert (await db.get(BabyAttachment, UUID(files[0]))).state == "ready"
    assert (await job_of(fam, item)).next_attempt_at == item.purge_after


async def demote(fam, who="other"):
    async with fam.api.sessions() as db:
        await db.execute(text("UPDATE baby_space_members SET role='caregiver' WHERE app_user_id=:who"), {"who": who})
        await db.commit()


async def test_a_parent_made_caregiver_no_longer_sees_family_deletes(fam):
    record, files = await moment(fam, fam.ho, uploader="other")
    await delete(fam, fam.ho, record)
    theirs, _ = await moment(fam, title="Owner's")
    await delete(fam, fam.h, theirs)
    await demote(fam)
    assert await listed(fam, reads(fam)["other"]) == []
    assert (await fam.c.delete(f"{API}/attachments/{files[0]}", headers=fam.ho)).status_code == 404
    original = next(item for item in await held(fam) if str(item.record_id) == record["id"])
    assert set(original.attachment_ids) == set(files)
    for item in await held(fam):
        assert (await fam.c.post(f"{API}/trash/{item.id}/restore", headers=fam.ho)).status_code == 404
        assert (await fam.c.delete(f"{API}/trash/{item.id}", headers=fam.ho)).status_code == 404


async def test_a_parent_made_caregiver_never_sees_a_diaper_photo_or_an_event_paper(fam):
    child = (await fam.c.post(API + "/children", headers=fam.h, json={"name": "K"})).json()
    kept = {}
    for kind, data in (("diaper", {"type": "wet"}), ("event", {"timezone": "Pacific/Guam"})):
        files = [await recheck.upload(fam.api, fam.family, "other") for _ in range(2)]
        row = await save(fam, fam.ho, kind, child_id=child["id"], data={**data, "attachment_ids": files})
        taken = await fam.c.patch(f"{API}/records/{row['id']}", headers=fam.ho,
                                  json={"revision": 1, "data": {**data, "attachment_ids": files[:1]}})
        assert taken.status_code == 200, taken.text
        kept[kind] = files[1]
    assert {item["entry"]["kind"] for item in await listed(fam, reads(fam)["other"])} == {"diaper", "event"}
    await demote(fam)
    assert await listed(fam, reads(fam)["other"]) == []
    for item in await held(fam):
        picture = await fam.c.get(f"{API}/trash/{item.id}/files/{kept[item.snapshot['kind']]}", headers=reads(fam)["other"])
        assert picture.status_code == 404
        photo = kept[item.snapshot["kind"]]
        assert (await fam.c.delete(f"{API}/attachments/{photo}", headers=fam.ho)).status_code == 404
        assert (await fam.c.get(f"{API}/trash/{item.id}/files/{photo}", headers=reads(fam)["owner"])).status_code == 200
        assert (await job_of(fam, item)).next_attempt_at == item.purge_after


async def test_a_parent_made_caregiver_never_gets_the_other_parents_photo_back(fam):
    child = (await fam.c.post(API + "/children", headers=fam.h, json={"name": "K"})).json()
    theirs = await recheck.upload(fam.api, fam.family, "owner")
    milestone = await save(fam, fam.h, "milestone", title="Waves", child_id=child["id"],
                           data={"milestone_id": "9m-social-1", "caregivers": True, "attachment_ids": [theirs]})
    own = await recheck.upload(fam.api, fam.family, "other")
    milestone = await remove_photo(fam, fam.ho, milestone, [theirs, own])
    # As a parent, they take both off: each photo is an item of theirs, with no `parents` mark.
    await remove_photo(fam, fam.ho, milestone, [])
    photos = {row.attachment_ids[0]: row for row in await held(fam)}
    assert {(row.kind, row.deleted_by, bool(row.snapshot.get("parents"))) for row in photos.values()} == {("file", "other", False)}
    await demote(fam)
    # Now a caregiver: their own photo is still theirs to take back, the owner's is out of sight on every route.
    assert [item["id"] for item in await listed(fam, reads(fam)["other"])] == [str(photos[own].id)]
    item = photos[theirs].id
    assert (await fam.c.get(f"{API}/trash/{item}/files/{theirs}", headers=reads(fam)["other"])).status_code == 404
    assert (await fam.c.delete(f"{API}/trash/{item}", headers=fam.ho)).status_code == 404
    assert (await fam.c.post(f"{API}/trash/{item}/restore", headers=fam.ho)).status_code == 404
    async with fam.api.sessions() as db:
        assert (await db.get(BabyRecord, UUID(milestone["id"]))).data["attachment_ids"] == []
        assert (await db.get(BabyAttachment, UUID(theirs))).state == "deleted"
    assert (await fam.c.get(f"{API}/attachments/{theirs}", headers=reads(fam)["other"])).status_code == 404
    assert (await job_of(fam, photos[theirs])).next_attempt_at == photos[theirs].purge_after
    # Both stay the owner's to see; the owner's own photo goes back for them.
    assert {item["id"] for item in await listed(fam, reads(fam)["owner"])} == {str(row.id) for row in photos.values()}
    restored = await fam.c.post(f"{API}/trash/{item}/restore", headers=fam.h)
    assert restored.status_code == 200 and restored.json()["record"]["data"]["attachment_ids"] == [theirs]
    assert (await fam.c.delete(f"{API}/attachments/{own}", headers=fam.ho)).status_code == 204
    assert not await held(fam)


async def test_restore_file_never_returns_another_persons_upload_for_a_caregiver(fam, monkeypatch):
    """Behind `held_item`: even an item it let through never puts another person's upload back for a caregiver."""
    milestone, parents, own = await caregivers_milestone(fam)
    apart = next(row for row in await held(fam) if row.snapshot.get("parents"))
    monkeypatch.setattr(trash, "may_see", lambda *args: True)
    refused = await fam.c.post(f"{API}/trash/{apart.id}/restore", headers=fam.hc)
    assert refused.status_code == 404
    async with fam.api.sessions() as db:
        assert (await db.get(BabyAttachment, UUID(parents))).state == "deleted"
    assert [row.id for row in await held(fam) if row.id == apart.id] == [apart.id]
    assert (await job_of(fam, apart)).next_attempt_at == apart.purge_after


async def test_the_other_parent_never_reaches_the_owners_personal_recently_deleted(fam):
    personal = {**fam.h, "X-Baby-Space": str(fam.personal)}
    files = [await recheck.upload(fam.api, fam.personal, "owner")]
    note = await save(fam, personal, title="Private", body="Just mine", data={"moment": True, "attachment_ids": files})
    await delete(fam, personal, note)
    item = (await held(fam))[0]
    assert [entry["id"] for entry in await listed(fam, {**reads(fam)["owner"], "X-Baby-Space": str(fam.personal)})] == [str(item.id)]
    # Their own valid headers, against her item, on all four routes.
    assert await listed(fam, reads(fam)["other"]) == []
    assert (await fam.c.get(f"{API}/trash/{item.id}/files/{files[0]}", headers=reads(fam)["other"])).status_code == 404
    assert (await fam.c.post(f"{API}/trash/{item.id}/restore", headers=fam.ho)).status_code == 404
    assert (await fam.c.delete(f"{API}/trash/{item.id}", headers=fam.ho)).status_code == 404
    assert [row.id for row in await held(fam)] == [item.id]
    assert (await job_of(fam, item)).next_attempt_at == item.purge_after


async def test_the_list_reads_files_and_babies_once_however_many_items(fam):
    child = (await fam.c.post(API + "/children", headers=fam.h, json={"name": "K"})).json()

    async def count_list():
        statements = []

        def counted(*args):
            statements.append(args[2])

        event.listen(fam.api.engine.sync_engine, "before_cursor_execute", counted)
        try:
            items = await listed(fam, reads(fam)["owner"])
        finally:
            event.remove(fam.api.engine.sync_engine, "before_cursor_execute", counted)
        return items, len(statements)

    async def kept_moment(title):
        record, _ = await moment(fam, photos=1, title=title)
        record = await fam.c.patch(f"{API}/records/{record['id']}", headers=fam.h,
                                   json={"revision": record["revision"], "child_id": child["id"]})
        await delete(fam, fam.h, record.json())

    await kept_moment("One")
    one, reads_for_one = await count_list()
    for title in ("Two", "Three", "Four"):
        await kept_moment(title)
    four, reads_for_four = await count_list()
    assert len(one) == 1 and len(four) == 4
    assert {item["entry"]["child_id"] for item in four} == {child["id"]} and all(len(item["files"]) == 1 for item in four)
    assert reads_for_four == reads_for_one


async def test_quota_reclaim_reads_only_its_own_spaces_recently_deleted(fam):
    unused = await recheck.upload(fam.api, fam.family, "owner")
    note = await save(fam, {**fam.h, "X-Baby-Space": str(fam.personal)}, title="Mine")
    async with fam.api.sessions() as db:
        photo = await db.get(BabyAttachment, UUID(unused))
        photo.created_at = now() - timedelta(days=8)
        if photo.cleanup_job_id:
            (await db.get(DeletionCleanupJob, photo.cleanup_job_id)).updated_at = now() - timedelta(days=8)
        # Another space's item naming this space's file doesn't hold it here.
        db.add(BabyTrash(space_id=fam.personal, generation=1, deleted_by="owner", kind="file", record_id=UUID(note["id"]),
                         attachment_ids=[unused], snapshot={"kind": "journal"}, deleted_at=now(),
                         purge_after=now() + timedelta(days=30)))
        await db.commit()
    await recheck.upload(fam.api, fam.family, "owner")
    async with fam.api.sessions() as db:
        assert (await db.get(BabyAttachment, UUID(unused))).state == "deleted"


async def test_a_caregiver_cant_erase_a_parents_photo_they_deleted_as_a_parent(fam):
    record, _ = await moment(fam)
    await delete(fam, fam.ho, {"id": record["id"], "revision": 1})
    entry = (await held(fam))[0]
    # Made a caregiver, they keep their own milestone deletions; this is a moment, so it's out of sight.
    await demote(fam)
    assert (await fam.c.delete(f"{API}/trash/{entry.id}", headers=fam.ho)).status_code == 404
    async with fam.api.sessions() as db:
        row = await db.get(BabyTrash, entry.id)
        row.snapshot = {**row.snapshot, "kind": "milestone"}
        await db.commit()
    refused = await fam.c.delete(f"{API}/trash/{entry.id}", headers=fam.ho)
    assert (refused.status_code, refused.json()["detail"]) == (403, {"code": "not_yours"})
    assert (await job_of(fam, entry)).next_attempt_at == entry.purge_after


async def test_a_parent_may_erase_what_the_other_parent_deleted(fam):
    record, _ = await moment(fam)
    await delete(fam, fam.h, record)
    item = (await held(fam))[0]
    assert (await fam.c.delete(f"{API}/trash/{item.id}", headers=fam.ho)).status_code == 204
    assert await held(fam) == [] and (await job_of(fam, item)).next_attempt_at <= now()


async def test_a_delete_from_an_older_build_is_kept_and_the_routes_stay_client_3(fam):
    record, _ = await moment(fam)
    older = {"X-Test-Owner": "owner", "X-Baby-Client": "2", "X-Baby-Generation": "1"}
    personal = await save(fam, older, title="Older", body="From build 61")
    await delete(fam, older, personal)
    assert {item["entry"]["title"] for item in await listed(fam, reads(fam)["owner"])} == {"Older"}
    assert (await fam.c.get(API + "/trash", headers={"X-Test-Owner": "owner", "X-Baby-Client": "2"})).status_code == 404
    boot = (await fam.c.get(API + "/bootstrap", headers={"X-Test-Owner": "owner", "X-Baby-Client": "3"})).json()
    assert boot["recently_deleted"] == {"days": 30, "deleted_entry_photos": True}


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


async def space_index(fam):
    async with fam.api.sessions() as db:
        return await db.scalar(text("SELECT indexdef FROM pg_indexes WHERE indexname = 'ix_baby_trash_space'"))


async def test_the_list_and_space_erasure_have_a_space_index(fam):
    migration = importlib.import_module("migrations.072_add_baby_recently_deleted")
    assert "(space_id, deleted_at DESC)" in await space_index(fam)
    # A database that recorded 072 before the index existed gets it on the next run.
    async with fam.api.sessions() as db:
        await db.execute(text("DROP INDEX ix_baby_trash_space"))
        await db.commit()
    await migration.run_migration(configured=fam.api.settings, migration_engine=fam.api.engine)
    assert "(space_id, deleted_at DESC)" in await space_index(fam)
    await migration.revert_migration(migration_engine=fam.api.engine)
    assert await space_index(fam) is None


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


async def remove_photo(fam, headers, record, keep):
    taken = await fam.c.patch(f"{API}/records/{record['id']}", headers=headers,
                              json={"revision": record["revision"], "data": {**record["data"], "attachment_ids": keep}})
    assert taken.status_code == 200, taken.text
    return taken.json()


async def test_restore_over_the_allowance_says_so(fam, monkeypatch):
    record, _ = await moment(fam)
    await delete(fam, fam.h, record)
    item = (await held(fam))[0]
    monkeypatch.setattr(trash, "MAX_TOTAL_BYTES", 1)
    refused = await fam.c.post(f"{API}/trash/{item.id}/restore", headers=fam.h)
    assert (refused.status_code, refused.json()["detail"]) == (429, {"code": "no_room"})
    assert [row.id for row in await held(fam)] == [item.id]
    assert (await job_of(fam, item)).status == "queued"


async def test_a_caregivers_photo_off_a_milestone_a_parent_deleted_is_entry_gone(fam):
    child = (await fam.c.post(API + "/children", headers=fam.h, json={"name": "K"})).json()
    own = await recheck.upload(fam.api, fam.family, "caregiver")
    milestone = await save(fam, fam.hc, "milestone", title="Rolls", child_id=child["id"],
                           data={"milestone_id": "4m-motor-1", "attachment_ids": [own]})
    milestone = await remove_photo(fam, fam.hc, milestone, [])
    await delete(fam, fam.h, milestone)
    photo = (await listed(fam, reads(fam)["caregiver"]))[0]
    refused = await fam.c.post(f"{API}/trash/{photo['id']}/restore", headers=fam.hc)
    assert (refused.status_code, refused.json()["detail"]) == (409, {"code": "entry_gone"})


async def test_restoring_an_entry_already_back_lets_its_files_go(fam):
    record, _ = await moment(fam)
    await delete(fam, fam.h, record)
    item = (await held(fam))[0]
    async with fam.api.sessions() as db:
        (await db.get(BabyRecord, UUID(record["id"]))).deleted_at = None
        await db.commit()
    back = await fam.c.post(f"{API}/trash/{item.id}/restore", headers=fam.h)
    assert (back.status_code, back.json()["detail"]) == (409, {"code": "already_back"})
    assert await held(fam) == [] and (await job_of(fam, item)).next_attempt_at <= now()


async def test_a_photo_for_a_full_entry(fam):
    child = (await fam.c.post(API + "/children", headers=fam.h, json={"name": "K"})).json()
    own = await recheck.upload(fam.api, fam.family, "caregiver")
    milestone = await save(fam, fam.hc, "milestone", title="Sits", child_id=child["id"],
                           data={"milestone_id": "6m-motor-1", "attachment_ids": [own]})
    await remove_photo(fam, fam.hc, milestone, [])
    parent_record, files = await moment(fam)
    await remove_photo(fam, fam.h, parent_record, files[:1])
    async with fam.api.sessions() as db:
        for identifier in (milestone["id"], parent_record["id"]):
            row = await db.get(BabyRecord, UUID(identifier))
            row.data = {**row.data, "attachment_ids": [str(uuid4()) for _ in range(20)]}
        await db.commit()
    # A caregiver is told; a parent may take the photo back as a restricted entry of its own.
    theirs = (await listed(fam, reads(fam)["caregiver"]))[0]
    refused = await fam.c.post(f"{API}/trash/{theirs['id']}/restore", headers=fam.hc)
    assert (refused.status_code, refused.json()["detail"]) == (409, {"code": "entry_full"})
    photo = next(item for item in await listed(fam, reads(fam)["owner"]) if item["record_id"] == parent_record["id"])
    full = await fam.c.post(f"{API}/trash/{photo['id']}/restore", headers=fam.h)
    assert (full.status_code, full.json()["detail"]) == (409, {"code": "restricted_only", "reason": "full"})
    restored = await fam.c.post(f"{API}/trash/{photo['id']}/restore", headers=fam.h, json={"to": "restricted"})
    assert restored.status_code == 200, restored.text
    assert restored.json()["record"]["id"] != parent_record["id"]
    recovered, = restored.json()["record"]["data"]["attachment_ids"]
    assert recovered not in files
    assert restored.json()["record"]["data"] == {"private_recovery": True, "attachment_ids": [recovered]}


async def test_a_photo_never_goes_back_on_an_entry_from_another_generation(fam):
    record, files = await moment(fam)
    await remove_photo(fam, fam.h, record, files[:1])
    async with fam.api.sessions() as db:
        (await db.get(BabyRecord, UUID(record["id"]))).generation = 2
        await db.commit()
    photo = (await listed(fam, reads(fam)["owner"]))[0]
    moved = await fam.c.post(f"{API}/trash/{photo['id']}/restore", headers=fam.h)
    assert (moved.status_code, moved.json()["detail"]) == (409, {"code": "restricted_only", "reason": "moved"})
    restored = await fam.c.post(f"{API}/trash/{photo['id']}/restore", headers=fam.h, json={"to": "restricted"})
    assert restored.status_code == 200, restored.text
    assert restored.json()["record"]["id"] != record["id"]
    assert restored.json()["record"]["space_id"] == str(fam.family)
    async with fam.api.sessions() as db:
        assert (await db.get(BabyRecord, UUID(record["id"]))).data["attachment_ids"] == files[:1]


async def test_a_photo_with_nothing_left_to_restore_leaves_its_entry_deleted(fam):
    record, files = await moment(fam)
    taken = await remove_photo(fam, fam.h, record, files[:1])
    await delete(fam, fam.h, taken)
    photo = next(item for item in await held(fam) if item.kind == "file")
    async with fam.api.sessions() as db:
        await db.execute(text("DELETE FROM baby_attachments WHERE id = :id"), {"id": files[1]})
        await db.commit()
    erased = await fam.c.post(f"{API}/trash/{photo.id}/restore", headers=fam.h)
    assert (erased.status_code, erased.json()["detail"]) == (410, {"code": "erased"})
    async with fam.api.sessions() as db:
        assert (await db.get(BabyRecord, UUID(record["id"]))).deleted_at is not None
    assert [row.kind for row in await held(fam)] == ["entry"]


async def test_a_personal_photo_restored_on_its_own_stays_just_me(fam):
    personal = {**fam.h, "X-Baby-Space": str(fam.personal)}
    files = [await recheck.upload(fam.api, fam.personal, "owner") for _ in range(2)]
    note = await save(fam, personal, title="Bump", data={"moment": True, "attachment_ids": files})
    taken = await remove_photo(fam, personal, note, files[:1])
    await delete(fam, personal, taken)
    entry = next(row for row in await held(fam) if row.kind == "entry")
    assert (await fam.c.delete(f"{API}/trash/{entry.id}", headers=personal)).status_code == 204
    photo = (await held(fam))[0]
    restored = await fam.c.post(f"{API}/trash/{photo.id}/restore", headers=personal, json={"to": "restricted"})
    assert restored.status_code == 200, restored.text
    recovered, = restored.json()["record"]["data"]["attachment_ids"]
    assert recovered not in files
    assert restored.json()["record"]["data"] == {"private_recovery": True, "attachment_ids": [recovered], "just_me": True}


async def test_every_restored_file_is_stamped_again(fam):
    record, files = await moment(fam)
    # Another entry keeps the first photo, so it stays ready while the moment is deleted.
    await save(fam, fam.h, title="Also", data={"moment": True, "attachment_ids": files[:1]})
    await delete(fam, fam.h, record)
    async with fam.api.sessions() as db:
        before = (await db.get(BabyAttachment, UUID(files[0]))).change_seq
    item = (await held(fam))[0]
    assert (await fam.c.post(f"{API}/trash/{item.id}/restore", headers=fam.h)).status_code == 200
    async with fam.api.sessions() as db:
        assert (await db.get(BabyAttachment, UUID(files[0]))).change_seq > before


async def test_a_restored_note_keeps_its_visit_only_if_it_still_fits(fam):
    first = (await fam.c.post(API + "/children", headers=fam.h, json={"name": "A"})).json()
    second = (await fam.c.post(API + "/children", headers=fam.h, json={"name": "B"})).json()
    visit = await save(fam, fam.h, "event", child_id=first["id"], data={"timezone": "Pacific/Guam"})
    note = await save(fam, fam.h, title="Ask about sleep", child_id=first["id"], data={"event_id": visit["id"]})
    await delete(fam, fam.h, note)
    moved = await fam.c.patch(f"{API}/records/{visit['id']}", headers=fam.h, json={"revision": 1, "child_id": second["id"]})
    assert moved.status_code == 200, moved.text
    item = (await held(fam))[0]
    restored = await fam.c.post(f"{API}/trash/{item.id}/restore", headers=fam.h)
    assert restored.status_code == 200, restored.text
    assert "event_id" not in restored.json()["record"]["data"]


async def test_the_purge_runs_on_the_first_tick_and_waits_after_a_sweep(fam, monkeypatch):
    record, _ = await moment(fam)
    await delete(fam, fam.h, record)
    item = (await held(fam))[0]
    monkeypatch.setattr(trash, "now", lambda: item.purge_after + timedelta(seconds=1))
    monkeypatch.setattr(trash, "_last_purge", {"at": None})
    monkeypatch.setattr(trash.time, "monotonic", lambda: 5.0)

    async def failing(db, **kwargs):
        raise RuntimeError("database away")

    real = trash.purge_due
    monkeypatch.setattr(trash, "purge_due", failing)
    with pytest.raises(RuntimeError):
        await trash.purge_now_and_then(fam.api.sessions)
    # A failed sweep isn't stamped, so the next tick tries again.
    assert trash._last_purge["at"] is None
    monkeypatch.setattr(trash, "purge_due", real)
    await trash.purge_now_and_then(fam.api.sessions)
    assert await held(fam) == [] and trash._last_purge["at"] == 5.0


@pytest.mark.parametrize("delete_labor", [False, True])
async def test_caregiver_trash_cannot_open_own_upload_linked_to_labor(fam, delete_labor):
    fam.api.settings.baby_shared_photo_holds_enabled = delete_labor
    _, _, photo = await caregivers_milestone(fam, link_labor=True, delete_labor=delete_labor)
    caregiver = reads(fam)["caregiver"]
    items = await listed(fam, caregiver)
    assert len(items) == 1
    owner = reads(fam)["owner"]
    parent_items = await listed(fam, owner)
    visible = next(item for item in parent_items if any(file["id"] == photo for file in item["files"])
                   and item["record_id"] == items[0]["record_id"])
    if delete_labor:
        assert visible["kind"] == "file" and visible["id"] != items[0]["id"]
    assert (await fam.c.get(f"{API}/trash/{visible['id']}/files/{photo}", headers=owner)).status_code == 200
    for identifier in {items[0]["id"], visible["id"]}:
        for suffix in ("", "?size=thumb"):
            assert (await fam.c.get(f"{API}/trash/{identifier}/files/{photo}{suffix}", headers=caregiver)).status_code == 404
    assert items[0]["files"] == []


@pytest.mark.parametrize("shared_holds,missing_deleter", [(False, False), (True, False), (False, True)])
@pytest.mark.parametrize("whole", [False, True])
async def test_birth_day_deleted_before_last_milestone_link(fam, shared_holds, whole, missing_deleter):
    fam.api.settings.baby_shared_photo_holds_enabled = shared_holds
    child = await child_named(fam, "K")
    photo = await recheck.upload(fam.api, fam.family, "caregiver")
    milestone = await save(fam, fam.hc, "milestone", title="Sits", child_id=child,
                           data={"milestone_id": "6m-motor-1", "attachment_ids": [photo]})
    photos = [photo]
    if whole and not missing_deleter:
        photos.append(await recheck.upload(fam.api, fam.family, "owner"))
    step = await save(fam, fam.h, data={"birth_step": "check", "check": {}, "attachment_ids": photos})
    await delete(fam, fam.h, step)
    birth, = await held(fam)
    if missing_deleter:
        # Family trash survives account deletion with ON DELETE SET NULL.
        async with fam.api.sessions() as db:
            (await db.get(BabyTrash, birth.id)).deleted_by = None
            await db.commit()
    if whole:
        await delete(fam, fam.hc, milestone)
    else:
        await remove_photo(fam, fam.hc, milestone, [])
    visible = await listed(fam, reads(fam)["caregiver"])
    if whole:
        entry, = visible
        assert entry["files"] == []
        assert (await fam.c.delete(f"{API}/trash/{entry['id']}", headers=fam.hc)).status_code == 204
    else:
        assert visible == []
    for item in await held(fam):
        if item.kind == "file":
            assert (await fam.c.delete(f"{API}/trash/{item.id}", headers=fam.hc)).status_code == 404
            refused = await fam.c.post(f"{API}/trash/{item.id}/restore-choice", headers=fam.h, json={"to": "restricted"})
            assert refused.json()["detail"]["code"] == "stays_on_entry"
    kept = next(item for item in await held(fam) if item.id == birth.id)
    assert kept.purge_after == birth.purge_after and set(kept.attachment_ids) == set(photos)
    if not shared_holds:
        job = await job_of(fam, kept)
        if missing_deleter:
            assert kept.deleted_by is None and job.app_user_id == "caregiver"
        assert job.next_attempt_at == birth.purge_after
        assert job.storage_prefix_count == len(set(job.storage_prefixes)) == len(photos)
    restored = await fam.c.post(f"{API}/trash/{birth.id}/restore", headers=fam.h)
    assert restored.status_code == 200, restored.text
    assert restored.json()["record"]["data"]["attachment_ids"] == photos


@pytest.mark.parametrize("shared_holds", [False, True])
async def test_expired_journal_does_not_block_upload_deletion_before_sweep(fam, monkeypatch, shared_holds):
    fam.api.settings.baby_shared_photo_holds_enabled = shared_holds
    photo = await recheck.upload(fam.api, fam.family, "caregiver")
    await save(fam, fam.hc, "milestone", title="Sits", child_id=await child_named(fam, "K"),
               data={"milestone_id": "6m-motor-1", "attachment_ids": [photo]})
    journal = await save(fam, fam.h, title="Firsts", data={"attachment_ids": [photo]})
    await delete(fam, fam.h, journal)
    item, = await held(fam)
    path = f"{API}/attachments/{photo}"
    monkeypatch.setattr(trash, "now", lambda: item.purge_after - timedelta(seconds=1))
    assert (await fam.c.delete(path, headers=fam.hc)).status_code == 404
    monkeypatch.setattr(trash, "now", lambda: item.purge_after)
    assert (await fam.c.delete(path, headers=fam.hc)).status_code == 204
    assert (await held(fam))[0].id == item.id


async def test_caregiver_cannot_erase_birth_day_snapshot_while_another_entry_uses_upload(fam):
    fam.api.settings.baby_shared_photo_holds_enabled = False
    _, _, photo = await caregivers_milestone(fam, delete_labor=True, keep_live=True)
    birth, = [item for item in await held(fam) if item.snapshot.get("data", {}).get("birth_step")]
    assert photo not in birth.attachment_ids
    assert photo in birth.snapshot["data"]["attachment_ids"]
    path = f"{API}/trash/{birth.id}/files/{photo}"
    assert (await fam.c.get(path, headers=reads(fam)["owner"])).status_code == 200
    assert (await fam.c.delete(f"{API}/attachments/{photo}", headers=fam.hc)).status_code == 404
    assert (await fam.c.get(path, headers=reads(fam)["owner"])).status_code == 200


async def test_caregiver_cannot_erase_legacy_birth_day_file_hold(fam):
    fam.api.settings.baby_shared_photo_holds_enabled = False
    child = await child_named(fam, "K")
    photo = await recheck.upload(fam.api, fam.family, "caregiver")
    milestone = await save(fam, fam.hc, "milestone", title="Sits", child_id=child,
                           data={"milestone_id": "6m-motor-1", "attachment_ids": [photo]})
    step = await save(fam, fam.h, data={"birth_step": "check", "check": {}, "attachment_ids": [photo]})
    await delete(fam, fam.hc, milestone)
    await remove_photo(fam, fam.h, step, [])
    item, = [row for row in await held(fam) if row.kind == "file"]
    assert item.kind == "file" and item.snapshot["labor"]
    async with fam.api.sessions() as db:
        row = await db.get(BabyTrash, item.id)
        row.snapshot = {k: v for k, v in row.snapshot.items() if k in ("kind", "child_id", "occurred_at")}
        await db.commit()
    assert (await fam.c.delete(f"{API}/attachments/{photo}", headers=fam.hc)).status_code == 404
    assert (await fam.c.get(f"{API}/trash/{item.id}/files/{photo}", headers=reads(fam)["owner"])).status_code == 200
    assert (await fam.c.delete(f"{API}/attachments/{photo}", headers=fam.h)).status_code == 204
    assert item.id not in {row.id for row in await held(fam)}


async def test_caregiver_cannot_erase_deleted_birth_day_upload_without_shared_holds(fam):
    fam.api.settings.baby_shared_photo_holds_enabled = False
    _, _, photo = await caregivers_milestone(fam, delete_labor=True)
    item, = [row for row in await held(fam) if photo in row.attachment_ids]
    assert item.snapshot["data"]["birth_step"] == "check"
    assert (await fam.c.delete(f"{API}/attachments/{photo}", headers=fam.hc)).status_code == 404
    path = f"{API}/trash/{item.id}/files/{photo}"
    assert (await fam.c.get(path, headers=reads(fam)["owner"])).status_code == 200


@pytest.mark.parametrize("delete_labor", [False, True])
async def test_caregiver_delete_now_leaves_birth_day_hold_private(fam, delete_labor):
    fam.api.settings.baby_shared_photo_holds_enabled = True
    milestone, _, photo = await caregivers_milestone(fam, link_labor=True, delete_labor=delete_labor)
    visible, = await listed(fam, reads(fam)["caregiver"])
    assert visible["files"] == []
    target = f"{API}/trash/{visible['id']}"
    before = next(item for item in await held(fam)
                  if str(item.record_id) == milestone["id"] and photo in item.attachment_ids)
    assert before.kind == "file" and before.snapshot["parents"]
    direct = f"{API}/attachments/{photo}"
    assert (await fam.c.delete(direct, headers=fam.hc)).status_code == 404
    assert (await fam.c.delete(target, headers=fam.hc)).status_code == 204
    assert (await fam.c.delete(direct, headers=fam.hc)).status_code == 404
    assert await listed(fam, reads(fam)["caregiver"]) == []
    after = next(item for item in await held(fam) if item.id == before.id)
    assert photo in after.attachment_ids and after.purge_after == before.purge_after
    path = f"{API}/trash/{after.id}/files/{photo}"
    assert (await fam.c.get(path, headers=reads(fam)["owner"])).status_code == 200
    assert (await fam.c.get(path, headers=reads(fam)["caregiver"])).status_code == 404
    assert (await fam.c.delete(f"{API}/trash/{after.id}", headers=fam.hc)).status_code == 404


async def take_off(fam, record, photo):
    kept = [value for value in record["data"]["attachment_ids"] if value != photo]
    taken = await fam.c.patch(f"{API}/records/{record['id']}", headers=fam.h,
                              json={"revision": record["revision"], "data": {**record["data"], "attachment_ids": kept}})
    assert taken.status_code == 200, taken.text
    return taken.json()


async def on_two_moments(fam, *, enabled=True):
    """One photo on two moments, each with a photo of its own too."""
    fam.api.settings.baby_shared_photo_holds_enabled = enabled
    photo = await recheck.upload(fam.api, fam.family, "owner")
    pair = []
    for title in ("Bath", "Park"):
        own = await recheck.upload(fam.api, fam.family, "owner")
        pair.append(await save(fam, fam.h, title=title, data={"moment": True, "attachment_ids": [own, photo]}))
    return photo, pair


async def taken_off_both(fam, first):
    """Taken off each moment five days apart, `first` first. Returns the photo, the moments in that order, and the two
    holds, earlier first."""
    photo, pair = await on_two_moments(fam)
    order = pair if first == 0 else pair[::-1]
    await take_off(fam, order[0], photo)
    async with fam.api.sessions() as db:
        earlier = await db.scalar(select(BabyTrash))
        earlier.deleted_at -= timedelta(days=5)
        earlier.purge_after -= timedelta(days=5)
        await db.commit()
    await take_off(fam, order[1], photo)
    return photo, order, await held(fam)


async def stored(fam, photo):
    from app.domains.baby import storage

    async with fam.api.sessions() as db:
        return storage.local_path((await db.get(BabyAttachment, UUID(photo))).object_key).exists()


async def run_cleanup(fam, *, due=True):
    """Every queued Baby cleanup made due (a 30-day wait over, or a stale one), then run by a fresh worker."""
    if due:
        async with fam.api.sessions() as db:
            for job in await recheck_jobs(fam):
                (await db.get(DeletionCleanupJob, job.id)).next_attempt_at = now() - timedelta(seconds=1)
            await db.commit()
    worker = recheck.privacy.cleanup.DurableDeletionCleanupWorker()
    while (claimed := await worker.claim_next_job()) is not None:
        await worker.execute_claimed_job(claimed)


async def entry_photos(fam, record):
    found = await fam.c.get(f"{API}/records/{record['id']}", headers=reads(fam)["other"])
    assert found.status_code == 200, found.text
    return found.json()["data"]["attachment_ids"]


@pytest.mark.parametrize("first", [0, 1])
async def test_each_removal_of_a_shared_photo_gets_its_own_30_days(fam, first):
    photo, order, (earlier, later) = await taken_off_both(fam, first)
    # Taken off the first moment while the other still had it: held all the same, without a cleanup of its own.
    assert (earlier.kind, earlier.attachment_ids, str(earlier.record_id)) == ("file", [photo], order[0]["id"])
    assert earlier.cleanup_job_id is None and earlier.snapshot["shared"] == [photo]
    assert (later.kind, later.attachment_ids, str(later.record_id)) == ("file", [photo], order[1]["id"])
    assert "shared" not in later.snapshot and (await job_of(fam, later)).next_attempt_at == later.purge_after
    assert timedelta(days=5) <= later.purge_after - earlier.purge_after < timedelta(days=5, minutes=1)
    for who in ("owner", "other"):
        listing = await listed(fam, reads(fam)[who])
        assert {item["id"]: [file["id"] for file in item["files"]] for item in listing} == {
            str(earlier.id): [photo], str(later.id): [photo]}
        picture = await fam.c.get(f"{API}/trash/{earlier.id}/files/{photo}", headers=reads(fam)[who])
        assert picture.status_code == 200
    # Restoring the earlier removal puts it back on its own moment, and the other removal's stale cleanup leaves it.
    restored = await fam.c.post(f"{API}/trash/{earlier.id}/restore", headers=fam.h)
    assert restored.status_code == 200, restored.text
    assert photo in await entry_photos(fam, order[0]) and photo not in await entry_photos(fam, order[1])
    await run_cleanup(fam)
    assert await stored(fam, photo)
    assert (await fam.c.get(f"{API}/attachments/{photo}", headers=reads(fam)["other"])).status_code == 200
    async with fam.api.sessions() as db:
        assert await purge_due(db, at=later.purge_after) == 1
    await run_cleanup(fam)
    assert await held(fam) == [] and await stored(fam, photo)
    async with fam.api.sessions() as db:
        assert (await db.get(BabyAttachment, UUID(photo))).state == "ready"


@pytest.mark.parametrize("first", [0, 1])
async def test_restoring_the_later_removal_leaves_the_earlier_one_its_own_window(fam, first):
    photo, order, (earlier, later) = await taken_off_both(fam, first)
    restored = await fam.c.post(f"{API}/trash/{later.id}/restore", headers=fam.h)
    assert restored.status_code == 200, restored.text
    assert photo in await entry_photos(fam, order[1]) and photo not in await entry_photos(fam, order[0])
    assert (await job_of(fam, later)).status == "completed"
    assert [item["id"] for item in await listed(fam, reads(fam)["owner"])] == [str(earlier.id)]
    # Its window ends with the photo in use: nothing is erased.
    async with fam.api.sessions() as db:
        assert await purge_due(db, at=earlier.purge_after) == 1
    assert await recheck_jobs(fam) == []
    await run_cleanup(fam)
    assert await stored(fam, photo) and photo in await entry_photos(fam, order[1])


async def test_one_removal_erased_now_keeps_the_photo_until_the_other_ends(fam):
    photo, order, (earlier, later) = await taken_off_both(fam, 0)
    assert (await fam.c.delete(f"{API}/trash/{later.id}", headers=fam.h)).status_code == 204
    await run_cleanup(fam, due=False)
    # The earlier removal still holds it: it can still be seen and taken back.
    assert await stored(fam, photo)
    assert (await fam.c.get(f"{API}/trash/{earlier.id}/files/{photo}", headers=reads(fam)["other"])).status_code == 200
    # Once that one ends too, the last to let go queues the cleanup, and the photo goes.
    async with fam.api.sessions() as db:
        assert await purge_due(db, at=earlier.purge_after) == 1
    (job,) = await recheck_jobs(fam)
    assert [prefix.split("/")[3] for prefix in job.storage_prefixes] == [photo] and job.next_attempt_at is None
    await run_cleanup(fam, due=False)
    assert not await stored(fam, photo)


async def test_erasing_the_last_removal_now_erases_the_photo_now(fam):
    photo, order, (earlier, later) = await taken_off_both(fam, 1)
    for item in (later, earlier):
        assert (await fam.c.delete(f"{API}/trash/{item.id}", headers=fam.h)).status_code == 204
    await run_cleanup(fam, due=False)
    assert await held(fam) == [] and not await stored(fam, photo)


async def test_restore_and_erase_of_a_shared_photo_at_the_same_time(fam):
    import asyncio

    photo, order, (earlier, later) = await taken_off_both(fam, 0)
    restored, erased = await asyncio.gather(
        fam.c.post(f"{API}/trash/{earlier.id}/restore", headers=fam.h),
        fam.c.delete(f"{API}/trash/{later.id}", headers=fam.ho))
    assert (restored.status_code, erased.status_code) == (200, 204), (restored.text, erased.text)
    await run_cleanup(fam, due=False)
    assert await stored(fam, photo) and photo in await entry_photos(fam, order[0])
    # The same removal restored and erased at once: exactly one of them happens.
    _, _, (first, second) = await taken_off_both(fam, 0)
    results = await asyncio.gather(fam.c.post(f"{API}/trash/{first.id}/restore", headers=fam.h),
                                   fam.c.delete(f"{API}/trash/{first.id}", headers=fam.ho))
    assert sorted(result.status_code for result in results) in ([200, 404], [204, 404])


async def test_a_cleanup_interrupted_before_a_restore_checks_again_under_the_lock(fam):
    photo, order, (earlier, later) = await taken_off_both(fam, 0)
    async with fam.api.sessions() as db:
        (await db.get(DeletionCleanupJob, later.cleanup_job_id)).next_attempt_at = now() - timedelta(seconds=1)
        await db.commit()
    worker = recheck.privacy.cleanup.DurableDeletionCleanupWorker()
    claimed = await worker.claim_next_job()
    assert claimed == later.cleanup_job_id
    # While the worker holds the photo's lock, a restore is told to retry, never half done.
    async with fam.api.sessions() as db, db.begin():
        await recheck.privacy.cleanup.acquire_recipe_media_lock(db, UUID(photo))
        busy = await fam.c.post(f"{API}/trash/{earlier.id}/restore", headers=fam.h)
        assert busy.status_code == 409
    restored = await fam.c.post(f"{API}/trash/{earlier.id}/restore", headers=fam.h)
    assert restored.status_code == 200, restored.text
    # The interrupted cleanup resumes after the restore, finds the photo in use, and leaves it.
    await worker.execute_claimed_job(claimed)
    assert await stored(fam, photo) and (await job_of(fam, later)).status == "completed"


async def test_a_restore_whose_window_ends_while_it_waits_for_the_lock_is_refused(fam, monkeypatch):
    photo, order, (earlier, later) = await taken_off_both(fam, 0)
    clock = {"at": now()}
    locked = trash.acquire_asset_lock

    async def slow(db, identifier):
        await locked(db, identifier)
        clock["at"] = earlier.purge_after + timedelta(seconds=1)

    monkeypatch.setattr(trash, "now", lambda: clock["at"])
    monkeypatch.setattr(trash, "acquire_asset_lock", slow)
    late = await fam.c.post(f"{API}/trash/{earlier.id}/restore", headers=fam.h)
    assert (late.status_code, late.json()["detail"]) == (410, {"code": "erased"})
    assert photo not in await entry_photos(fam, order[0])
    assert len(await held(fam)) == 2


async def test_a_deleted_moment_holds_a_photo_another_moment_still_uses(fam):
    photo, (bath, park) = await on_two_moments(fam)
    await delete(fam, fam.h, bath)
    (entry,) = await held(fam)
    assert photo in entry.attachment_ids and entry.snapshot["shared"] == [photo]
    assert sorted(prefix.split("/")[3] for prefix in (await job_of(fam, entry)).storage_prefixes) == [
        value for value in bath["data"]["attachment_ids"] if value != photo]
    await take_off(fam, park, photo)
    restored = await fam.c.post(f"{API}/trash/{entry.id}/restore", headers=fam.h)
    assert restored.status_code == 200, restored.text
    assert restored.json()["record"]["data"]["attachment_ids"] == bath["data"]["attachment_ids"]
    await run_cleanup(fam)
    assert await stored(fam, photo)


async def test_deleting_a_shared_photo_for_good_ends_its_removals(fam):
    photo, (bath, park) = await on_two_moments(fam)
    await take_off(fam, bath, photo)
    assert len(await held(fam)) == 1
    assert (await fam.c.delete(f"{API}/attachments/{photo}", headers=fam.h)).status_code == 204
    assert await held(fam) == [] and photo not in await entry_photos(fam, park)
    await run_cleanup(fam, due=False)
    assert not await stored(fam, photo)


async def test_shared_holds_roll_out_only_after_cleanup_workers(fam):
    photo, (first, second) = await on_two_moments(fam, enabled=False)
    await take_off(fam, first, photo)
    assert await held(fam) == []
    await take_off(fam, second, photo)
    (ordinary,) = await held(fam)
    assert ordinary.attachment_ids == [photo]


async def test_disabling_new_shared_holds_preserves_existing_recovery(fam):
    photo, order, (earlier, later) = await taken_off_both(fam, 0)
    fam.api.settings.baby_shared_photo_holds_enabled = False
    erased = await fam.c.delete(f"{API}/trash/{later.id}", headers=fam.h)
    assert erased.status_code == 204, erased.text
    await run_cleanup(fam, due=False)
    assert await stored(fam, photo)
    restored = await fam.c.post(f"{API}/trash/{earlier.id}/restore", headers=fam.h)
    assert restored.status_code == 200, restored.text
    assert photo in await entry_photos(fam, order[0])


async def test_explicit_erase_after_both_removals_ends_every_hold(fam):
    photo, _, items = await taken_off_both(fam, 0)
    for _ in range(2):
        assert (await fam.c.delete(f"{API}/attachments/{photo}", headers=fam.h)).status_code == 204
    assert await held(fam) == []
    for item in items:
        assert (await fam.c.post(f"{API}/trash/{item.id}/restore", headers=fam.h)).status_code == 404
    await run_cleanup(fam, due=False)
    assert not await stored(fam, photo)


async def test_expiry_racing_an_uncommitted_delete_now_still_cleans_up(fam):
    photo, pair = await on_two_moments(fam)
    child = (await fam.c.post(API + "/children", headers=fam.h, json={"name": "K"})).json()
    diaper = await save(fam, fam.h, "diaper", child_id=child["id"], data={"type": "wet", "attachment_ids": [photo]})
    for record in pair:
        await take_off(fam, record, photo)
    await delete(fam, fam.h, diaper)
    diaper_hold, = [item for item in await held(fam) if item.snapshot.get("deleted_entry")]
    assert (await fam.c.delete(f"{API}/trash/{diaper_hold.id}", headers=fam.h)).status_code == 204
    await run_cleanup(fam, due=False)
    assert await stored(fam, photo)
    earlier, later = await held(fam)
    # The two releases overlap. Each transaction can still see the other one's hold.
    async with fam.api.sessions() as removing, fam.api.sessions() as sweeping:
        await trash.release(removing, [await removing.get(BabyTrash, later.id)], now())
        assert await purge_due(sweeping, at=earlier.purge_after) == 1
        await run_cleanup(fam, due=False)
        assert await stored(fam, photo)
        await removing.commit()
    await run_cleanup(fam, due=False)
    assert await held(fam) == [] and not await stored(fam, photo)


@pytest.mark.parametrize("restore", [True, False])
async def test_moving_last_live_link_preserves_original_photo_recovery(fam, restore):
    photo, (original, moving) = await on_two_moments(fam)
    await take_off(fam, original, photo)
    item, = await held(fam)
    moved = await fam.c.post(f"{API}/records/{moving['id']}/move", headers=fam.h,
                             json={"space_id": str(fam.personal), "revision": moving["revision"]})
    assert moved.status_code == 200, moved.text
    copied = moved.json()["data"]["attachment_ids"][-1]
    assert copied != photo
    async with fam.api.sessions() as db:
        source = await db.get(BabyAttachment, UUID(photo))
        assert (source.space_id, source.state) == (fam.family, "deleted")
        assert (await db.get(BabyAttachment, UUID(copied))).space_id == fam.personal
    await run_cleanup(fam)
    assert (await fam.c.get(f"{API}/trash/{item.id}/files/{photo}", headers=reads(fam)["other"])).status_code == 200
    if restore:
        response = await fam.c.post(f"{API}/trash/{item.id}/restore", headers=fam.h)
        assert response.status_code == 200, response.text
        assert photo in await entry_photos(fam, original)
    else:
        async with fam.api.sessions() as db:
            assert await purge_due(db, at=item.purge_after) == 1
    await run_cleanup(fam)
    assert await stored(fam, photo) == restore
    assert await stored(fam, copied)


async def test_family_creation_copies_a_held_personal_photo_once_for_the_batch(fam):
    fam.api.settings.baby_shared_photo_holds_enabled = True
    await recheck.add_user(fam.api, "new-parent")
    personal = await recheck.invites.personal(fam.api, "new-parent")
    headers = recheck.records.headers(personal, "new-parent", 1)
    photo, keep = [await recheck.upload(fam.api, personal, "new-parent") for _ in range(2)]
    original = await save(fam, headers, data={"moment": True, "just_me": True, "attachment_ids": [keep, photo]})
    moving = [await save(fam, headers, title=title, data={"moment": True, "attachment_ids": [photo]})
              for title in ("Park", "Bath")]
    await remove_photo(fam, headers, original, [keep])
    item, = await held(fam)
    created = await fam.c.post(API + "/family/invites", headers=headers,
                               json={"role": "parent", "publish_shared": True, "disclosure_version": 1})
    assert created.status_code == 201, created.text
    async with fam.api.sessions() as db:
        rows = [await db.get(BabyRecord, UUID(row["id"])) for row in moving]
        copied = rows[0].data["attachment_ids"][0]
        assert copied != photo and rows[1].data["attachment_ids"] == [copied]
        assert rows[0].space_id == rows[1].space_id != personal
        assert (await db.get(BabyAttachment, UUID(photo))).state == "deleted"
    await run_cleanup(fam)
    restored = await fam.c.post(f"{API}/trash/{item.id}/restore", headers=headers)
    assert restored.status_code == 200, restored.text
    async with fam.api.sessions() as db:
        assert photo in (await db.get(BabyRecord, UUID(original["id"]))).data["attachment_ids"]
    assert await stored(fam, copied)


async def copies(fam, item, count, *, newer=True, **changes):
    """Synthetic rows like `item`, each a second apart, newer or older than every item kept so far."""
    start = now() + timedelta(days=1) if newer else item.deleted_at - timedelta(days=1)
    async with fam.api.sessions() as db:
        db.add_all(BabyTrash(**{"space_id": item.space_id, "generation": item.generation, "deleted_by": item.deleted_by,
                                "kind": item.kind, "record_id": item.record_id, "attachment_ids": item.attachment_ids,
                                "snapshot": item.snapshot, "purge_after": item.purge_after,
                                "deleted_at": start - timedelta(seconds=n), **changes}) for n in range(count))
        await db.commit()


async def pages(fam, headers, limit):
    seen, before = [], None
    while True:
        page = await fam.c.get(API + "/trash", headers=headers, params={"limit": limit, **({"before": before} if before else {})})
        assert page.status_code == 200, page.text
        body = page.json()
        assert body["items"] or not seen, "a page with nothing on it after the first"
        seen.append([item["id"] for item in body["items"]])
        before = body["next"]
        if before is None:
            return seen


async def test_a_caregivers_older_milestone_is_still_listed_past_many_newer_hidden_items(fam):
    await caregivers_milestone(fam)
    own, parents = sorted(await held(fam), key=lambda item: bool(item.snapshot.get("parents")))
    record, _ = await moment(fam)
    await delete(fam, fam.h, record)
    hidden = next(item for item in await held(fam) if item.id not in {own.id, parents.id})
    # Newer than hers: the parents' own deletes, the parents' photos from her delete, and an older generation's.
    await copies(fam, hidden, 450)
    await copies(fam, parents, 150)
    await copies(fam, own, 150, generation=own.generation + 1)
    caregiver = reads(fam)["caregiver"]
    assert [item["id"] for item in await listed(fam, caregiver)] == [str(own.id)]
    # Paged, she gets the same one item and no hint of what she can't see.
    assert await pages(fam, caregiver, 1) == [[str(own.id)]]
    assert await pages(fam, caregiver, 50) == [[str(own.id)]]


async def test_a_parent_pages_through_every_item_newest_first(fam):
    record, _ = await moment(fam)
    await delete(fam, fam.h, record)
    oldest, = await held(fam)
    await copies(fam, oldest, 620)
    await copies(fam, oldest, 30, generation=oldest.generation + 1)
    async with fam.api.sessions() as db:
        ordered = [str(value) for value in await db.scalars(select(BabyTrash.id).where(
            BabyTrash.generation == oldest.generation).order_by(BabyTrash.deleted_at.desc(), BabyTrash.id.desc()))]
    assert len(ordered) == 621 and ordered[-1] == str(oldest.id)
    for headers in (reads(fam)["owner"], reads(fam)["other"]):
        seen = await pages(fam, headers, 200)
        assert [len(page) for page in seen] == [200, 200, 200, 21]
        assert sum(seen, []) == ordered
    # A build without paging gets the newest 500, as before.
    assert [item["id"] for item in await listed(fam, reads(fam)["owner"])] == ordered[:500]


async def test_the_next_page_neither_skips_nor_repeats_after_a_restore_or_delete_now(fam):
    for title in ("One", "Two", "Three", "Four", "Five", "Six"):
        record, _ = await moment(fam, photos=1, title=title)
        await delete(fam, fam.h, record)
    newest = [str(item.id) for item in reversed(await held(fam))]
    first = (await fam.c.get(API + "/trash", headers=fam.h, params={"limit": 2})).json()
    assert [item["id"] for item in first["items"]] == newest[:2]
    # One from the page she has, one from the page she hasn't read yet, and one past its 30 days.
    assert (await fam.c.post(f"{API}/trash/{newest[0]}/restore", headers=fam.h)).status_code == 200
    assert (await fam.c.delete(f"{API}/trash/{newest[2]}", headers=fam.h)).status_code == 204
    async with fam.api.sessions() as db:
        await db.execute(text("UPDATE baby_trash SET purge_after = deleted_at + interval '1 microsecond' WHERE id = :id"),
                         {"id": newest[4]})
        await db.commit()
    second = (await fam.c.get(API + "/trash", headers=fam.h, params={"limit": 2, "before": first["next"]})).json()
    assert [item["id"] for item in second["items"]] == [newest[3], newest[5]] and second["next"] is None
    # From the top again, her restore and erase are gone and the expired one isn't shown.
    assert await pages(fam, fam.h, 2) == [[newest[1], newest[3]], [newest[5]]]


async def test_paging_when_theres_nothing_or_exactly_a_page(fam):
    assert (await fam.c.get(API + "/trash", headers=fam.h, params={"limit": 3})).json() == {"items": [], "days": 30, "next": None}
    for title in ("One", "Two", "Three"):
        record, _ = await moment(fam, photos=0, title=title)
        await delete(fam, fam.h, record)
    exact = (await fam.c.get(API + "/trash", headers=fam.h, params={"limit": 3})).json()
    assert len(exact["items"]) == 3 and exact["next"] is None
    for bad in ("nonsense", "W10", trash.base64.urlsafe_b64encode(b'["2026-12-01T00:00:00+00:00", 12]').decode(),
                trash.base64.urlsafe_b64encode(b'["2026-12-01T00:00:00", "x"]').decode()):
        assert (await fam.c.get(API + "/trash", headers=fam.h, params={"before": bad})).status_code == 422
    for limit in (0, 501):
        assert (await fam.c.get(API + "/trash", headers=fam.h, params={"limit": limit})).status_code == 422


async def test_a_page_mark_from_another_family_shows_only_her_own(fam):
    personal = {**fam.h, "X-Baby-Space": str(fam.personal)}
    note = await save(fam, personal, title="Private", body="Just mine", data={"moment": True})
    await delete(fam, personal, note)
    record, _ = await moment(fam, fam.ho, uploader="other")
    await delete(fam, fam.ho, record)
    mine, family = sorted(await held(fam), key=lambda item: item.space_id != fam.personal)
    await copies(fam, mine, 5, newer=False)
    first = (await fam.c.get(API + "/trash", headers=reads(fam)["owner"], params={"limit": 1})).json()
    assert [item["id"] for item in first["items"]] == [str(family.id)] and first["next"]
    assert [len(page) for page in await pages(fam, reads(fam)["owner"], 2)] == [2, 2, 2, 1]
    # The other parent never sees her personal items or their count, even from her page mark.
    other = reads(fam)["other"]
    assert await pages(fam, other, 1) == [[str(family.id)]]
    after = (await fam.c.get(API + "/trash", headers=other, params={"limit": 1, "before": first["next"]})).json()
    assert after == {"items": [], "days": 30, "next": None}

async def child_named(fam, name):
    return (await fam.c.post(API + "/children", headers=fam.h, json={"name": name})).json()["id"]


async def moment_for(fam, child_id, **data):
    files = [await recheck.upload(fam.api, fam.family, "owner") for _ in range(2)]
    record = await save(fam, fam.h, title="Bath", child_id=child_id, data={"moment": True, "attachment_ids": files, **data})
    return await remove_photo(fam, fam.h, record, files[:1]), files


async def edit(fam, record, **changes):
    saved = await fam.c.patch(f"{API}/records/{record['id']}", headers=fam.h,
                              json={"revision": record["revision"], **changes})
    assert saved.status_code == 200, saved.text
    return saved.json()


async def restore_photo(fam, item, headers=None, **body):
    return await fam.c.post(f"{API}/trash/{item.id}/restore", headers=headers or fam.h, json=body)


async def test_a_photo_off_an_entry_given_another_baby_asks_before_it_goes_back(fam):
    first, second = await child_named(fam, "K"), await child_named(fam, "L")
    record, files = await moment_for(fam, first)
    item, = await held(fam)
    assert (item.snapshot["child_id"], item.snapshot["audience"]) == (first, "parents")
    record = await edit(fam, record, child_id=second)
    asked = await restore_photo(fam, item)
    assert asked.status_code == 409, asked.text
    detail = asked.json()["detail"]
    assert {key: detail[key] for key in ("code", "reason", "removed", "restore_to")} == {
        "code": "confirm_destination", "reason": "subject",
        "removed": {"child_id": first, "child_revision": 1, "audience": "parents"},
        "restore_to": {"child_id": second, "child_revision": 1, "audience": "parents"}}
    # Cancelling is doing nothing: the photo stays in Recently Deleted with its own expiry, its entry untouched.
    assert [(row.id, row.purge_after) for row in await held(fam)] == [(item.id, item.purge_after)]
    assert (await job_of(fam, item)).status == "queued"
    assert await entry_photos(fam, record) == files[:1]
    # A wrong or missing token never reattaches it.
    assert (await restore_photo(fam, item, confirm="0" * 64)).status_code == 409
    confirmed = await restore_photo(fam, item, confirm=detail["confirm"])
    assert confirmed.status_code == 200, confirmed.text
    assert (confirmed.json()["record"]["id"], confirmed.json()["record"]["child_id"]) == (record["id"], second)
    assert await entry_photos(fam, record) == files and await held(fam) == []


async def test_preview_after_two_profile_edits_cannot_restore_even_if_destination_reverts(fam):
    first, second = await child_named(fam, "K"), await child_named(fam, "L")
    record, files = await moment_for(fam, first)
    item, = await held(fam)
    record = await edit(fam, record, child_id=second)
    path = f"{API}/trash/{item.id}/restore-choice"
    for revision in (1, 2):
        corrected = await fam.c.patch(f"{API}/children/{second}", headers=fam.ho,
                                      json={"revision": revision, "name": f"Name {revision}"})
        assert corrected.status_code == 200
    preview = await fam.c.post(path, headers=fam.h, json={"to": "preview"})
    assert preview.status_code == 409
    detail = preview.json()["detail"]
    assert detail["restore_to"]["child_revision"] == 3
    record = await edit(fam, record, child_id=first)
    again = await fam.c.post(path, headers=fam.h, json={"to": "preview"})
    assert again.status_code == 409 and again.json()["detail"]["restore_to"]["child_id"] == first
    assert await entry_photos(fam, record) == files[:1]
    assert [(row.id, row.purge_after) for row in await held(fam)] == [(item.id, item.purge_after)]


async def test_profile_correction_requires_a_new_photo_confirmation(fam):
    first, second = await child_named(fam, "K"), await child_named(fam, "L")
    record, files = await moment_for(fam, first)
    item, = await held(fam)
    record = await edit(fam, record, child_id=second)
    token = (await restore_photo(fam, item)).json()["detail"]["confirm"]
    corrected = await fam.c.patch(f"{API}/children/{second}", headers=fam.ho,
                                  json={"revision": 1, "name": "M", "birth_date": "2025-04-03"})
    assert corrected.status_code == 200, corrected.text
    stale = await restore_photo(fam, item, confirm=token)
    assert stale.status_code == 409, stale.text
    fresh = stale.json()["detail"]
    assert fresh["confirm"] != token and fresh["restore_to"]["child_revision"] == 2
    assert await entry_photos(fam, record) == files[:1]
    assert (await restore_photo(fam, item, confirm=fresh["confirm"])).status_code == 200


async def test_a_change_during_confirmation_asks_again(fam):
    first, second, third = await child_named(fam, "K"), await child_named(fam, "L"), await child_named(fam, "M")
    record, files = await moment_for(fam, first)
    item, = await held(fam)
    record = await edit(fam, record, child_id=second)
    token = (await restore_photo(fam, item)).json()["detail"]["confirm"]
    # The other parent moves it again while she's looking.
    record = await edit(fam, record, child_id=third)
    stale = await restore_photo(fam, item, confirm=token)
    assert stale.status_code == 409, stale.text
    fresh = stale.json()["detail"]
    assert fresh["restore_to"] == {"child_id": third, "child_revision": 1, "audience": "parents"} and fresh["confirm"] != token
    # Even a round trip back to the same baby invalidates what she confirmed.
    record = await edit(fam, record, child_id=second)
    assert (await restore_photo(fam, item, confirm=token)).status_code == 409
    assert await entry_photos(fam, record) == files[:1]
    assert [row.id for row in await held(fam)] == [item.id]
    await edit(fam, record, child_id=first)
    again = await restore_photo(fam, item, confirm=token)
    assert again.status_code == 409
    detail = again.json()["detail"]
    assert detail["reason"] == "changed" and detail["restore_to"]["child_id"] == first
    assert (await restore_photo(fam, item, confirm=detail["confirm"])).status_code == 200


async def test_detaching_the_baby_asks_too_and_restricted_recovery_stays_in_the_space(fam):
    child = await child_named(fam, "K")
    record, files = await moment_for(fam, child)
    item, = await held(fam)
    record = await edit(fam, record, child_id=None)
    detail = (await restore_photo(fam, item)).json()["detail"]
    assert (detail["code"], detail["reason"], detail["restore_to"]) == (
        "confirm_destination", "subject", {"child_id": None, "audience": "parents"})
    kept = await restore_photo(fam, item, to="restricted")
    assert kept.status_code == 200, kept.text
    new = kept.json()["record"]
    recovered, = new["data"]["attachment_ids"]
    assert recovered not in files
    assert (new["space_id"], new["child_id"], new["data"]) == (str(fam.family), None, {"private_recovery": True, "attachment_ids": [recovered]})
    assert await entry_photos(fam, record) == files[:1]


async def test_showing_the_entry_to_caregivers_asks_before_more_people_see_the_photo(fam):
    child = await child_named(fam, "K")
    record, files = await moment_for(fam, child)
    item, = await held(fam)
    record = await edit(fam, record, data={**record["data"], "caregivers": True})
    detail = (await restore_photo(fam, item)).json()["detail"]
    assert (detail["code"], detail["reason"], detail["removed"]["audience"], detail["restore_to"]["audience"]) == (
        "confirm_destination", "audience", "parents", "caregivers")
    assert (await fam.c.get(f"{API}/attachments/{files[1]}", headers=reads(fam)["caregiver"])).status_code == 404
    confirmed = await restore_photo(fam, item, confirm=detail["confirm"])
    assert confirmed.status_code == 200, confirmed.text
    assert (await fam.c.get(f"{API}/attachments/{files[1]}", headers=reads(fam)["caregiver"])).status_code == 200


async def test_a_narrower_audience_and_an_older_build_restore_without_asking(fam):
    child = await child_named(fam, "K")
    record, files = await moment_for(fam, child, caregivers=True)
    item, = await held(fam)
    assert item.snapshot["audience"] == "caregivers"
    record = await edit(fam, record, data={**record["data"], "caregivers": False})
    # An older build sends an empty body.
    back = await restore_photo(fam, item)
    assert back.status_code == 200, back.text
    assert await entry_photos(fam, record) == files


async def test_removing_a_photo_in_the_same_save_that_moves_the_baby_records_the_old_baby(fam):
    first, second = await child_named(fam, "K"), await child_named(fam, "L")
    files = [await recheck.upload(fam.api, fam.family, "owner") for _ in range(2)]
    record = await save(fam, fam.h, title="Bath", child_id=first, data={"moment": True, "attachment_ids": files})
    record = await edit(fam, record, child_id=second, data={**record["data"], "attachment_ids": files[:1]})
    item, = await held(fam)
    assert item.snapshot["child_id"] == first
    assert (await restore_photo(fam, item)).json()["detail"]["reason"] == "subject"


async def test_a_caregiver_cant_confirm_a_new_destination(fam):
    first, second = await child_named(fam, "K"), await child_named(fam, "L")
    own = await recheck.upload(fam.api, fam.family, "caregiver")
    milestone = await save(fam, fam.hc, "milestone", title="Rolls", child_id=first,
                           data={"milestone_id": "4m-motor-1", "attachment_ids": [own]})
    milestone = await remove_photo(fam, fam.hc, milestone, [])
    item, = await held(fam)
    await edit(fam, milestone, child_id=second)
    refused = await restore_photo(fam, item, fam.hc)
    assert (refused.status_code, refused.json()["detail"]) == (403, {"code": "needs_parent"})
    assert (await restore_photo(fam, item, fam.hc, to="restricted")).status_code == 403
    assert [row.id for row in await held(fam)] == [item.id]


async def test_a_hold_from_before_audiences_were_recorded_restores_only_when_proven(fam):
    child = await child_named(fam, "K")
    record, files = await moment_for(fam, child)
    item, = await held(fam)
    async with fam.api.sessions() as db:
        row = await db.get(BabyTrash, item.id)
        row.snapshot = {key: value for key, value in row.snapshot.items() if key not in ("audience", "labor")}
        await db.commit()
    shown = await edit(fam, record, data={**record["data"], "caregivers": True})
    unproven = await restore_photo(fam, item)
    assert (unproven.status_code, unproven.json()["detail"]) == (409, {"code": "unverified_origin"})
    await edit(fam, shown, data={**shown["data"], "caregivers": False})
    # A legacy snapshot can be from after reassignment even if its child matches.
    back = await restore_photo(fam, item)
    assert back.status_code == 409 and back.json()["detail"]["code"] == "unverified_origin"
    assert await entry_photos(fam, record) == files[:1]


async def test_a_birth_day_photo_never_leaves_its_own_entry(fam):
    personal = {**fam.h, "X-Baby-Space": str(fam.personal)}
    files = [await recheck.upload(fam.api, fam.personal, "owner") for _ in range(2)]
    step = await save(fam, personal, data={"birth_step": "check", "check": {}, "attachment_ids": files})
    await remove_photo(fam, personal, step, files[:1])
    item, = await held(fam)
    assert item.snapshot["labor"] is True and item.snapshot["audience"] == "owner"
    refused = await fam.c.post(f"{API}/trash/{item.id}/restore", headers=personal, json={"to": "restricted"})
    assert (refused.status_code, refused.json()["detail"]) == (409, {"code": "stays_on_entry"})
    back = await fam.c.post(f"{API}/trash/{item.id}/restore", headers=personal, json={})
    assert back.status_code == 200, back.text
    assert back.json()["record"]["data"]["attachment_ids"] == files


async def test_a_visit_paper_recovered_apart_stays_the_parents(fam):
    child = await child_named(fam, "K")
    files = [await recheck.upload(fam.api, fam.family, "owner") for _ in range(2)]
    visit = await save(fam, fam.h, "event", title="Checkup", child_id=child,
                       data={"category": "appointment", "timezone": "Pacific/Guam", "attachment_ids": files})
    visit = await remove_photo(fam, fam.h, visit, files[:1])
    item, = await held(fam)
    assert item.snapshot["audience"] == "parents"
    await delete(fam, fam.h, visit)
    kept = await restore_photo(fam, item, to="restricted")
    assert kept.status_code == 200, kept.text
    new = kept.json()["record"]
    recovered, = new["data"]["attachment_ids"]
    assert recovered not in files
    assert (new["kind"], new["data"], new["child_id"]) == ("journal", {"private_recovery": True, "attachment_ids": [recovered]}, None)
    assert (await fam.c.get(f"{API}/records/{new['id']}", headers=reads(fam)["caregiver"])).status_code == 404
    assert (await fam.c.get(f"{API}/attachments/{files[1]}", headers=reads(fam)["caregiver"])).status_code == 404
    async with fam.api.sessions() as db:
        assert (await db.get(BabyRecord, UUID(visit["id"]))).deleted_at is not None

async def test_legacy_birth_photo_cannot_be_recovered_as_an_ordinary_journal(fam):
    files = [await recheck.upload(fam.api, fam.family, "owner") for _ in range(2)]
    step = await save(fam, fam.h, data={"birth_step": "check", "check": {}, "attachment_ids": files})
    await remove_photo(fam, fam.h, step, files[:1])
    item, = await held(fam)
    async with fam.api.sessions() as db:
        row = await db.get(BabyTrash, item.id)
        row.snapshot = {key: value for key, value in row.snapshot.items() if key not in ("audience", "labor")}
        await db.commit()
    denied = await restore_photo(fam, item, to="restricted")
    assert denied.status_code == 409 and denied.json()["detail"]["code"] == "unverified_origin"
    assert (await held(fam))[0].purge_after == item.purge_after


async def test_private_recovery_never_reopens_caregivers_upload(fam):
    child = await child_named(fam, "K")
    own = await recheck.upload(fam.api, fam.family, "caregiver")
    milestone = await save(fam, fam.hc, "milestone", title="Sits", child_id=child,
                           data={"milestone_id": "6m-motor-1", "attachment_ids": [own]})
    await remove_photo(fam, fam.hc, milestone, [])
    item, = await held(fam)
    restored = await restore_photo(fam, item, to="restricted")
    assert restored.status_code == 200, restored.text
    private, = restored.json()["record"]["data"]["attachment_ids"]
    gallery = await fam.c.get(f"{API}/records", headers=fam.h, params={
        "files": "true", "child_id": child, "include_general": "true", "kinds": "journal"})
    assert gallery.status_code == 200, gallery.text
    assert gallery.json()["items"] == [] and gallery.json()["total"] == 0
    assert private != own
    for value in (private, own):
        for suffix in ("", "/metadata"):
            assert (await fam.c.get(f"{API}/attachments/{value}{suffix}", headers=reads(fam)["caregiver"])).status_code == 404
    assert (await fam.c.get(f"{API}/attachments/{private}?size=journal", headers=reads(fam)["other"])).status_code == 200


async def test_private_recovery_does_not_reattach_when_shared_milestone_returns(fam):
    child = await child_named(fam, "K")
    photo = await recheck.upload(fam.api, fam.family, "owner")
    milestone = await save(fam, fam.h, "milestone", title="Sits", child_id=child,
                           data={"milestone_id": "6m-motor-1", "attachment_ids": [photo], "caregivers": True})
    await delete(fam, fam.hc, milestone)
    items = await held(fam)
    apart = next(row for row in items if row.kind == "file")
    entry = next(row for row in items if row.kind == "entry")
    restored = await restore_photo(fam, apart, to="restricted")
    assert restored.status_code == 200, restored.text
    private, = restored.json()["record"]["data"]["attachment_ids"]
    gallery = await fam.c.get(f"{API}/records", headers=fam.h, params={
        "files": "true", "child_id": child, "include_general": "true", "kinds": "journal"})
    assert gallery.status_code == 200, gallery.text
    assert gallery.json()["items"] == [] and gallery.json()["total"] == 0
    remaining, = await held(fam)
    assert photo not in remaining.snapshot["data"]["attachment_ids"]
    back = await restore_photo(fam, entry)
    assert back.status_code == 200, back.text
    assert not back.json()["record"]["data"].get("attachment_ids")
    for value in (photo, private):
        assert (await fam.c.get(f"{API}/attachments/{value}", headers=reads(fam)["caregiver"])).status_code == 404


async def test_recovery_cannot_feature_on_today_or_ask_or_become_a_moment(fam):
    from app.domains.baby.queries import not_labor_condition
    from app.domains.baby.today import usable

    _, files = await moment_for(fam, await child_named(fam, "K"))
    item, = await held(fam)
    recovered = (await restore_photo(fam, item, to="restricted")).json()["record"]
    private, = recovered["data"]["attachment_ids"]
    async with fam.api.sessions() as db:
        assert not await usable(db, [files[1], private])
        assert not await db.scalar(select(BabyRecord.id).where(BabyRecord.id == UUID(recovered["id"]), not_labor_condition()))
    changed = await fam.c.patch(f"{API}/records/{recovered['id']}", headers=fam.h,
                                json={"revision": 1, "data": {"moment": True, "attachment_ids": [private]}})
    assert changed.status_code == 403


async def test_deleted_child_on_whole_entry_requires_parent_and_leaves_split_hold(fam):
    milestone, parents, own = await caregivers_milestone(fam)
    entry = next(row for row in await held(fam) if row.kind == "entry")
    async with fam.api.sessions() as db:
        (await db.get(BabyChild, UUID(milestone["child_id"]))).deleted_at = now()
        await db.commit()
    assert (await restore_photo(fam, entry, fam.hc)).status_code == 403
    answer = await restore_photo(fam, entry)
    assert answer.status_code == 409
    detail = answer.json()["detail"]
    assert detail["original_only"] and detail["removed"]["child_unavailable"]
    assert detail["restore_to"]["child_id"] is None
    preview = await fam.c.post(f"{API}/trash/{entry.id}/restore-choice", headers=fam.h,
                               json={"to": "preview", "confirm": detail["confirm"]})
    assert preview.status_code == 409 and preview.json()["detail"] == detail
    restored = await restore_photo(fam, entry, confirm=detail["confirm"])
    assert restored.json()["record"]["data"]["attachment_ids"] == [own]
    remaining, = await held(fam)
    assert remaining.attachment_ids == [parents]


async def test_birth_photo_does_not_follow_edited_or_deleted_entry(fam):
    files = [await recheck.upload(fam.api, fam.family, "owner") for _ in range(2)]
    record = await save(fam, fam.h, data={"birth_step": "check", "check": {}, "attachment_ids": files})
    await remove_photo(fam, fam.h, record, files[:1])
    item, = await held(fam)
    async with fam.api.sessions() as db:
        row = await db.get(BabyRecord, UUID(record["id"]))
        row.data = {"attachment_ids": files[:1]}
        await db.commit()
    for choice in [{}, {"confirm": "stale"}, {"to": "restricted"}]:
        assert (await restore_photo(fam, item, **choice)).json()["detail"]["code"] == "stays_on_entry"
    async with fam.api.sessions() as db:
        (await db.get(BabyRecord, UUID(record["id"]))).deleted_at = now()
        await db.commit()
    assert (await restore_photo(fam, item)).json()["detail"]["code"] == "stays_on_entry"


@pytest.mark.parametrize("expired", [True, False])
async def test_recovery_checks_original_cleanup_before_copy(fam, monkeypatch, expired):
    from unittest.mock import AsyncMock

    from app.domains.baby import moves

    stage = AsyncMock(wraps=moves.stage_copies)
    monkeypatch.setattr(moves, "stage_copies", stage)
    _, _ = await moment_for(fam, await child_named(fam, "K"))
    item, = await held(fam)
    if expired:
        async with fam.api.sessions() as db:
            (await db.get(DeletionCleanupJob, item.cleanup_job_id)).next_attempt_at = now()
            await db.commit()
    result = await fam.c.post(f"{API}/trash/{item.id}/restore-choice", headers=fam.h, json={"to": "restricted"})
    assert result.status_code == (410 if expired else 200), result.text
    assert stage.await_count == (0 if expired else 1)


@pytest.mark.parametrize("shared_holds", [False, True])
@pytest.mark.parametrize("remove_entry", [True, False])
async def test_birth_day_protection_created_during_private_copy(fam, monkeypatch, remove_entry, shared_holds):
    from app.domains.baby import moves

    photo, pair = await on_two_moments(fam)
    await take_off(fam, pair[0], photo)
    item, = await held(fam)
    fam.api.settings.baby_shared_photo_holds_enabled = shared_holds
    stage = moves.stage_copies
    receipts = []

    async def stage_then_protect(db, actor, snapshots, **kwargs):
        await stage(db, actor, snapshots, **kwargs)
        receipts.append(db.info["baby_move_files"][UUID(photo)][3])
        step = await save(fam, fam.ho, data={"birth_step": "check", "check": {}, "attachment_ids": [photo]})
        if remove_entry:
            await delete(fam, fam.ho, step)
        else:
            await remove_photo(fam, fam.ho, step, [])

    monkeypatch.setattr(moves, "stage_copies", stage_then_protect)
    path = f"{API}/trash/{item.id}/restore-choice"
    for _ in range(2):
        result = await fam.c.post(path, headers=fam.h, json={"to": "restricted"})
        assert result.status_code == 409, result.text
        assert result.json()["detail"]["code"] == "stays_on_entry"
    assert len(receipts) == 1
    assert (await restore_photo(fam, item)).json()["detail"]["code"] == "stays_on_entry"
    async with fam.api.sessions() as db:
        assert (await db.get(BabyTrash, item.id)).purge_after == item.purge_after
        assert (await db.get(DeletionCleanupJob, receipts[0])).status == "queued"
        assert not await db.scalar(select(BabyRecord.id).where(BabyRecord.data.contains({"private_recovery": True})))


@pytest.mark.parametrize("remove_entry", [True, False])
@pytest.mark.parametrize("erase_birth_hold", [False, True])
async def test_earlier_milestone_hold_loses_access_after_birth_day_removal(fam, remove_entry, erase_birth_hold):
    fam.api.settings.baby_shared_photo_holds_enabled = True
    child = await child_named(fam, "K")
    photo = await recheck.upload(fam.api, fam.family, "caregiver")
    pair = [await save(fam, fam.hc, "milestone", title="First", child_id=child,
                       data={"milestone_id": key, "attachment_ids": [photo]})
            for key in ("6m-motor-1", "2m-social-1")]
    await remove_photo(fam, fam.hc, pair[0], [])
    original, = await held(fam)
    path = f"{API}/trash/{original.id}"
    picture = f"{path}/files/{photo}"
    caregiver = reads(fam)["caregiver"]
    assert (await fam.c.get(picture, headers=caregiver)).status_code == 200
    step = await save(fam, fam.h, data={"birth_step": "check", "check": {}, "attachment_ids": [photo]})
    if remove_entry:
        await delete(fam, fam.h, step)
    else:
        await remove_photo(fam, fam.h, step, [])
    if not erase_birth_hold:
        await delete(fam, fam.hc, pair[1])
    # Simulate a hold written before older removals were marked at unlink.
    async with fam.api.sessions() as db:
        older = await db.get(BabyTrash, original.id)
        assert photo in older.snapshot["protected_files"]
        older.snapshot = {k: v for k, v in older.snapshot.items() if k != "protected_files"}
        await db.commit()
    if erase_birth_hold:
        birth, = [item for item in await held(fam) if str(item.record_id) == step["id"]]
        assert (await fam.c.delete(f"{API}/trash/{birth.id}", headers=fam.h)).status_code == 204
        remaining, = await held(fam)
        assert (remaining.id, remaining.purge_after) == (original.id, original.purge_after)
    assert str(original.id) not in {item["id"] for item in await listed(fam, caregiver)}
    assert (await fam.c.get(picture, headers=caregiver)).status_code == 404
    assert (await fam.c.post(path + "/restore", headers=fam.hc)).status_code == 404
    assert (await fam.c.delete(path, headers=fam.hc)).status_code == 404
    assert (await fam.c.get(picture, headers=reads(fam)["owner"])).status_code == 200


@pytest.mark.parametrize("shared_holds", [False, True])
async def test_legacy_birth_day_expiry_preserves_later_milestone_privacy(fam, monkeypatch, shared_holds):
    fam.api.settings.baby_shared_photo_holds_enabled = True
    photo = await recheck.upload(fam.api, fam.family, "caregiver")
    milestone = await save(fam, fam.hc, "milestone", title="Sits", child_id=await child_named(fam, "K"),
                           data={"milestone_id": "6m-motor-1", "attachment_ids": [photo]})
    step = await save(fam, fam.h, data={"birth_step": "check", "check": {}, "attachment_ids": [photo]})
    await delete(fam, fam.h, step)
    await remove_photo(fam, fam.hc, milestone, [])
    birth, later = await held(fam)
    fam.api.settings.baby_shared_photo_holds_enabled = shared_holds
    async with fam.api.sessions() as db:
        earlier = await db.get(BabyTrash, birth.id)
        if not shared_holds:
            # Before shared holds, only the entry snapshot named this photo.
            earlier.attachment_ids = []
            earlier.snapshot = {k: v for k, v in earlier.snapshot.items() if k != "shared"}
        earlier.deleted_at -= timedelta(days=5)
        earlier.purge_after -= timedelta(days=5)
        at = earlier.purge_after + timedelta(seconds=1)
        survivor = await db.get(BabyTrash, later.id)
        survivor.snapshot = {k: v for k, v in survivor.snapshot.items() if k != "protected_files"}
        await db.commit()
    monkeypatch.setattr(trash, "now", lambda: at)
    path = f"{API}/trash/{later.id}"
    caregiver = reads(fam)["caregiver"]

    async def check_access():
        assert await listed(fam, caregiver) == []
        assert (await fam.c.get(f"{path}/files/{photo}", headers=caregiver)).status_code == 404
        assert (await restore_photo(fam, later, fam.hc)).status_code == 404
        result = await fam.c.post(path + "/restore-choice", headers=fam.h, json={"to": "restricted"})
        assert result.status_code == 409 and result.json()["detail"]["code"] == "stays_on_entry"

    await check_access()
    async with fam.api.sessions() as busy, fam.api.sessions() as sweep:
        await busy.get(BabyTrash, later.id, with_for_update=True)
        assert await purge_due(sweep, at=at) == 0
    # Pause the list after it has already loaded the unmarked item.
    attachments = trash.attachments_of

    async def sweep_before_files(db, access, items):
        monkeypatch.setattr(trash, "attachments_of", attachments)
        async with fam.api.sessions() as sweep:
            assert await purge_due(sweep, at=at) == 1
        return await attachments(db, access, items)

    monkeypatch.setattr(trash, "attachments_of", sweep_before_files)
    await check_access()
    remaining, = await held(fam)
    assert (remaining.id, remaining.purge_after) == (later.id, later.purge_after)


async def test_birth_expiry_defers_while_milestone_removal_is_in_flight(fam, monkeypatch):
    fam.api.settings.baby_shared_photo_holds_enabled = True
    photo = await recheck.upload(fam.api, fam.family, "caregiver")
    milestone = await save(fam, fam.hc, "milestone", title="Sits", child_id=await child_named(fam, "K"),
                           data={"milestone_id": "6m-motor-1", "attachment_ids": [photo]})
    step = await save(fam, fam.h, data={"birth_step": "check", "check": {}, "attachment_ids": [photo]})
    await delete(fam, fam.h, step)
    birth, = await held(fam)
    retire = trash.retire_unreferenced_attachments
    swept = []

    async def sweep_during_removal(*args, **kwargs):
        async with fam.api.sessions() as sweep:
            swept.append(await purge_due(sweep, at=birth.purge_after))
        await retire(*args, **kwargs)

    monkeypatch.setattr(trash, "retire_unreferenced_attachments", sweep_during_removal)
    await remove_photo(fam, fam.hc, milestone, [])
    assert swept == [0]
    async with fam.api.sessions() as db:
        assert await purge_due(db, at=birth.purge_after) == 1
    remaining, = await held(fam)
    assert photo in remaining.snapshot["protected_files"]
    assert await listed(fam, reads(fam)["caregiver"]) == []


async def test_birth_day_move_during_private_recovery_protects_source(fam, monkeypatch):
    from app.domains.baby import moves

    fam.api.settings.baby_shared_photo_holds_enabled = True
    child = await child_named(fam, "K")
    photo = await recheck.upload(fam.api, fam.family, "caregiver")
    pair = [await save(fam, fam.hc, "milestone", title="First", child_id=child,
                       data={"milestone_id": key, "attachment_ids": [photo]})
            for key in ("6m-motor-1", "2m-social-1")]
    await remove_photo(fam, fam.hc, pair[0], [])
    original, = await held(fam)
    stage = moves.stage_copies

    async def stage_then_move(db, actor, snapshots, **kwargs):
        await stage(db, actor, snapshots, **kwargs)
        if not kwargs.get("private"):
            return
        step = await save(fam, fam.h, data={"birth_step": "check", "check": {}, "attachment_ids": [photo]})
        fam.api.settings.baby_shared_photo_holds_enabled = False
        await remove_photo(fam, fam.h, pair[1], [])
        moved = await fam.c.post(f"{API}/records/{step['id']}/move", headers=fam.h,
                                 json={"space_id": str(fam.personal), "revision": step["revision"]})
        assert moved.status_code == 200, moved.text

    monkeypatch.setattr(moves, "stage_copies", stage_then_move)
    path = f"{API}/trash/{original.id}"
    result = await fam.c.post(path + "/restore-choice", headers=fam.ho, json={"to": "restricted"})
    assert result.status_code == 409, result.text
    assert result.json()["detail"]["code"] == "stays_on_entry"
    assert (await fam.c.get(f"{path}/files/{photo}", headers=reads(fam)["caregiver"])).status_code == 404
    assert (await restore_photo(fam, original)).json()["detail"]["code"] == "stays_on_entry"
    assert (await held(fam))[0].purge_after == original.purge_after


async def test_labor_link_at_removal_outlives_birth_entry(fam):
    fam.api.settings.baby_shared_photo_holds_enabled = True
    child = await child_named(fam, "K")
    photo = await recheck.upload(fam.api, fam.family, "owner")
    milestone = await save(fam, fam.h, "milestone", title="Sits", child_id=child,
                           data={"milestone_id": "6m-motor-1", "attachment_ids": [photo], "caregivers": True})
    step = await save(fam, fam.h, data={"birth_step": "check", "check": {}, "attachment_ids": [photo]})
    await remove_photo(fam, fam.h, milestone, [])
    item, = await held(fam)
    await delete(fam, fam.h, step)
    for choice in [{}, {"to": "restricted"}]:
        assert (await restore_photo(fam, item, **choice)).json()["detail"]["code"] == "stays_on_entry"


async def test_mixed_birth_milestone_restores_text_and_ordinary_photo(fam):
    fam.api.settings.baby_shared_photo_holds_enabled = True
    child = await child_named(fam, "K")
    protected, ordinary = [await recheck.upload(fam.api, fam.family, "owner") for _ in range(2)]
    milestone = await save(fam, fam.h, "milestone", title="Sits", child_id=child,
                           data={"milestone_id": "6m-motor-1", "attachment_ids": [protected, ordinary]})
    await save(fam, fam.h, data={"birth_step": "check", "check": {}, "attachment_ids": [protected]})
    await delete(fam, fam.h, milestone)
    entry, = await held(fam)
    result = await restore_photo(fam, entry)
    assert result.status_code == 200, result.text
    row = result.json()["record"]
    assert row["title"] == "Sits" and row["data"]["attachment_ids"] == [ordinary]
    retained, = await held(fam)
    assert retained.attachment_ids == [protected] and retained.purge_after == entry.purge_after
    assert (await restore_photo(fam, retained, to="restricted")).status_code == 409


@pytest.mark.parametrize("legacy_personal", [False, True])
async def test_detached_milestone_keeps_ready_snapshot_photo_after_confirmation(fam, legacy_personal):
    fam.api.settings.baby_shared_photo_holds_enabled = False
    space = fam.personal if legacy_personal else fam.family
    headers = {**fam.h, "X-Baby-Space": str(space)}
    child = (await fam.c.post(API + "/children", headers=headers, json={"name": "K"})).json()["id"]
    photo = await recheck.upload(fam.api, space, "owner")
    await save(fam, headers, title="Other", data={"attachment_ids": [photo]})
    milestone = await save(fam, headers, "milestone", title="Sits", child_id=child,
                           data={"milestone_id": "6m-motor-1", "attachment_ids": [photo]})
    await delete(fam, headers, milestone)
    entry, = await held(fam)
    assert not entry.attachment_ids
    async with fam.api.sessions() as db:
        (await db.get(BabyChild, UUID(child))).deleted_at = now()
        if legacy_personal:
            old = await db.get(BabyTrash, entry.id)
            old.snapshot = {key: value for key, value in old.snapshot.items() if key != "split_files"}
        await db.commit()
    prompt = await restore_photo(fam, entry, headers)
    assert prompt.status_code == 409
    result = await restore_photo(fam, entry, headers, confirm=prompt.json()["detail"]["confirm"])
    assert result.status_code == 200
    assert result.json()["record"]["data"]["attachment_ids"] == [photo]


@pytest.mark.parametrize("whole", [True, False])
async def test_due_birth_cleanup_does_not_reject_milestone_removal(fam, whole):
    fam.api.settings.baby_shared_photo_holds_enabled = False
    photo = await recheck.upload(fam.api, fam.family, "caregiver")
    second = await recheck.upload(fam.api, fam.family, "owner")
    milestone = await save(fam, fam.hc, "milestone", title="Sits", child_id=await child_named(fam, "K"),
                           data={"milestone_id": "6m-motor-1", "attachment_ids": [photo]})
    step = await save(fam, fam.h, data={"birth_step": "check", "check": {}, "attachment_ids": [photo, second]})
    await delete(fam, fam.h, step)
    birth, = await held(fam)
    async with fam.api.sessions() as db:
        job = await db.get(DeletionCleanupJob, birth.cleanup_job_id)
        prefixes = list(job.storage_prefixes)
        job.next_attempt_at = now()
        await db.commit()
    if whole:
        await delete(fam, fam.hc, milestone)
    else:
        await remove_photo(fam, fam.hc, milestone, [])
    assert (await job_of(fam, birth)).storage_prefixes == prefixes
    assert all(not item["files"] for item in await listed(fam, reads(fam)["caregiver"]))
    later, = [item for item in await held(fam) if photo in item.attachment_ids]
    assert photo in later.snapshot["protected_files"]


@pytest.mark.parametrize(("legacy", "detached", "already_dismissed"), [
    (False, False, False), (False, True, False), (True, False, False), (True, True, False), (True, True, True),
])
async def test_milestone_cannot_reclaim_a_released_split_photo(fam, legacy, detached, already_dismissed):
    fam.api.settings.baby_shared_photo_holds_enabled = True
    child = await child_named(fam, "K")
    photo = await recheck.upload(fam.api, fam.family, "owner")
    other = await save(fam, fam.h, title="Other", data={"attachment_ids": [photo]})
    milestone = await save(fam, fam.h, "milestone", title="Sits", child_id=child,
                           data={"milestone_id": "6m-motor-1", "attachment_ids": [photo]})
    await delete(fam, fam.hc, milestone)
    entries = await held(fam)
    entry = next(row for row in entries if row.kind == "entry")
    apart = next(row for row in entries if row.kind == "file")
    async with fam.api.sessions() as db:
        if legacy:
            old = await db.get(BabyTrash, entry.id)
            old.snapshot = {key: value for key, value in old.snapshot.items() if key != "split_files"}
        if detached:
            (await db.get(BabyChild, UUID(child))).deleted_at = now()
        if already_dismissed:
            # Simulate a dismissal that already happened before upgrade.
            await db.delete(await db.get(BabyTrash, apart.id))
        await db.commit()
    if not already_dismissed:
        assert (await fam.c.delete(f"{API}/trash/{apart.id}", headers=fam.ho)).status_code == 204
    restored = await restore_photo(fam, entry)
    assert restored.status_code == 200, restored.text
    assert not restored.json()["record"]["data"]["attachment_ids"]
    async with fam.api.sessions() as db:
        assert (await db.get(BabyRecord, UUID(other["id"]))).data["attachment_ids"] == [photo]
        assert (await db.get(BabyAttachment, UUID(photo))).state == "ready"


async def test_private_copy_deadline_passes_during_claim(fam, monkeypatch):
    from app.domains.baby import moves

    await moment_for(fam, await child_named(fam, "K"))
    item, = await held(fam)
    due = (await job_of(fam, item)).next_attempt_at
    original = moves.claim_copy

    async def delayed(*args):
        identifier = await original(*args)
        monkeypatch.setattr(trash, "now", lambda: due)
        return identifier

    monkeypatch.setattr(moves, "claim_copy", delayed)
    refused = await restore_photo(fam, item, to="restricted")
    assert refused.status_code == 410, refused.text
    assert (await held(fam))[0].id == item.id
    assert (await job_of(fam, item)).next_attempt_at == due


async def test_private_copy_restorer_loses_uploader_access_on_demotion(fam):
    await moment_for(fam, await child_named(fam, "K"))
    item, = await held(fam)
    restored = await restore_photo(fam, item, fam.ho, to="restricted")
    private, = restored.json()["record"]["data"]["attachment_ids"]
    path = f"{API}/attachments/{private}"
    assert (await fam.c.get(path + "/metadata", headers=reads(fam)["other"])).json()["private_recovery"]
    assert (await fam.c.get(path + "?size=journal-thumb", headers=reads(fam)["other"])).status_code == 200
    await demote(fam)
    for suffix in ("", "/metadata", "?size=thumb", "?size=journal", "?size=journal-thumb"):
        assert (await fam.c.get(path + suffix, headers=reads(fam)["other"])).status_code == 404
    assert private not in (await fam.c.get(API + "/changes", headers=reads(fam)["other"])).text
    assert private not in (await fam.c.get(API + "/export", headers=reads(fam)["other"])).text
    assert (await fam.c.get(path, headers=reads(fam)["owner"])).status_code == 404
    assert (await fam.c.get(path + "?size=journal", headers=reads(fam)["owner"])).status_code == 200
    await delete(fam, fam.h, restored.json()["record"])
    assert (await fam.c.delete(path, headers=fam.ho)).status_code == 404
    changes = await fam.c.get(API + "/changes", headers=reads(fam)["other"])
    assert changes.status_code == 200 and private not in changes.text
    kept, = await held(fam)
    assert kept.attachment_ids == [private]
    assert (await fam.c.delete(f"{API}/trash/{kept.id}", headers=fam.h)).status_code == 204
    assert not await held(fam)
    assert (await fam.c.delete(path, headers=fam.ho)).status_code == 404
    changes = await fam.c.get(API + "/changes", headers=reads(fam)["other"])
    assert changes.status_code == 200 and private not in changes.text


@pytest.mark.parametrize("hidden", [False, True])
@pytest.mark.parametrize("role", ["parent", "caregiver"])
async def test_caregiver_detached_entry_does_not_disclose_parent_hold(fam, hidden, role):
    child = await child_named(fam, "K")
    files = [await recheck.upload(fam.api, fam.family, "owner")] if hidden else []
    milestone = await save(fam, fam.h, "milestone", title="Sits", child_id=child,
                           data={"milestone_id": "6m-motor-1", "attachment_ids": files})
    await delete(fam, fam.hc, milestone)
    entry = next(row for row in await held(fam) if row.kind == "entry")
    async with fam.api.sessions() as db:
        (await db.get(BabyChild, UUID(child))).deleted_at = now()
        await db.commit()
    result = await restore_photo(fam, entry, fam.hc if role == "caregiver" else fam.h)
    assert result.status_code == 200, result.text
    assert not result.json()["record"]["data"].get("attachment_ids")
    assert [value for item in await held(fam) for value in item.attachment_ids] == files


async def test_shared_birth_photo_can_return_to_own_birth_entry(fam):
    fam.api.settings.baby_shared_photo_holds_enabled = True
    photo = await recheck.upload(fam.api, fam.family, "owner")
    data = {"birth_step": "check", "check": {}, "attachment_ids": [photo]}
    first = await save(fam, fam.h, data=data)
    await save(fam, fam.h, title="Second check", data=data)
    await remove_photo(fam, fam.h, first, [])
    item, = await held(fam)
    result = await restore_photo(fam, item)
    assert result.status_code == 200, result.text
    assert result.json()["record"]["data"]["attachment_ids"] == [photo]


async def test_new_birth_link_blocks_milestone_photo_restore(fam):
    fam.api.settings.baby_shared_photo_holds_enabled = True
    child = await child_named(fam, "K")
    photo = await recheck.upload(fam.api, fam.family, "owner")
    await save(fam, fam.h, data={"attachment_ids": [photo]})
    milestone = await save(fam, fam.h, "milestone", title="Sits", child_id=child,
                           data={"milestone_id": "6m-motor-1", "attachment_ids": [photo]})
    await remove_photo(fam, fam.h, milestone, [])
    item, = await held(fam)
    await save(fam, fam.h, data={"birth_step": "check", "check": {}, "attachment_ids": [photo]})
    result = await restore_photo(fam, item)
    assert result.json()["detail"]["code"] == "stays_on_entry"


async def test_older_mixed_parent_hold_restores_only_ordinary_photo(fam):
    fam.api.settings.baby_shared_photo_holds_enabled = True
    child = await child_named(fam, "K")
    protected, ordinary = [await recheck.upload(fam.api, fam.family, "owner") for _ in range(2)]
    milestone = await save(fam, fam.h, "milestone", title="Sits", child_id=child,
                           data={"milestone_id": "6m-motor-1", "attachment_ids": [protected, ordinary]})
    await save(fam, fam.h, data={"birth_step": "check", "check": {}, "attachment_ids": [protected]})
    await delete(fam, fam.hc, milestone)
    entry = next(row for row in await held(fam) if row.kind == "entry")
    async with fam.api.sessions() as db:
        # Recreate the single parent hold stored by earlier builds.
        files = list(await db.scalars(select(BabyTrash).where(BabyTrash.record_id == entry.record_id,
                                                            BabyTrash.kind == "file")))
        plain = next(row for row in files if ordinary in row.attachment_ids)
        birth = next(row for row in files if protected in row.attachment_ids)
        plain.attachment_ids = [ordinary, protected]
        plain.snapshot = {**plain.snapshot, "protected_files": [protected], "shared": [protected]}
        await db.delete(birth)
        await db.commit()
    restored = await restore_photo(fam, entry)
    assert restored.status_code == 200, restored.text
    assert restored.json()["record"]["data"]["attachment_ids"] == [ordinary]
    retained, = await held(fam)
    assert retained.attachment_ids == [protected] and retained.purge_after == entry.purge_after


@pytest.mark.parametrize("mime", ["audio/mpeg", "video/mp4"])
async def test_private_recovery_never_creates_a_share_only_media_item(fam, mime):
    record, files = await moment(fam)
    await remove_photo(fam, fam.h, record, files[:1])
    item, = await held(fam)
    async with fam.api.sessions() as db:
        (await db.get(BabyAttachment, UUID(files[1]))).mime_type = mime
        await db.commit()
    result = await restore_photo(fam, item, to="restricted")
    assert result.status_code == 409 and result.json()["detail"]["code"] == "stays_on_entry"
    assert (await restore_photo(fam, item)).status_code == 200


async def test_personal_photo_confirmation_loses_its_family_child(fam):
    first, second = await child_named(fam, "K"), await child_named(fam, "L")
    personal = {**fam.h, "X-Baby-Space": str(fam.personal)}
    files = [await recheck.upload(fam.api, fam.personal, "owner") for _ in range(2)]
    note = await save(fam, personal, title="Bath", child_id=first, data={"attachment_ids": files, "just_me": True})
    edited = await fam.c.patch(f"{API}/records/{note['id']}", headers=personal, json={
        "revision": note["revision"], "child_id": second, "data": {**note["data"], "attachment_ids": files[:1]}})
    assert edited.status_code == 200, edited.text
    item, = await held(fam)
    prompt = await restore_photo(fam, item, personal)
    assert prompt.status_code == 409, prompt.text
    token = prompt.json()["detail"]["confirm"]
    deleted = await fam.c.delete(f"{API}/children/{second}?revision=1", headers=fam.ho)
    assert deleted.status_code == 204, deleted.text
    for choice in [{"confirm": token}, {}]:
        refused = await restore_photo(fam, item, personal, **choice)
        assert refused.status_code == 409, refused.text
        assert refused.json()["detail"] == {"code": "restricted_only", "reason": "uncertain", "child_unavailable": True}
    remaining, = await held(fam)
    assert remaining.purge_after == item.purge_after
    recovered = await restore_photo(fam, item, personal, to="restricted")
    assert recovered.status_code == 200 and recovered.json()["record"]["child_id"] is None


@pytest.mark.parametrize("mime", ["audio/mpeg", "video/mp4"])
async def test_original_only_media_has_no_private_recovery_offer(fam, mime):
    record, files = await moment_for(fam, await child_named(fam, "K"))
    item, = await held(fam)
    async with fam.api.sessions() as db:
        (await db.get(BabyAttachment, UUID(files[1]))).mime_type = mime
        await db.commit()
    record = await edit(fam, record, child_id=None)
    prompt = (await restore_photo(fam, item)).json()["detail"]
    assert prompt["code"] == "confirm_destination" and prompt["original_only"] is True
    await delete(fam, fam.h, record)
    for choice in ({}, {"confirm": prompt["confirm"]}):
        result = await restore_photo(fam, item, **choice)
        assert result.status_code == 409 and result.json()["detail"] == {"code": "stays_on_entry"}


async def test_staged_copy_stops_if_receipt_expires_before_write(fam, monkeypatch):
    from unittest.mock import AsyncMock

    from app.domains.baby import moves

    await moment_for(fam, await child_named(fam, "K"))
    item, = await held(fam)
    read = moves.read_bytes
    write = AsyncMock()

    async def delayed_read(asset):
        payload = await read(asset)
        monkeypatch.setattr(moves, "now", lambda: now() + timedelta(hours=2))
        return payload

    monkeypatch.setattr(moves, "read_bytes", delayed_read)
    monkeypatch.setattr(moves, "put_payload", write)
    assert (await restore_photo(fam, item, to="restricted")).status_code == 409
    write.assert_not_awaited()
