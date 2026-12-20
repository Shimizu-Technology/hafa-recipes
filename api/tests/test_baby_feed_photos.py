"""#1242: a saved bottle feed keeps an ordered album. The parents' own, as a diaper's photos are (HIDDEN_PHOTO_KINDS)."""
import asyncio
import json
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select, text

from app.domains.baby.models import BabyAttachment, BabyRecord
from app.domains.baby.trash import BabyTrash
from tests import test_baby_family_recheck as recheck
from tests import test_baby_integration as shared

baby_api, shared_privacy_api, privacy_api, fam = recheck.baby_api, recheck.shared_privacy_api, recheck.privacy_api, recheck.fam
pytestmark = [recheck.pytestmark, pytest.mark.parametrize("baby_api", [77], indirect=True)]
API = recheck.API
BOTTLE = {"method": "bottle", "amount": 90, "unit": "ml", "contents": "breast_milk"}
STORED = {**BOTTLE, "side": None, "duration_minutes": None}


@pytest.fixture(autouse=True)
async def viewer_revisions(fam, monkeypatch):
    """At the current head migration, with #1240's caregiver revisions switched on as in production."""
    import importlib

    async with fam.api.sessions() as db:
        for ddl in importlib.import_module("migrations.077_add_baby_viewer_revisions").DDL:
            await db.execute(text(ddl))
        await db.commit()
    fam.api.settings.baby_viewer_revision_epoch = 1
    monkeypatch.setattr("app.domains.baby.viewer_revisions.get_settings", lambda: fam.api.settings)


async def child(fam, name="Sample Baby"):
    made = await fam.c.post(API + "/children", headers=fam.h, json={"name": name})
    assert made.status_code == 200, made.text
    return made.json()["id"]


async def bottle(fam, headers=None, child_id=None, **data):
    body = shared.payload("feeding", title="Bottle", body="Finished it slowly", data={**BOTTLE, **data}, child_id=child_id)
    saved = await fam.c.post(API + "/records", headers=headers or fam.h, json=body)
    assert saved.status_code == 200, saved.text
    return saved.json()


async def edit(fam, record, headers=None, **data):
    return await fam.c.patch(f"{API}/records/{record['id']}", headers=headers or fam.h,
                             json={"revision": record["revision"], "data": data})


async def read(fam, record, headers=None):
    found = await fam.c.get(f"{API}/records/{record['id']}", headers=headers or fam.h)
    assert found.status_code == 200, found.text
    return found.json()


async def trash_items(fam):
    async with fam.api.sessions() as db:
        return list(await db.scalars(select(BabyTrash).order_by(BabyTrash.deleted_at)))


async def test_a_saved_bottle_keeps_its_photos_in_order_through_edits_removal_and_restore(fam):
    feed = await bottle(fam)
    first, second = await recheck.upload(fam.api, fam.family), await recheck.upload(fam.api, fam.family, "other")
    # Each parent adds their own photo; then the other parent reorders them, and the order is what's read back.
    added = await edit(fam, feed, **BOTTLE, attachment_ids=[first])
    assert added.status_code == 200, added.text
    added = await edit(fam, added.json(), fam.ho, **BOTTLE, attachment_ids=[first, second])
    assert added.status_code == 200, added.text
    assert (await read(fam, feed))["data"]["attachment_ids"] == [first, second]
    reordered = await edit(fam, added.json(), fam.ho, **BOTTLE, attachment_ids=[second, first])
    assert reordered.status_code == 200, reordered.text
    assert (await read(fam, feed))["data"]["attachment_ids"] == [second, first]
    for photo in (first, second):
        assert (await fam.c.get(f"{API}/attachments/{photo}", headers=fam.ho)).status_code == 200
    # An older build's edit sends only the feed it knows: the photos and her note stay.
    older = await edit(fam, reordered.json(), **{**BOTTLE, "amount": 120})
    assert older.status_code == 200, older.text
    assert older.json()["data"] == {**STORED, "amount": 120, "attachment_ids": [second, first]}
    assert (older.json()["title"], older.json()["body"]) == ("Bottle", "Finished it slowly")
    # Taking one off keeps it in Recently Deleted, and nobody opens it meanwhile.
    removed = await edit(fam, older.json(), **{**BOTTLE, "amount": 120}, attachment_ids=[second])
    assert removed.status_code == 200, removed.text
    item, = await trash_items(fam)
    assert (item.kind, item.attachment_ids, str(item.record_id)) == ("file", [first], feed["id"])
    for headers in (fam.h, fam.ho):
        assert (await fam.c.get(f"{API}/attachments/{first}", headers=headers)).status_code == 404
    restored = await fam.c.post(f"{API}/trash/{item.id}/restore", headers=fam.ho, json={})
    assert restored.status_code == 200, restored.text
    back = await read(fam, feed)
    assert back["data"]["attachment_ids"] == [second, first]
    assert back["data"]["amount"] == 120 and back["body"] == "Finished it slowly"
    assert (await fam.c.get(f"{API}/attachments/{first}", headers=fam.ho)).status_code == 200


async def test_only_a_bottle_holds_photos_and_never_one_twice(fam):
    photo = await recheck.upload(fam.api, fam.family)
    nursing = shared.payload("feeding", data={"method": "breast", "side": "left", "attachment_ids": [photo]})
    assert (await fam.c.post(API + "/records", headers=fam.h, json=nursing)).status_code == 422
    twice = shared.payload("feeding", data={**BOTTLE, "attachment_ids": [photo, photo]})
    assert (await fam.c.post(API + "/records", headers=fam.h, json=twice)).status_code == 422
    # A pictured bottle can't quietly become a nursing feed and lose its photos, even from an older build.
    feed = await bottle(fam, attachment_ids=[photo])
    refused = await edit(fam, feed, method="breast", side="left")
    assert refused.status_code == 422, refused.text
    assert (await read(fam, feed))["data"]["attachment_ids"] == [photo]
    # A bottle saved without photos is stored exactly as before: a replay is the same entry.
    plain = shared.payload("feeding", data=BOTTLE)
    for _ in range(2):
        saved = await fam.c.post(API + "/records", headers=fam.h, json=plain)
        assert saved.status_code == 200 and saved.json()["revision"] == 1 and "attachment_ids" not in saved.json()["data"]


async def test_both_parents_adding_at_once_lose_nothing(fam):
    feed = await bottle(fam)
    mine, theirs = await recheck.upload(fam.api, fam.family), await recheck.upload(fam.api, fam.family, "other")
    answers = await asyncio.gather(edit(fam, feed, **BOTTLE, attachment_ids=[mine]),
                                   edit(fam, feed, fam.ho, **BOTTLE, attachment_ids=[theirs]))
    assert sorted(answer.status_code for answer in answers) == [200, 409]
    winner = next(answer.json() for answer in answers if answer.status_code == 200)
    late, sender = (theirs, fam.ho) if winner["data"]["attachment_ids"] == [mine] else (mine, fam.h)
    # The refused photo is still there to add again, and the same request sent twice changes nothing.
    async with fam.api.sessions() as db:
        assert (await db.get(BabyAttachment, UUID(late))).state == "ready"
    stale = await edit(fam, feed, sender, **BOTTLE, attachment_ids=[late])
    assert stale.status_code == 409
    both = await edit(fam, winner, sender, **BOTTLE, attachment_ids=[*winner["data"]["attachment_ids"], late])
    assert both.status_code == 200, both.text
    replay = await edit(fam, winner, sender, **BOTTLE, attachment_ids=[*winner["data"]["attachment_ids"], late])
    assert replay.status_code == 409
    assert (await read(fam, feed, fam.ho))["data"]["attachment_ids"] == [*winner["data"]["attachment_ids"], late]
    assert await trash_items(fam) == []


async def test_a_caregiver_never_reaches_a_bottles_photos(fam):
    photo = await recheck.upload(fam.api, fam.family)
    feed = await bottle(fam, attachment_ids=[photo])
    reader = {**fam.hc, "X-Baby-Client": "3"}
    assert (await read(fam, feed, reader))["data"] == STORED
    listed = (await fam.c.get(API + "/records", headers=reader, params={"kind": "feeding"})).json()["items"]
    assert [row["data"] for row in listed if row["id"] == feed["id"]] == [STORED]
    files = (await fam.c.get(API + "/records", headers=reader, params={"files": "true"})).json()["items"]
    assert feed["id"] not in {row["id"] for row in files}
    for suffix in ("", "/metadata", "?size=thumb"):
        assert (await fam.c.get(f"{API}/attachments/{photo}{suffix}", headers=reader)).status_code == 404
    for path in ("/changes", "/export"):
        answer = await fam.c.get(API + path, headers=reader)
        assert answer.status_code == 200 and photo not in answer.text
    assert not (await fam.c.get(API + "/search", headers=reader, params={"q": photo})).json()["items"]
    # A caregiver can't add one, and an edit sending what they see (or nothing) keeps the parents' photo.
    theirs = await recheck.upload(fam.api, fam.family, "caregiver")
    added = await fam.c.post(API + "/records", headers=fam.hc, json=shared.payload(
        "feeding", data={**BOTTLE, "attachment_ids": [theirs]}))
    assert added.status_code == 403 and added.json()["detail"] == "Only a parent can add photos to a feed"
    seen = await read(fam, feed, reader)
    edited = await edit(fam, seen, fam.hc, **{**BOTTLE, "amount": 100}, attachment_ids=[])
    assert edited.status_code == 200 and "attachment_ids" not in edited.json()["data"]
    assert (await read(fam, feed))["data"]["attachment_ids"] == [photo]
    # Deleting it keeps the photo for the parents only, whoever deletes.
    fam.api.settings.baby_shared_photo_holds_enabled = True
    current = await read(fam, feed)
    gone = await fam.c.delete(f"{API}/records/{feed['id']}?revision={current['revision']}", headers=fam.hc)
    assert gone.status_code == 204, gone.text
    item, = await trash_items(fam)
    assert (item.attachment_ids, item.snapshot["parents"]) == ([photo], True)
    assert (await fam.c.get(API + "/trash", headers=reader)).json()["items"] == []
    assert (await fam.c.get(f"{API}/trash/{item.id}/files/{photo}", headers=reader)).status_code == 404
    async with fam.api.sessions() as db:
        assert (await db.get(BabyRecord, UUID(feed["id"]))).deleted_at is not None


async def test_ask_reads_a_babys_bottle_without_its_photos(fam):
    from app.domains.baby.chat import excerpt_for
    from tests import test_baby_ask_care as care
    from tests import test_baby_ask_tools as ask

    baby = await child(fam)
    photo = await recheck.upload(fam.api, fam.family)
    feed = await bottle(fam, child_id=baby, attachment_ids=[photo])
    tools = care.chosen(ask.make_tools("owner", personal=fam.personal, family_on=True), baby, fam.personal)
    opened = await ask.run(fam.api, tools, "open_entry", record_id=feed["id"])
    # The feed itself is read: what she drank is there, and its photo never is (v1 and v2 read the same excerpt).
    assert "Finished it slowly" in json.dumps(opened) and photo not in json.dumps(opened)
    async with fam.api.sessions() as db:
        assert photo not in excerpt_for(await db.get(BabyRecord, UUID(feed["id"])), ["bottle"])


async def test_a_caregiver_never_changes_a_bottle_to_another_feed_whatever_its_photos(fam):
    photo = await recheck.upload(fam.api, fam.family)
    pictured, plain = await bottle(fam, attachment_ids=[photo]), await bottle(fam)
    nursing = {"method": "breast", "side": "left", "amount": None, "unit": None, "contents": None}
    answers = []
    for record in (pictured, plain):
        seen = await read(fam, record, {**fam.hc, "X-Baby-Client": "3"})
        answer = await edit(fam, seen, fam.hc, **nursing)
        answers.append((answer.status_code, answer.json()["detail"]))
    # The same answer for both, so it never says which bottle the parents pictured.
    assert answers == [(403, "Only a parent can change a bottle to another feed")] * 2
    assert (await read(fam, pictured))["data"]["attachment_ids"] == [photo]
    # A caregiver still edits a bottle's amount, and a parent still turns a plain bottle into a nursing feed.
    seen = await read(fam, plain, {**fam.hc, "X-Baby-Client": "3"})
    assert (await edit(fam, seen, fam.hc, **{**BOTTLE, "amount": 60})).status_code == 200
    changed = await edit(fam, await read(fam, plain), **nursing)
    assert changed.status_code == 200 and changed.json()["data"]["method"] == "breast"


async def test_a_removed_photo_never_goes_back_onto_a_feed_that_is_no_longer_a_bottle(fam):
    photo = await recheck.upload(fam.api, fam.family)
    feed = await bottle(fam, attachment_ids=[photo])
    removed = await edit(fam, feed, **BOTTLE, attachment_ids=[])
    assert removed.status_code == 200, removed.text
    nursing = await edit(fam, removed.json(), method="breast", side="left")
    assert nursing.status_code == 200, nursing.text
    item, = await trash_items(fam)
    refused = await fam.c.post(f"{API}/trash/{item.id}/restore", headers=fam.h, json={})
    assert refused.status_code == 409, refused.text
    assert refused.json()["detail"] == {"code": "restricted_only", "reason": "moved", "not_bottle": True}
    # The feed is still a valid nursing feed that saves, and the photo comes back privately instead.
    after = await read(fam, feed)
    assert "attachment_ids" not in after["data"]
    assert (await edit(fam, after, method="breast", side="right")).status_code == 200
    private = await fam.c.post(f"{API}/trash/{item.id}/restore-choice", headers=fam.h, json={"to": "restricted"})
    assert private.status_code == 200, private.text
    async with fam.api.sessions() as db:
        recovered = (await db.scalars(select(BabyRecord).where(BabyRecord.kind == "journal"))).all()
    assert [row.data["private_recovery"] for row in recovered] == [True] and len(recovered[0].data["attachment_ids"]) == 1


async def test_a_bottles_photo_never_goes_on_today_even_if_a_moment_also_holds_it(fam):
    baby = await child(fam)
    photo = await recheck.upload(fam.api, fam.family)
    moment = await fam.c.post(API + "/records", headers=fam.h, json=shared.payload(
        "journal", title="Walk", child_id=baby, data={"moment": True, "attachment_ids": [photo]}))
    assert moment.status_code == 200, moment.text
    other = await recheck.upload(fam.api, fam.family)
    await fam.c.post(API + "/records", headers=fam.h, json=shared.payload(
        "journal", title="Park", child_id=baby, data={"moment": True, "attachment_ids": [other]}))
    await bottle(fam, child_id=baby, attachment_ids=[photo])
    refused = await fam.c.post(f"{API}/children/{baby}/today-photos", headers=fam.h, json={"add": [photo]})
    assert refused.status_code == 422, refused.text
    added = await fam.c.post(f"{API}/children/{baby}/today-photos", headers=fam.h, json={"add": [other]})
    assert added.status_code == 200 and added.json()["today_photos"] == [other], added.text


async def test_cover_proof_uses_live_feeds_outside_the_childs_gallery(fam):
    fam.api.settings.baby_shared_photo_holds_enabled = True
    baby, sibling = await child(fam), await child(fam, "Sibling")
    sibling_photo, unassigned_photo, clean = [await recheck.upload(fam.api, fam.family) for _ in range(3)]
    feeds = [await bottle(fam, child_id=child_id, attachment_ids=[photo])
             for child_id, photo in [(sibling, sibling_photo), (None, unassigned_photo)]]
    photos = [sibling_photo, unassigned_photo, clean]
    saved = await fam.c.post(API + "/records", headers=fam.h, json=shared.payload(
        "journal", title="Walk", child_id=baby,
        data={"moment": True, "caregivers": True, "attachment_ids": photos}))
    assert saved.status_code == 200, saved.text
    params = {"files": "true", "child_id": baby, "limit": 1}
    gallery = await fam.c.get(API + "/records", headers=fam.h, params=params)
    assert "cover_attachment_ids" not in gallery.json()

    params["cover"] = "true"
    parent = await fam.c.get(API + "/records", headers=fam.ho, params=params)
    assert parent.status_code == 200, parent.text
    page = parent.json()
    assert [row["id"] for row in page["items"]] == [saved.json()["id"]]
    assert page["items"][0]["data"]["attachment_ids"] == photos
    assert page["cover_attachment_ids"] == [clean]

    caregiver = await fam.c.get(API + "/records", headers=fam.hc, params=params)
    assert caregiver.status_code == 200, caregiver.text
    assert caregiver.json()["items"][0]["data"]["attachment_ids"] == photos
    assert "cover_attachment_ids" not in caregiver.json()

    feed = feeds[0]
    gone = await fam.c.delete(f"{API}/records/{feed['id']}?revision={feed['revision']}", headers=fam.h)
    assert gone.status_code == 204, gone.text
    after = await fam.c.get(API + "/records", headers=fam.h, params=params)
    assert set(after.json()["cover_attachment_ids"]) == {sibling_photo, clean}


async def test_another_family_or_no_sign_in_never_opens_a_bottles_photo(fam):
    photo = await recheck.upload(fam.api, fam.family)
    await bottle(fam, attachment_ids=[photo])
    async with fam.api.sessions() as db:
        db.add(recheck.AppUser(id="stranger"))
        await db.commit()
    assert (await fam.c.post(API + "/bootstrap", headers={"X-Test-Owner": "stranger"})).status_code == 200
    stranger = {"X-Test-Owner": "stranger", "X-Baby-Client": "3", "X-Baby-Generation": "1"}
    for suffix in ("", "/metadata", "?size=thumb"):
        assert (await fam.c.get(f"{API}/attachments/{photo}{suffix}", headers=stranger)).status_code == 404
        # Their own space named with the family's id is refused too.
        assert (await fam.c.get(f"{API}/attachments/{photo}{suffix}",
                                headers={**stranger, "X-Baby-Space": str(fam.family)})).status_code in (403, 404)
    # And with no sign-in at all, nobody is asked for the photo.
    from app.auth import get_current_user

    app = fam.c._transport.app
    identity = app.dependency_overrides.pop(get_current_user)
    try:
        for suffix in ("", "/metadata", "?size=thumb"):
            assert (await fam.c.get(f"{API}/attachments/{photo}{suffix}", headers=fam.h)).status_code == 401
    finally:
        app.dependency_overrides[get_current_user] = identity


async def caregiver_page(fam, params=None):
    """The caregiver's /changes page for the family, and what to send to read only what changed after it."""
    pages = (await fam.c.get(API + "/changes", headers=fam.hc, params=params)).json()["spaces"]
    page = next(p for p in pages if p["id"] == str(fam.family))
    return page, {field: json.dumps({p["id"]: p[field] for p in pages}) for field in ("cursor", "access_version")}


@pytest.mark.parametrize("holds", [False, True])
async def test_a_caregiver_deletes_any_bottle_alike_and_the_parents_keep_its_photos(fam, holds):
    fam.api.settings.baby_shared_photo_holds_enabled = holds
    lone, also, other = (await recheck.upload(fam.api, fam.family), await recheck.upload(fam.api, fam.family),
                         await recheck.upload(fam.api, fam.family))
    moment = await fam.c.post(API + "/records", headers=fam.h, json=shared.payload(
        "journal", data={"moment": True, "attachment_ids": [also]}))
    assert moment.status_code == 200, moment.text
    plain, pictured, linked = await bottle(fam), await bottle(fam, attachment_ids=[lone]), await bottle(fam, attachment_ids=[also])
    mixed = await bottle(fam, attachment_ids=[other, also])
    before, since = await caregiver_page(fam)
    # A quick log undone, a bottle the parents pictured, one whose photo is also a moment's, and one with both: all alike.
    for record in (plain, pictured, linked, mixed):
        gone = await fam.c.delete(f"{API}/records/{record['id']}?revision=1", headers=fam.hc)
        assert gone.status_code == 204, gone.text
    # The caregiver's sync reads four deleted bottles, nothing more: no reset, and no sign of a photo.
    after, _ = await caregiver_page(fam, since)
    assert (after["reset"], after["access_version"]) == (False, before["access_version"])
    assert sorted(item["id"] for item in after["items"]) == sorted(row["id"] for row in (plain, pictured, linked, mixed))
    assert all(photo not in json.dumps(after) for photo in (lone, also, other))
    kept = {tuple(item.attachment_ids): item for item in await trash_items(fam)}
    # The lone photos are the parents' in Recently Deleted; the shared one stays on its moment either way.
    assert kept[(lone,)].snapshot["parents"] is True and kept[(other,)].snapshot["parents"] is True
    assert (await fam.c.get(f"{API}/records/{moment.json()['id']}", headers=fam.h)).json()["data"]["attachment_ids"] == [also]
    assert (await fam.c.get(f"{API}/attachments/{also}", headers=fam.ho)).status_code == 200
    assert (await fam.c.get(API + "/trash", headers={**fam.hc, "X-Baby-Client": "3"})).json()["items"] == []
    nursing = await bottle(fam, method="breast", side="left", amount=None, unit=None, contents=None)
    assert (await fam.c.delete(f"{API}/records/{nursing['id']}?revision=1", headers=fam.hc)).status_code == 204


@pytest.mark.parametrize("holds", [False, True])
async def test_without_viewer_revisions_a_caregiver_gets_one_answer_for_every_bottle(fam, holds):
    """The 077 rollback toggle: with no per-caregiver revisions, a pictured bottle's delete would reset only their sync."""
    fam.api.settings.baby_shared_photo_holds_enabled = holds
    fam.api.settings.baby_viewer_revision_epoch = 0
    photo = await recheck.upload(fam.api, fam.family)
    plain, pictured = await bottle(fam), await bottle(fam, attachment_ids=[photo])
    before, since = await caregiver_page(fam)
    answers = []
    for record in (plain, pictured):
        result = await fam.c.delete(f"{API}/records/{record['id']}?revision=1", headers=fam.hc)
        answers.append((result.status_code, result.json()))
    assert answers == [(409, {"detail": {"code": "recovery_unavailable"}})] * 2
    after, _ = await caregiver_page(fam, since)
    assert (after["reset"], after["access_version"], after["items"]) == (False, before["access_version"], [])
    assert await trash_items(fam) == []
    # A nursing feed holds no photos, and a parent still deletes a bottle as before.
    nursing = await bottle(fam, method="breast", side="left", amount=None, unit=None, contents=None)
    assert (await fam.c.delete(f"{API}/records/{nursing['id']}?revision=1", headers=fam.hc)).status_code == 204
    assert (await fam.c.delete(f"{API}/records/{pictured['id']}?revision=1", headers=fam.h)).status_code == 204


@pytest.mark.parametrize("holds", [False, True])
async def test_a_bottle_photo_only_an_import_still_uses_is_kept_for_the_parents(fam, holds):
    from app.domains.baby.models import BabyImport

    fam.api.settings.baby_shared_photo_holds_enabled = holds
    photo = await recheck.upload(fam.api, fam.family)
    async with fam.api.sessions() as db:
        db.add(BabyImport(app_user_id="owner", space_id=fam.family, generation=1, consent_epoch=1, creation_hash="b" * 64,
                          request={"attachment_ids": [photo]}, record_id=uuid4(), status="queued"))
        await db.commit()
    pictured = await bottle(fam, attachment_ids=[photo])
    gone = await fam.c.delete(f"{API}/records/{pictured['id']}?revision=1", headers=fam.hc)
    assert gone.status_code == 204, gone.text
    # The import still reads it, and the parents can put it back, so nothing erases it as unused once the import ends.
    item, = await trash_items(fam)
    assert (item.attachment_ids, item.snapshot["parents"], item.snapshot["shared"]) == ([photo], True, [photo])
    assert item.cleanup_job_id is None
    async with fam.api.sessions() as db:
        assert (await db.get(BabyAttachment, UUID(photo))).state == "ready"
