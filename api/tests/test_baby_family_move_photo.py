"""Moving an entry with a photo the other parent supplied."""
from app.domains.baby.models import BabyAttachment, BabyRecord, BabySpace, BabySpaceMember
from tests import test_baby_family_recheck as recheck
from tests import test_baby_integration as shared

baby_api, shared_privacy_api, privacy_api, fam, pytestmark = (recheck.baby_api, recheck.shared_privacy_api,
    recheck.privacy_api, recheck.fam, recheck.pytestmark)
API = recheck.API


async def test_just_me_works_when_the_other_parent_supplied_the_photo(fam):
    post = await fam.c.post(API + "/records", headers=fam.h, json=shared.payload("source"))
    assert post.status_code == 200, post.text
    photo = await recheck.upload(fam.api, fam.family, "other")
    added = await fam.c.patch(f"{API}/records/{post.json()['id']}", headers=fam.ho,
        json={"revision": 1, "data": {**post.json()["data"], "attachment_ids": [photo]}})
    assert added.status_code == 200, added.text
    moved = await fam.c.post(f"{API}/records/{post.json()['id']}/move", headers=fam.h, json={"space_id": str(fam.personal), "revision": 2})
    assert moved.status_code == 200, moved.text
    assert moved.json()["space_id"] == str(fam.personal)
    assert moved.json()["data"]["attachment_ids"] == [photo]
    async with fam.api.sessions() as db:
        assert (await db.get(BabyAttachment, photo)).space_id == fam.personal
        assert (await db.get(BabyRecord, post.json()["id"])).space_id == fam.personal
    opened = await fam.c.get(f"{API}/attachments/{photo}/metadata", headers=fam.h)
    assert opened.status_code == 200, opened.text
    assert (await fam.c.get(f"{API}/attachments/{photo}/metadata", headers=fam.ho)).status_code == 404


async def test_each_move_of_a_photo_entry_to_just_me_tells_the_other_parent_to_read_again(fam):
    """#1019: a move keeps the entry's id, so the other parent's phone can't tell a second move to Just me from one it read past."""
    async def version():
        async with fam.api.sessions() as db:
            return (await db.get(BabySpaceMember, (fam.family, "other"))).access_version

    photo = await recheck.upload(fam.api, fam.family)
    post = await fam.c.post(API + "/records", headers=fam.h, json=shared.payload(
        "journal", title="First bath", data={"moment": True, "attachment_ids": [photo]}))
    assert post.status_code == 200, post.text
    identifier, own, revision = post.json()["id"], {**fam.h, "X-Baby-Space": str(fam.personal)}, 1
    for _ in range(2):
        before = await version()
        out = await fam.c.post(f"{API}/records/{identifier}/move", headers=fam.h, json={"space_id": str(fam.personal), "revision": revision})
        assert out.status_code == 200, out.text
        assert await version() == before + 1
        back = await fam.c.post(f"{API}/records/{identifier}/move", headers=own, json={"space_id": str(fam.family), "revision": out.json()["revision"]})
        assert back.status_code == 200 and back.json()["id"] == identifier, back.text
        assert back.json()["data"]["attachment_ids"] == [photo]
        revision = back.json()["revision"]
    # An entry with no photos moves without one.
    plain = await fam.c.post(API + "/records", headers=fam.h, json=shared.payload("journal", title="Slept", data={"moment": True}))
    before = await version()
    out = await fam.c.post(f"{API}/records/{plain.json()['id']}/move", headers=fam.h, json={"space_id": str(fam.personal), "revision": 1})
    assert out.status_code == 200, out.text
    assert await version() == before


async def test_a_move_that_fails_validation_leaves_nothing_moved(fam):
    other_space_event = await fam.c.post(API + "/records", headers=fam.h, json=shared.payload("source"))
    assert other_space_event.status_code == 200, other_space_event.text
    identifier = other_space_event.json()["id"]
    async with fam.api.sessions() as db:
        row = await db.get(BabyRecord, identifier)
        row.child_id = None
        row.data = {**row.data, "attachment_ids": ["00000000-0000-4000-8000-000000000000"]}
        await db.commit()
    moved = await fam.c.post(f"{API}/records/{identifier}/move", headers=fam.h, json={"space_id": str(fam.personal), "revision": 1})
    assert moved.status_code >= 400
    async with fam.api.sessions() as db:
        assert (await db.get(BabyRecord, identifier)).space_id == fam.family
        assert (await db.get(BabySpace, fam.family)) is not None
