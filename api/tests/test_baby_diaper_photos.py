"""#977: photos on a diaper, and a health concern the family sees. Older builds keep working unchanged."""
from uuid import uuid4

import pytest

from app.domains.baby.models import BabyAttachment, BabyMembership, BabySpaceMember
from app.models.identity import AppUser
from tests import test_baby_access as foundation
from tests import test_baby_family_records as records
from tests import test_baby_integration as shared
from tests.test_baby_family_attachments import upload  # noqa: F401 - a fixture

baby_api, family, pytestmark = foundation.baby_api, foundation.family, foundation.pytestmark
API = "/api/v1/baby"
GEN = shared.GEN


async def make_caregiver(baby_api, family, who="other"):
    async with baby_api.sessions() as db:
        (await db.get(BabySpaceMember, (family, who))).role = "caregiver"
        await db.commit()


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
    # A caregiver sees the diaper's log but never its photo, nor a parent's journal or its photo.
    await make_caregiver(baby_api, family)
    read = await c.get(f"{API}/records/{diaper['id']}", headers=theirs)
    assert read.status_code == 200 and read.json()["data"] == {"type": "dirty"}
    listed = (await c.get(f"{API}/records", headers=theirs)).json()["items"]
    assert [row["data"] for row in listed if row["id"] == diaper["id"]] == [{"type": "dirty"}]
    for photo in (diaper_photo, concern_photo):
        for suffix in ("", "/metadata"):
            assert (await c.get(f"{API}/attachments/{photo}{suffix}", headers=theirs)).status_code == 404
    assert (await c.get(f"{API}/records/{concern['id']}", headers=theirs)).status_code == 404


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


async def family_diaper_and_concern(baby_api, family, upload):  # noqa: F811
    c, mine = baby_api.client, records.headers(family)
    diaper_photo, concern_photo = await upload(), await upload()
    diaper = shared.payload("diaper", title="Diaper", body="", data={"type": "dirty", "attachment_ids": [diaper_photo]})
    concern = shared.payload("journal", title="Looks yellow", body="", data={"concern": True, "attachment_ids": [concern_photo]})
    for body in (diaper, concern):
        assert (await c.post(f"{API}/records", headers=mine, json=body)).status_code == 200
    return diaper, concern, diaper_photo, concern_photo


async def test_a_caregivers_changes_export_and_ask_carry_no_diaper_photo_or_concern(baby_api, family, upload):  # noqa: F811
    from tests import test_baby_ask_tools as ask

    c = baby_api.client
    diaper, concern, diaper_photo, concern_photo = await family_diaper_and_concern(baby_api, family, upload)
    await make_caregiver(baby_api, family)
    changes = await c.get(f"{API}/changes", headers={"X-Baby-Client": "3", "X-Test-Owner": "other"},
                          params={"cursor": "{}", "access_version": "{}", "limit": 100})
    assert changes.status_code == 200, changes.text
    found = [item for space in changes.json()["spaces"] for item in space["items"]]
    assert [item["data"] for item in found if item.get("id") == diaper["id"]] == [{"type": "dirty"}]
    assert not any(item.get("id") in {concern["id"], diaper_photo, concern_photo} for item in found)
    exported = await c.get(f"{API}/export", headers={"X-Baby-Client": "3", "X-Test-Owner": "other"})
    assert exported.status_code == 200, exported.text
    text = exported.text
    assert diaper["id"] in text and concern["id"] not in text
    assert diaper_photo not in text and concern_photo not in text
    async with baby_api.sessions() as db:
        personal = (await db.get(BabyMembership, "other")).personal_space_id
    tools = ask.make_tools("other", personal=personal, family_on=True)
    # Ask gives a caregiver no family content at all (test_baby_ask_tools), concern and diaper alike.
    for body in (concern, diaper):
        assert await ask.run(baby_api, tools, "open_entry", record_id=body["id"]) == {"error": "not_found"}


async def test_a_caregiver_cant_add_or_take_off_a_diapers_photos(baby_api, family, upload):  # noqa: F811
    c, theirs = baby_api.client, records.headers(family, "other")
    diaper, _, diaper_photo, _ = await family_diaper_and_concern(baby_api, family, upload)
    await make_caregiver(baby_api, family)
    mine_photo = await upload()
    added = shared.payload("diaper", data={"type": "wet", "attachment_ids": [mine_photo]})
    assert (await c.post(f"{API}/records", headers=theirs, json=added)).status_code == 403
    # An edit sends what it can see, or even an empty list: the parents' photo stays either way.
    for data in ({"type": "both"}, {"type": "both", "attachment_ids": []}):
        revision = (await c.get(f"{API}/records/{diaper['id']}", headers=records.headers(family)))
        edited = await c.patch(f"{API}/records/{diaper['id']}", headers=theirs,
                               json={"revision": revision.json()["revision"], "data": data})
        assert edited.status_code == 200, edited.text
        assert "attachment_ids" not in edited.json()["data"]
        parent = await c.get(f"{API}/records/{diaper['id']}", headers=records.headers(family))
        assert parent.json()["data"]["attachment_ids"] == [diaper_photo]
    async with baby_api.sessions() as db:
        assert (await db.get(BabyAttachment, diaper_photo)).state == "ready"


async def test_without_recently_deleted_a_photographed_diaper_stays_and_a_concern_goes(baby_api, family, upload):  # noqa: F811
    """Before 072 nothing can keep a diaper's photos, so it isn't deleted at all (#1241); a concern goes as before."""
    c, mine = baby_api.client, records.headers(family)
    diaper, concern, diaper_photo, concern_photo = await family_diaper_and_concern(baby_api, family, upload)
    refused = await c.delete(f"{API}/records/{diaper['id']}?revision=1", headers=mine)
    assert refused.status_code == 409 and refused.json()["detail"] == {"code": "recovery_unavailable"}
    assert (await c.delete(f"{API}/records/{concern['id']}?revision=1", headers=mine)).status_code == 204
    async with baby_api.sessions() as db:
        assert (await db.get(BabyAttachment, diaper_photo)).state == "ready"
        assert (await db.get(BabyAttachment, concern_photo)).state == "deleted"
    assert (await c.get(f"{API}/records/{diaper['id']}", headers=mine)).status_code == 200


async def test_without_recently_deleted_a_caregiver_gets_the_same_refusal_with_or_without_photos(baby_api, family, upload):  # noqa: F811
    c, theirs = baby_api.client, records.headers(family, "other")
    diaper, _, diaper_photo, _ = await family_diaper_and_concern(baby_api, family, upload)
    plain = shared.payload("diaper", data={"type": "wet"})
    assert (await c.post(f"{API}/records", headers=records.headers(family), json=plain)).status_code == 200
    await make_caregiver(baby_api, family)
    for body in (diaper, plain):
        refused = await c.delete(f"{API}/records/{body['id']}?revision=1", headers=theirs)
        assert refused.status_code == 409 and refused.json()["detail"] == {"code": "recovery_unavailable"}
    async with baby_api.sessions() as db:
        assert (await db.get(BabyAttachment, diaper_photo)).state == "ready"


async def test_a_concerns_photos_survive_an_older_builds_edit(baby_api, monkeypatch):
    c, photo = baby_api.client, await personal_upload(baby_api, monkeypatch)
    body = shared.payload("journal", title="Rash", body="Cheek", data={"concern": True, "attachment_ids": [photo]})
    assert (await c.post(f"{API}/records", headers=GEN, json=body)).status_code == 200
    # An older build sends the data it held, which for a journal entry always carried its photos.
    edited = await c.patch(f"{API}/records/{body['id']}", headers=GEN,
                           json={"revision": 1, "body": "Cheek and chin", "data": {"attachment_ids": [photo]}})
    assert edited.status_code == 200, edited.text
    assert edited.json()["data"] == {"concern": True, "attachment_ids": [photo], "provenance": "caregiver_observation"}
    async with baby_api.sessions() as db:
        assert (await db.get(BabyAttachment, photo)).state == "ready"


async def test_a_caregivers_moved_answer_carries_no_diaper_photo(baby_api, family, upload):  # noqa: F811
    c = baby_api.client
    diaper, _, diaper_photo, _ = await family_diaper_and_concern(baby_api, family, upload)
    await make_caregiver(baby_api, family)
    async with baby_api.sessions() as db:
        personal = (await db.get(BabyMembership, "other")).personal_space_id
    # Written to the wrong space, the API answers with the row as it stands: the caregiver's view of it.
    moved = await c.patch(f"{API}/records/{diaper['id']}", headers=records.headers(personal, "other", 1),
                          json={"revision": 1, "data": {"type": "wet"}})
    assert moved.status_code == 409, moved.text
    answer = moved.json()
    assert answer["code"] == "moved"
    assert answer["record"]["data"] == {"type": "dirty"}
    assert diaper_photo not in moved.text
    # A parent's own moved answer still has it.
    async with baby_api.sessions() as db:
        mine = (await db.get(BabyMembership, "owner")).personal_space_id
    parent = await c.patch(f"{API}/records/{diaper['id']}", headers=records.headers(mine, "owner", 1),
                           json={"revision": 1, "data": {"type": "wet"}})
    assert parent.status_code == 409 and parent.json()["record"]["data"]["attachment_ids"] == [diaper_photo]


async def test_a_caregivers_diaper_edit_with_no_data_object_is_refused(baby_api, family, upload):  # noqa: F811
    diaper, _, _, _ = await family_diaper_and_concern(baby_api, family, upload)
    await make_caregiver(baby_api, family)
    edited = await baby_api.client.patch(f"{API}/records/{diaper['id']}", headers=records.headers(family, "other"),
                                         json={"revision": 1, "data": None})
    assert edited.status_code == 422, edited.text
