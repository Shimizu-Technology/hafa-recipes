"""#1242: a saved bottle feed keeps an ordered album. The parents' own, as a diaper's photos are (HIDDEN_PHOTO_KINDS)."""
import asyncio
import json
from uuid import UUID

import pytest
from sqlalchemy import select

from app.domains.baby.models import BabyAttachment, BabyRecord
from app.domains.baby.trash import BabyTrash
from tests import test_baby_family_recheck as recheck
from tests import test_baby_integration as shared

baby_api, shared_privacy_api, privacy_api, fam = recheck.baby_api, recheck.shared_privacy_api, recheck.privacy_api, recheck.fam
pytestmark = [recheck.pytestmark, pytest.mark.parametrize("baby_api", [72], indirect=True)]
API = recheck.API
BOTTLE = {"method": "bottle", "amount": 90, "unit": "ml", "contents": "breast_milk"}
STORED = {**BOTTLE, "side": None, "duration_minutes": None}


async def bottle(fam, headers=None, **data):
    body = shared.payload("feeding", title="Bottle", body="Finished it slowly", data={**BOTTLE, **data})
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
    from tests import test_baby_ask_tools as ask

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
    # Ask reads the feed as words for a parent, never its photo.
    tools = ask.make_tools("owner", personal=fam.personal, family_on=True)
    assert photo not in json.dumps(await ask.run(fam.api, tools, "open_entry", record_id=feed["id"]))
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


async def test_paused_recovery_refuses_a_caregivers_bottle_delete_alike_but_not_a_nursing_feed(fam):
    fam.api.settings.baby_shared_photo_holds_enabled = False
    photo = await recheck.upload(fam.api, fam.family)
    await fam.c.post(API + "/records", headers=fam.h, json=shared.payload("journal", data={"moment": True, "attachment_ids": [photo]}))
    pictured, plain = await bottle(fam, attachment_ids=[photo]), await bottle(fam)
    for record in (pictured, plain):
        refused = await fam.c.delete(f"{API}/records/{record['id']}?revision=1", headers=fam.hc)
        assert (refused.status_code, refused.json()["detail"]) == (409, {"code": "recovery_unavailable"})
    nursing = await bottle(fam, method="breast", side="left", amount=None, unit=None, contents=None)
    assert (await fam.c.delete(f"{API}/records/{nursing['id']}?revision=1", headers=fam.hc)).status_code == 204
    assert (await read(fam, pictured))["data"]["attachment_ids"] == [photo]
