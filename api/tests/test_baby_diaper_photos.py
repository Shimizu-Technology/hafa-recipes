"""#977: photos on a diaper, and a health concern the family sees. Older builds keep working unchanged."""
from uuid import uuid4

import pytest

from app.domains.baby.models import BabyAttachment, BabySpaceMember
from app.models.identity import AppUser
from tests import test_baby_access as foundation
from tests import test_baby_family_records as records
from tests import test_baby_integration as shared
from tests.test_baby_family_attachments import upload  # noqa: F401 - a fixture

baby_api, family, pytestmark = foundation.baby_api, foundation.family, foundation.pytestmark
API = "/api/v1/baby"
GEN = shared.GEN


async def personal_upload(baby_api, monkeypatch):
    result = await shared.quota_upload(baby_api, monkeypatch)
    assert result.status_code == 200, result.text
    return result.json()["id"]


@pytest.mark.parametrize("client", [None, "2"])
async def test_an_older_build_logs_a_diaper_exactly_as_before(baby_api, client):
    c, headers = baby_api.client, {**GEN, **({"X-Baby-Client": client} if client else {})}
    body = shared.payload("diaper", title="Diaper", body="", data={"type": "dirty", "color": "yellow"})
    first = await c.post(f"{API}/records", headers=headers, json=body)
    assert first.status_code == 200, first.text
    assert "attachment_ids" not in first.json()["data"]
    # The same save again is the same entry: what's stored hashes as it did before photos.
    replay = await c.post(f"{API}/records", headers=headers, json=body)
    assert replay.status_code == 200 and replay.json()["revision"] == 1


async def test_a_diaper_keeps_its_photos_through_an_older_builds_edit(baby_api, monkeypatch):
    c, photo = baby_api.client, await personal_upload(baby_api, monkeypatch)
    body = shared.payload("diaper", title="Diaper", body="", data={"type": "dirty", "attachment_ids": [photo]})
    saved = await c.post(f"{API}/records", headers=GEN, json=body)
    assert saved.status_code == 200, saved.text
    assert saved.json()["data"]["attachment_ids"] == [photo]
    # An older build sends the data it knows, without the photos.
    edited = await c.patch(f"{API}/records/{body['id']}", headers=GEN,
                           json={"revision": 1, "data": {"type": "both"}})
    assert edited.status_code == 200, edited.text
    assert edited.json()["data"] == {"type": "both", "attachment_ids": [photo]}
    assert (await c.get(f"{API}/attachments/{photo}/metadata")).status_code == 200
    # Someone else's account can't read it.
    assert (await c.get(f"{API}/attachments/{photo}", headers={"X-Test-Owner": "other"})).status_code == 404
    # Taking the photo off is said out loud, and the file goes with it.
    removed = await c.patch(f"{API}/records/{body['id']}", headers=GEN,
                            json={"revision": 2, "data": {"type": "both", "attachment_ids": []}})
    assert removed.status_code == 200, removed.text
    assert "attachment_ids" not in removed.json()["data"]
    async with baby_api.sessions() as db:
        assert (await db.get(BabyAttachment, photo)).state == "deleted"


async def test_a_concern_stays_a_concern_through_an_older_builds_edit(baby_api):
    c = baby_api.client
    body = shared.payload("journal", title="Looks yellow", body="Eyes and chest", data={"concern": True})
    assert (await c.post(f"{API}/records", headers=GEN, json=body)).status_code == 200
    edited = await c.patch(f"{API}/records/{body['id']}", headers=GEN,
                           json={"revision": 1, "body": "Eyes, chest and belly", "data": {}})
    assert edited.status_code == 200, edited.text
    assert edited.json()["data"]["concern"] is True
    plain = shared.payload("journal")
    assert "concern" not in (await c.post(f"{API}/records", headers=GEN, json=plain)).json()["data"]


async def test_family_photos_reach_the_other_parent_and_nobody_else(baby_api, family, upload):  # noqa: F811
    c, mine, theirs = baby_api.client, records.headers(family), records.headers(family, "other")
    async with baby_api.sessions() as db:
        db.add(AppUser(id="outsider"))
        await db.commit()
    await c.post(f"{API}/bootstrap", headers={"X-Test-Owner": "outsider"})
    outsider = {"X-Test-Owner": "outsider"}
    diaper_photo, concern_photo = await upload(), await upload()
    diaper = shared.payload("diaper", title="Diaper", body="", data={"type": "dirty", "attachment_ids": [diaper_photo]})
    concern = shared.payload("journal", title="Looks yellow", body="", data={"concern": True, "attachment_ids": [concern_photo]})
    for body in (diaper, concern):
        saved = await c.post(f"{API}/records", headers=mine, json=body)
        assert saved.status_code == 200, saved.text
        assert saved.json()["space_id"] == str(family)
    for record, photo in ((diaper, diaper_photo), (concern, concern_photo)):
        read = await c.get(f"{API}/records/{record['id']}", headers=theirs)
        assert read.status_code == 200 and read.json()["data"]["attachment_ids"] == [photo]
        assert (await c.get(f"{API}/attachments/{photo}", headers=theirs)).status_code == 200
        assert (await c.get(f"{API}/records/{record['id']}", headers=outsider)).status_code == 404
        for suffix in ("", "/metadata"):
            assert (await c.get(f"{API}/attachments/{photo}{suffix}", headers=outsider)).status_code == 404
    # A caregiver sees care, a diaper's photo with it, but never a parent's journal or its photo.
    async with baby_api.sessions() as db:
        (await db.get(BabySpaceMember, (family, "other"))).role = "caregiver"
        await db.commit()
    assert (await c.get(f"{API}/attachments/{diaper_photo}", headers=theirs)).status_code == 200
    assert (await c.get(f"{API}/records/{concern['id']}", headers=theirs)).status_code == 404
    assert (await c.get(f"{API}/attachments/{concern_photo}", headers=theirs)).status_code == 404


async def test_a_private_journal_photo_stays_private_beside_a_family(baby_api, family, monkeypatch):
    c, photo = baby_api.client, await personal_upload(baby_api, monkeypatch)
    body = shared.payload("journal", data={"attachment_ids": [photo]})
    saved = await c.post(f"{API}/records", headers=GEN, json=body)
    assert saved.status_code == 200, saved.text
    assert saved.json()["data"]["attachment_ids"] == [photo]
    theirs = records.headers(family, "other")
    assert (await c.get(f"{API}/records/{body['id']}", headers=theirs)).status_code == 404
    assert (await c.get(f"{API}/attachments/{photo}", headers=theirs)).status_code == 404


async def test_a_diaper_takes_no_more_than_twenty_photos(baby_api):
    body = shared.payload("diaper", data={"type": "wet", "attachment_ids": [str(uuid4()) for _ in range(21)]})
    assert (await baby_api.client.post(f"{API}/records", headers=GEN, json=body)).status_code == 422
