"""#988: milestone photos, custom firsts and moments, shared with the parents, and with caregivers only when a parent says."""
import pytest

from app.domains.baby.models import BabyAttachment, BabySpaceMember
from tests import test_baby_access as foundation
from tests import test_baby_family_recheck as recheck
from tests import test_baby_family_records as records
from tests import test_baby_integration as shared
from tests.test_baby_care_kinds import allow_new_kinds
from tests.test_baby_diaper_photos import make_caregiver
from tests.test_baby_family_attachments import upload  # noqa: F401 - a fixture

baby_api, family, pytestmark = foundation.baby_api, foundation.family, foundation.pytestmark
API = "/api/v1/baby"
GEN = shared.GEN


@pytest.fixture(autouse=True)
async def new_kinds(baby_api):
    await allow_new_kinds(baby_api)


async def save(c, headers, kind, title, data):
    body = shared.payload(kind, title=title, body="", data=data)
    saved = await c.post(f"{API}/records", headers=headers, json=body)
    assert saved.status_code == 200, saved.text
    return saved.json()


async def show(c, family, record, on):
    """A parent's edit that shows a record to caregivers, or takes it back, sending what the app sends."""
    current = (await c.get(f"{API}/records/{record['id']}", headers=records.headers(family))).json()
    edited = await c.patch(f"{API}/records/{record['id']}", headers=records.headers(family),
                           json={"revision": current["revision"], "data": {**current["data"], "caregivers": on}})
    assert edited.status_code == 200, edited.text
    return edited.json()


async def version(baby_api, family, who="other"):
    async with baby_api.sessions() as db:
        return (await db.get(BabySpaceMember, (family, who))).access_version


async def readable(c, headers, record_id, photo):
    """What this reader gets of a record and its photo: the record's data, or None, and whether the photo opens."""
    read = await c.get(f"{API}/records/{record_id}", headers=headers)
    opened = (await c.get(f"{API}/attachments/{photo}", headers=headers)).status_code == 200
    return (read.json()["data"] if read.status_code == 200 else None), opened


async def test_a_milestones_photos_are_the_parents_until_one_shows_caregivers(baby_api, family, upload):  # noqa: F811
    c, mine, theirs = baby_api.client, records.headers(family), records.headers(family, "other")
    photo = await upload()
    milestone = await save(c, mine, "milestone", "Smiles at people", {"milestone_id": "2m-social-1", "attachment_ids": [photo]})
    assert milestone["space_id"] == str(family) and "caregivers" not in milestone["data"]
    assert await readable(c, theirs, milestone["id"], photo) == ({"milestone_id": "2m-social-1", "attachment_ids": [photo]}, True)
    await make_caregiver(baby_api, family)
    # A caregiver reads the milestone, as before, but not its photo.
    assert await readable(c, theirs, milestone["id"], photo) == ({"milestone_id": "2m-social-1"}, False)
    before = await version(baby_api, family)
    shown = await show(c, family, milestone, True)
    assert shown["data"]["caregivers"] is True
    assert await version(baby_api, family) == before + 1
    assert await readable(c, theirs, milestone["id"], photo) == ({"milestone_id": "2m-social-1", "attachment_ids": [photo], "caregivers": True}, True)
    hidden = await show(c, family, milestone, False)
    assert "caregivers" not in hidden["data"]
    assert await version(baby_api, family) == before + 2
    assert await readable(c, theirs, milestone["id"], photo) == ({"milestone_id": "2m-social-1"}, False)


async def test_a_custom_first_keeps_its_name_and_its_photos_follow_the_caregiver_choice(baby_api, family, upload):  # noqa: F811
    c, photo = baby_api.client, await upload()
    first = await save(c, records.headers(family), "milestone", "First bath", {"attachment_ids": [photo]})
    assert first["data"] == {"milestone_id": None, "attachment_ids": [photo]}
    await make_caregiver(baby_api, family)
    # Leon's Dec 8 default: the first itself is the caregiver's to see, its photo isn't until a parent ticks the box.
    assert await readable(c, records.headers(family, "other"), first["id"], photo) == ({"milestone_id": None}, False)


async def test_a_caregiver_adds_their_own_milestone_photos_but_not_the_parents_choice(baby_api, family, upload):  # noqa: F811
    c, mine, theirs = baby_api.client, records.headers(family), records.headers(family, "other")
    parents = await upload()
    milestone = await save(c, mine, "milestone", "Rolls over", {"milestone_id": "4m-1", "attachment_ids": [parents]})
    await make_caregiver(baby_api, family)
    refused = await c.post(f"{API}/records", headers=theirs, json=shared.payload("milestone", title="First tooth", data={"caregivers": True}))
    assert refused.status_code == 403, refused.text
    # Their own photo: theirs to add, see and take off, and the parents see it too.
    own = await recheck.upload(baby_api, family, "other", records.headers(family)["X-Baby-Generation"])
    first = await save(c, theirs, "milestone", "First tooth", {"attachment_ids": [own]})
    assert first["data"]["attachment_ids"] == [own]
    assert (await c.get(f"{API}/records/{first['id']}", headers=mine)).json()["data"]["attachment_ids"] == [own]
    # On the parents' milestone they add theirs beside the parents' photo, which they still can't see or take off.
    edited = await c.patch(f"{API}/records/{milestone['id']}", headers=theirs,
                           json={"revision": 1, "data": {"milestone_id": "4m-1", "attachment_ids": [own], "caregivers": True}})
    assert edited.status_code == 200, edited.text
    assert edited.json()["data"] == {"milestone_id": "4m-1", "attachment_ids": [own]}
    parent = (await c.get(f"{API}/records/{milestone['id']}", headers=mine)).json()
    assert parent["data"] == {"milestone_id": "4m-1", "attachment_ids": [parents, own]}
    assert (await c.get(f"{API}/attachments/{parents}", headers=theirs)).status_code == 404
    # Shown, they see the parents' photo too, and their edit still can't drop it or take the choice back.
    shown = await show(c, family, milestone, True)
    edited = await c.patch(f"{API}/records/{milestone['id']}", headers=theirs,
                           json={"revision": shown["revision"], "data": {"milestone_id": "4m-1", "attachment_ids": [], "caregivers": False}})
    assert edited.status_code == 200, edited.text
    parent = (await c.get(f"{API}/records/{milestone['id']}", headers=mine)).json()
    assert parent["data"] == {"milestone_id": "4m-1", "attachment_ids": [parents], "caregivers": True}
    async with baby_api.sessions() as db:
        assert (await db.get(BabyAttachment, parents)).state == "ready"


async def test_a_moment_is_shared_with_the_parents_and_shown_to_caregivers_only_when_chosen(baby_api, family, upload):  # noqa: F811
    c, mine, theirs = baby_api.client, records.headers(family), records.headers(family, "other")
    photo = await upload()
    moment = await save(c, mine, "journal", "Laughed at the dog", {"moment": True, "attachment_ids": [photo]})
    assert moment["space_id"] == str(family)
    data, opened = await readable(c, theirs, moment["id"], photo)
    assert data["moment"] is True and opened
    await make_caregiver(baby_api, family)
    assert await readable(c, theirs, moment["id"], photo) == (None, False)
    await show(c, family, moment, True)
    data, opened = await readable(c, theirs, moment["id"], photo)
    assert data["caregivers"] is True and data["attachment_ids"] == [photo] and opened
    listed = (await c.get(f"{API}/records", headers=theirs)).json()["items"]
    assert moment["id"] in {row["id"] for row in listed}
    changes = await c.get(f"{API}/changes", headers={"X-Baby-Client": "3", "X-Test-Owner": "other"},
                          params={"cursor": "{}", "access_version": "{}", "limit": 100})
    assert moment["id"] in {item.get("id") for space in changes.json()["spaces"] for item in space["items"]}
    # Theirs to see, not to change or delete.
    current = (await c.get(f"{API}/records/{moment['id']}", headers=mine)).json()
    edited = await c.patch(f"{API}/records/{moment['id']}", headers=theirs, json={"revision": current["revision"], "title": "Mine now"})
    assert edited.status_code == 403, edited.text
    deleted = await c.delete(f"{API}/records/{moment['id']}?revision={current['revision']}", headers=theirs)
    assert deleted.status_code == 403, deleted.text
    before = await version(baby_api, family)
    await show(c, family, moment, False)
    assert await version(baby_api, family) == before + 1
    assert await readable(c, theirs, moment["id"], photo) == (None, False)


async def test_a_plain_journal_entry_and_a_concern_never_reach_a_caregiver(baby_api, family):
    c = baby_api.client
    for kind, data, said in (("journal", {"caregivers": True}, "Only a moment can be shown to caregivers"),
                             ("journal", {"concern": True, "caregivers": True}, "Only a moment can be shown to caregivers"),
                             ("journal", {"moment": True, "concern": True}, "A moment can't also be a health concern"),
                             ("question", {"moment": True}, "A doctor question can't be a moment")):
        refused = await c.post(f"{API}/records", headers=records.headers(family), json=shared.payload(kind, data=data))
        assert refused.status_code == 422 and said in refused.text, refused.text


@pytest.mark.parametrize("data", [{}, {"attachment_ids": []}])
async def test_a_moment_stays_a_moment_and_shown_through_an_older_builds_edit(baby_api, family, data):
    c, mine = baby_api.client, records.headers(family)
    moment = await save(c, mine, "journal", "First swim", {"moment": True, "caregivers": True})
    edited = await c.patch(f"{API}/records/{moment['id']}", headers=mine, json={"revision": 1, "body": "In the big pool", "data": data})
    assert edited.status_code == 200, edited.text
    assert edited.json()["data"]["moment"] is True and edited.json()["data"]["caregivers"] is True


async def test_a_plain_moment_saves_for_a_personal_account(baby_api):
    saved = await baby_api.client.post(f"{API}/records", headers=GEN, json=shared.payload("journal", title="Kicked", data={"moment": True}))
    assert saved.status_code == 200 and saved.json()["data"]["moment"] is True


def test_new_fields_leave_old_creation_hashes_alone():
    from app.domains.baby.router import PATCH_ADDITIONS
    from app.domains.baby.schemas import JournalData, MilestoneData

    # What an older build saved hashes as it did: the new fields appear only when set.
    assert MilestoneData(milestone_id="x").model_dump(mode="json") == {"milestone_id": "x", "attachment_ids": []}
    assert JournalData().model_dump(mode="json") == {"attachment_ids": [], "provenance": "caregiver_observation"}
    assert not {"moment", "caregivers"}.intersection(MilestoneData().model_dump(mode="json"))
    assert {"moment", "caregivers"} <= set(PATCH_ADDITIONS["journal"]) and "caregivers" in PATCH_ADDITIONS["milestone"]


async def test_a_build_60_milestone_edit_keeps_the_caregiver_choice_and_photos(baby_api, family, upload):  # noqa: F811
    c, mine, photo = baby_api.client, records.headers(family), await upload()
    milestone = await save(c, mine, "milestone", "Rolls over", {"milestone_id": "4m-1", "attachment_ids": [photo], "caregivers": True})
    # Build 60 sends the data it held from before the choice existed.
    edited = await c.patch(f"{API}/records/{milestone['id']}", headers=mine,
                           json={"revision": 1, "occurred_at": milestone["occurred_at"], "data": {"milestone_id": "4m-1", "attachment_ids": [photo]}})
    assert edited.status_code == 200, edited.text
    assert edited.json()["data"] == {"milestone_id": "4m-1", "attachment_ids": [photo], "caregivers": True}


async def test_a_caregiver_attaches_only_their_own_photos(baby_api, family, upload):  # noqa: F811
    c, theirs = baby_api.client, records.headers(family, "other")
    parents = await upload()
    await save(c, records.headers(family), "milestone", "Smiles", {"milestone_id": "2m-1", "attachment_ids": [parents], "caregivers": True})
    await make_caregiver(baby_api, family)
    # Even a photo they can see, the parents' on a shown milestone, can't be put on another milestone to keep it.
    refused = await c.post(f"{API}/records", headers=theirs, json=shared.payload("milestone", title="Laughs", data={"attachment_ids": [parents]}))
    assert refused.status_code == 403, refused.text


async def test_taking_back_the_choice_leaves_each_caregiver_only_their_own_photos(baby_api, family, upload):  # noqa: F811
    c, mine, theirs = baby_api.client, records.headers(family), records.headers(family, "other")
    parents = await upload()
    milestone = await save(c, mine, "milestone", "Sits up", {"milestone_id": "6m-1", "attachment_ids": [parents]})
    await make_caregiver(baby_api, family)
    own = await recheck.upload(baby_api, family, "other", records.headers(family)["X-Baby-Generation"])
    added = await c.patch(f"{API}/records/{milestone['id']}", headers=theirs,
                          json={"revision": 1, "data": {"milestone_id": "6m-1", "attachment_ids": [own]}})
    assert added.status_code == 200, added.text
    await show(c, family, milestone, True)
    assert (await c.get(f"{API}/records/{milestone['id']}", headers=theirs)).json()["data"]["attachment_ids"] == [parents, own]
    before = await version(baby_api, family)
    await show(c, family, milestone, False)
    assert await version(baby_api, family) == before + 1
    assert (await c.get(f"{API}/records/{milestone['id']}", headers=theirs)).json()["data"]["attachment_ids"] == [own]
    listed = (await c.get(f"{API}/records", headers=theirs)).json()["items"]
    assert [row["data"]["attachment_ids"] for row in listed if row["id"] == milestone["id"]] == [[own]]
    assert (await c.get(f"{API}/attachments/{own}", headers=theirs)).status_code == 200
    assert (await c.get(f"{API}/attachments/{parents}", headers=theirs)).status_code == 404


async def test_a_caregivers_search_never_matches_a_hidden_photo(baby_api, family, upload):  # noqa: F811
    c, mine, theirs = baby_api.client, records.headers(family), records.headers(family, "other")
    diaper_photo, milestone_photo = await upload(), await upload()
    await save(c, mine, "diaper", "Diaper", {"type": "dirty", "attachment_ids": [diaper_photo]})
    await save(c, mine, "milestone", "Sits up", {"milestone_id": "6m-1", "attachment_ids": [milestone_photo]})
    await make_caregiver(baby_api, family)
    for photo in (diaper_photo, milestone_photo):
        for path in ("/search", "/records"):
            found = await c.get(f"{API}{path}", headers=theirs, params={"q": photo})
            assert found.status_code == 200 and not found.json()["items"], found.text
    # A parent still finds their own.
    assert (await c.get(f"{API}/search", headers=mine, params={"q": milestone_photo})).json()["items"]


async def test_making_a_shown_moment_just_me_takes_it_from_caregivers(baby_api, family):
    import importlib

    await importlib.import_module("migrations.058_contract_baby_spaces").run_migration(
        configured=baby_api.settings, migration_engine=baby_api.engine)
    c, mine = baby_api.client, records.headers(family)
    moment = await save(c, mine, "journal", "First swim", {"moment": True, "caregivers": True})
    await make_caregiver(baby_api, family)
    async with baby_api.sessions() as db:
        from app.domains.baby.models import BabyMembership

        personal = (await db.get(BabyMembership, "owner")).personal_space_id
    before = await version(baby_api, family)
    moved = await c.post(f"{API}/records/{moment['id']}/move", headers=mine,
                         json={"space_id": str(personal), "revision": moment["revision"]})
    assert moved.status_code == 200, moved.text
    assert "caregivers" not in moved.json()["data"] and moved.json()["data"]["moment"] is True
    assert await version(baby_api, family) == before + 1



async def test_a_caregivers_own_milestone_photos_survive_an_edit_from_another_phone(baby_api, family, upload):  # noqa: F811
    c, theirs = baby_api.client, records.headers(family, "other")
    await make_caregiver(baby_api, family)
    own = await recheck.upload(baby_api, family, "other", records.headers(family)["X-Baby-Generation"])
    first = await save(c, theirs, "milestone", "First tooth", {"attachment_ids": [own]})
    # The API says which photos are hers, so her other phone, which didn't upload them, keeps them.
    read = (await c.get(f"{API}/records/{first['id']}", headers=theirs)).json()
    assert read["own_attachment_ids"] == [own] and read["data"]["attachment_ids"] == [own]
    # An edit that leaves the list out changes no photos; only a list she sends takes hers off.
    edited = await c.patch(f"{API}/records/{first['id']}", headers=theirs, json={"revision": 1, "title": "First tooth!", "data": {}})
    assert edited.status_code == 200, edited.text
    assert edited.json()["data"]["attachment_ids"] == [own]
    async with baby_api.sessions() as db:
        assert (await db.get(BabyAttachment, own)).state == "ready"
    removed = await c.patch(f"{API}/records/{first['id']}", headers=theirs, json={"revision": 2, "data": {"attachment_ids": []}})
    assert removed.status_code == 200 and "attachment_ids" not in removed.json()["data"], removed.text
    # A parent never gets the marker.
    assert "own_attachment_ids" not in (await c.get(f"{API}/records/{first['id']}", headers=records.headers(family))).json()


async def test_a_caregivers_diaper_edit_keeps_every_photo_on_it(baby_api, family, upload):  # noqa: F811
    c, mine, theirs = baby_api.client, records.headers(family), records.headers(family, "other")
    await make_caregiver(baby_api, family)
    own = await recheck.upload(baby_api, family, "other", records.headers(family)["X-Baby-Generation"])
    await save(c, theirs, "milestone", "First tooth", {"attachment_ids": [own]})
    # A parent puts the caregiver's photo, which they can open through that milestone, on a diaper too.
    diaper = await save(c, mine, "diaper", "Diaper", {"type": "dirty", "attachment_ids": [own]})
    edited = await c.patch(f"{API}/records/{diaper['id']}", headers=theirs, json={"revision": 1, "title": "Messy", "data": {"type": "dirty"}})
    assert edited.status_code == 200, edited.text
    assert (await c.get(f"{API}/records/{diaper['id']}", headers=mine)).json()["data"]["attachment_ids"] == [own]


async def test_a_moment_saved_before_the_family_goes_to_it_unless_kept_just_me(baby_api, monkeypatch, tmp_path):
    import importlib

    from app.domains.baby import storage
    from app.domains.baby.models import BabyMembership
    from tests.test_baby_moves import family_for

    monkeypatch.setattr(storage, "local_root", lambda: tmp_path)
    baby_api.settings.baby_family_enabled = True
    await importlib.import_module("migrations.058_contract_baby_spaces").run_migration(
        configured=baby_api.settings, migration_engine=baby_api.engine)
    async with baby_api.sessions() as db:
        personal = (await db.get(BabyMembership, "owner")).personal_space_id
    c, h = baby_api.client, records.headers(personal, generation=1)
    photo = await recheck.upload(baby_api, personal, "owner", 1)
    moment = await save(c, h, "journal", "Kicked", {"moment": True, "attachment_ids": [photo]})
    kept = await save(c, h, "journal", "Hiccups", {"moment": True, "just_me": True})
    diary = await save(c, h, "journal", "Tired", {})
    family = await family_for(baby_api, personal)
    fam = records.headers(family, generation=1)
    moved = (await c.get(f"{API}/records/{moment['id']}", headers=fam)).json()
    assert moved["space_id"] == str(family) and len(moved["data"]["attachment_ids"]) == 1
    for row in (kept, diary):
        assert (await c.get(f"{API}/records/{row['id']}", headers=h)).json()["space_id"] == str(personal)


async def test_a_caregiver_edit_without_a_photo_list_keeps_every_photo(baby_api, family, upload):  # noqa: F811
    c, mine, theirs = baby_api.client, records.headers(family), records.headers(family, "other")
    parents = await upload()
    milestone = await save(c, mine, "milestone", "Crawls", {"milestone_id": "9m-1", "attachment_ids": [parents]})
    await make_caregiver(baby_api, family)
    own = await recheck.upload(baby_api, family, "other", records.headers(family)["X-Baby-Generation"])
    added = await c.patch(f"{API}/records/{milestone['id']}", headers=theirs,
                          json={"revision": 1, "data": {"milestone_id": "9m-1", "attachment_ids": [own]}})
    assert added.status_code == 200, added.text
    # What a phone sends after leaving out a list it couldn't keep whole (round 4): no list, so no photo changes.
    edited = await c.patch(f"{API}/records/{milestone['id']}", headers=theirs,
                           json={"revision": 2, "title": "Crawls fast", "data": {"milestone_id": "9m-1"}})
    assert edited.status_code == 200, edited.text
    assert (await c.get(f"{API}/records/{milestone['id']}", headers=mine)).json()["data"]["attachment_ids"] == [parents, own]
    async with baby_api.sessions() as db:
        assert {(await db.get(BabyAttachment, value)).state for value in (parents, own)} == {"ready"}


async def test_a_personal_entry_is_never_shown_to_caregivers(baby_api, family):
    import importlib

    from app.domains.baby.models import BabyMembership

    await importlib.import_module("migrations.058_contract_baby_spaces").run_migration(
        configured=baby_api.settings, migration_engine=baby_api.engine)
    c = baby_api.client
    async with baby_api.sessions() as db:
        personal = (await db.get(BabyMembership, "owner")).personal_space_id
    own = records.headers(personal, generation=1)
    # A save queued for the family that lands in her own space ("Keep my version as a new entry") goes in, without it.
    kept = await c.post(f"{API}/records", headers=own, json=shared.payload("journal", title="Kicked", data={"moment": True, "caregivers": True}))
    assert kept.status_code == 200 and "caregivers" not in kept.json()["data"], kept.text
    moment = await save(c, own, "journal", "Kicked", {"moment": True})
    edited = await c.patch(f"{API}/records/{moment['id']}", headers=own, json={"revision": 1, "data": {"moment": True, "caregivers": True}})
    assert edited.status_code == 200 and "caregivers" not in edited.json()["data"], edited.text
    # Shared with the family later, it starts unshown: that's a new choice.
    async with baby_api.sessions() as db:
        from app.domains.baby.models import BabyRecord

        (await db.get(BabyRecord, moment["id"])).data = {"moment": True, "caregivers": True, "provenance": "caregiver_observation"}
        await db.commit()
    moved = await c.post(f"{API}/records/{moment['id']}/move", headers=own, json={"space_id": str(family), "revision": 2})
    assert moved.status_code == 200, moved.text
    assert "caregivers" not in moved.json()["data"]


async def test_a_parent_edit_without_a_photo_list_keeps_a_milestones_photos(baby_api, family, upload):  # noqa: F811
    c, mine = baby_api.client, records.headers(family)
    photo = await upload()
    milestone = await save(c, mine, "milestone", "Sits up", {"milestone_id": "6m-1", "attachment_ids": [photo]})
    # From a copy that didn't hold the list: no photo changes, whoever sends it.
    edited = await c.patch(f"{API}/records/{milestone['id']}", headers=mine, json={"revision": 1, "title": "Sits up alone", "data": {"milestone_id": "6m-1"}})
    assert edited.status_code == 200 and edited.json()["data"]["attachment_ids"] == [photo], edited.text
    async with baby_api.sessions() as db:
        assert (await db.get(BabyAttachment, photo)).state == "ready"
    # Taking them off sends an empty list.
    removed = await c.patch(f"{API}/records/{milestone['id']}", headers=mine, json={"revision": 2, "data": {"milestone_id": "6m-1", "attachment_ids": []}})
    assert removed.status_code == 200 and removed.json()["data"]["attachment_ids"] == [], removed.text
    async with baby_api.sessions() as db:
        assert (await db.get(BabyAttachment, photo)).state == "deleted"


async def test_a_caregivers_queued_save_with_the_whole_list_and_a_new_photo_keeps_every_photo(baby_api, family, upload):  # noqa: F811
    c, mine, theirs = baby_api.client, records.headers(family), records.headers(family, "other")
    parents = await upload()
    milestone = await save(c, mine, "milestone", "Waves", {"milestone_id": "9m-2", "attachment_ids": [parents]})
    await make_caregiver(baby_api, family)
    generation = records.headers(family)["X-Baby-Generation"]
    first, second = await recheck.upload(baby_api, family, "other", generation), await recheck.upload(baby_api, family, "other", generation)
    added = await c.patch(f"{API}/records/{milestone['id']}", headers=theirs, json={"revision": 1, "data": {"milestone_id": "9m-2", "attachment_ids": [first]}})
    assert added.status_code == 200, added.text
    # The phone queued [P, C1] before she was made a caregiver, then a new photo C2 joined it on upload.
    edited = await c.patch(f"{API}/records/{milestone['id']}", headers=theirs,
                           json={"revision": 2, "data": {"milestone_id": "9m-2", "attachment_ids": [parents, first, second]}})
    assert edited.status_code == 200, edited.text
    assert (await c.get(f"{API}/records/{milestone['id']}", headers=mine)).json()["data"]["attachment_ids"] == [parents, first, second]
    async with baby_api.sessions() as db:
        assert {(await db.get(BabyAttachment, value)).state for value in (parents, first, second)} == {"ready"}

