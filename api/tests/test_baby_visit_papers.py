"""#987: papers and photos on a checkup. Both parents see them, a caregiver never does, and older builds keep them."""
from uuid import uuid4

import pytest

from app.domains.baby.models import BabyAttachment, BabyMembership, BabySpace, BabySpaceMember
from app.models.identity import AppUser
from tests import test_baby_access as foundation
from tests import test_baby_family_records as records
from tests import test_baby_integration as shared
from tests.test_baby_diaper_photos import make_caregiver
from tests.test_baby_family_attachments import upload  # noqa: F401 - a fixture
from tests.test_baby_parents_visit import baby

baby_api, family, pytestmark = foundation.baby_api, foundation.family, foundation.pytestmark
API = "/api/v1/baby"


@pytest.fixture(autouse=True)
def events_on(baby_api):
    baby_api.settings.baby_new_kinds_enabled = True


def visit(papers, **data):
    return shared.payload("event", title="2 month checkup", body="", data={
        "category": "appointment", "timezone": "Pacific/Guam", "attachment_ids": papers, **data})


async def family_visit(baby_api, family, upload):  # noqa: F811
    paper = await upload()
    body = visit([paper])
    saved = await baby_api.client.post(f"{API}/records", headers=records.headers(family), json=body)
    assert saved.status_code == 200, saved.text
    assert saved.json()["data"]["attachment_ids"] == [paper]
    return body, paper


async def test_a_visits_papers_reach_the_other_parent_and_nobody_else(baby_api, family, upload):  # noqa: F811
    c = baby_api.client
    body, paper = await family_visit(baby_api, family, upload)
    theirs = records.headers(family, "other")
    read = await c.get(f"{API}/records/{body['id']}", headers=theirs)
    assert read.status_code == 200 and read.json()["data"]["attachment_ids"] == [paper]
    assert (await c.get(f"{API}/attachments/{paper}", headers=theirs)).status_code == 200
    async with baby_api.sessions() as db:
        db.add(AppUser(id="outsider"))
        await db.commit()
    await c.post(f"{API}/bootstrap", headers={"X-Test-Owner": "outsider"})
    for suffix in ("", "/metadata"):
        assert (await c.get(f"{API}/attachments/{paper}{suffix}", headers={"X-Test-Owner": "outsider"})).status_code == 404


async def test_a_visit_keeps_its_papers_through_an_older_builds_edit(baby_api, family, upload):  # noqa: F811
    c, mine = baby_api.client, records.headers(family)
    body, paper = await family_visit(baby_api, family, upload)
    # Every stored event has carried attachment_ids, so an older build's edit sends back the data it holds, papers included.
    held = (await c.get(f"{API}/records/{body['id']}", headers=mine)).json()
    edited = await c.patch(f"{API}/records/{body['id']}", headers=mine, json={"revision": 1, "data": {**held["data"], "location": "Clinic"}})
    assert edited.status_code == 200, edited.text
    assert edited.json()["data"]["attachment_ids"] == [paper]
    # A copy from before the paper was added is stale, and refused rather than taking the paper off.
    stale = await c.patch(f"{API}/records/{body['id']}", headers=mine, json={"revision": 1, "data": {**held["data"], "attachment_ids": []}})
    assert stale.status_code == 409, stale.text
    assert (await c.get(f"{API}/records/{body['id']}", headers=mine)).json()["data"]["attachment_ids"] == [paper]
    # Taking the last one off is said out loud, and the file goes with it.
    removed = await c.patch(f"{API}/records/{body['id']}", headers=mine, json={"revision": 2, "data": {**held["data"], "attachment_ids": []}})
    assert removed.status_code == 200, removed.text
    assert removed.json()["data"]["attachment_ids"] == []
    async with baby_api.sessions() as db:
        assert (await db.get(BabyAttachment, paper)).state == "deleted"


async def test_a_caregiver_never_sees_adds_or_takes_off_a_visits_papers(baby_api, family, upload):  # noqa: F811
    c, theirs = baby_api.client, records.headers(family, "other")
    # A baby's checkup: a parent's own visit is theirs alone to change (test_baby_parents_visit).
    paper = await upload()
    body = {**visit([paper]), "child_id": await baby(c, family)}
    assert (await c.post(f"{API}/records", headers=records.headers(family), json=body)).status_code == 200
    await make_caregiver(baby_api, family)
    read = await c.get(f"{API}/records/{body['id']}", headers=theirs)
    assert read.status_code == 200 and "attachment_ids" not in read.json()["data"]
    listed = (await c.get(f"{API}/records", headers=theirs)).json()["items"]
    assert all("attachment_ids" not in row["data"] for row in listed if row["id"] == body["id"])
    for suffix in ("", "/metadata"):
        assert (await c.get(f"{API}/attachments/{paper}{suffix}", headers=theirs)).status_code == 404
    another = await upload()
    for category in ("appointment", "other"):
        added = await c.post(f"{API}/records", headers=theirs, json=visit([another], category=category))
        assert added.status_code == 403 and added.json()["detail"] == "Only a parent can add papers to a visit"
    for data in ({"category": "appointment", "timezone": "Pacific/Guam", "location": "Clinic"},
                 {"category": "appointment", "timezone": "Pacific/Guam", "attachment_ids": []}):
        revision = (await c.get(f"{API}/records/{body['id']}", headers=records.headers(family))).json()["revision"]
        edited = await c.patch(f"{API}/records/{body['id']}", headers=theirs, json={"revision": revision, "data": data})
        assert edited.status_code == 200, edited.text
        assert "attachment_ids" not in edited.json()["data"]
        parent = await c.get(f"{API}/records/{body['id']}", headers=records.headers(family))
        assert parent.json()["data"]["attachment_ids"] == [paper]
    async with baby_api.sessions() as db:
        assert (await db.get(BabyAttachment, paper)).state == "ready"



@pytest.mark.parametrize("baby_api", [72], indirect=True)
async def test_a_shot_given_at_the_visit_is_linked_to_it_and_survives_an_older_builds_edit(baby_api, family, upload):  # noqa: F811
    c, mine = baby_api.client, records.headers(family)
    event, _ = await family_visit(baby_api, family, upload)
    shot = shared.payload("custom", title="DTaP", body="", data={"label": "Shot", "event_id": event["id"]})
    saved = await c.post(f"{API}/records", headers=mine, json=shot)
    assert saved.status_code == 200, saved.text
    assert saved.json()["data"]["event_id"] == event["id"]
    on_visit = await c.get(f"{API}/records", headers=records.headers(family, "other"), params={"event_id": event["id"]})
    assert [row["id"] for row in on_visit.json()["items"]] == [shot["id"]]
    # An older build edits the shot with the data it knows; it stays on the visit.
    edited = await c.patch(f"{API}/records/{shot['id']}", headers=mine, json={"revision": 1, "title": "DTaP #1", "data": {"label": "Shot"}})
    assert edited.status_code == 200, edited.text
    assert edited.json()["data"]["event_id"] == event["id"]
    corrected = await c.patch(f"{API}/records/{shot['id']}", headers=mine,
                              json={"revision": 2, "occurred_at": "2027-03-09T20:00:00Z"})
    assert corrected.status_code == 200 and corrected.json()["data"]["visit_time_edited"] is True
    # Deleting the visit lets the shot go free; the shot itself stays.
    assert (await c.delete(f"{API}/records/{event['id']}?revision=1", headers=mine)).status_code == 204
    kept = await c.get(f"{API}/records/{shot['id']}", headers=mine)
    assert kept.status_code == 200 and kept.json()["title"] == "DTaP #1" and "event_id" not in kept.json()["data"]


async def test_a_shot_cant_sit_on_another_babys_visit_or_a_non_event(baby_api, family):
    c, mine = baby_api.client, records.headers(family)
    babies = []
    for name in ("Mia", "Leo"):
        child = {"id": str(shared.uuid4()), "name": name}
        assert (await c.post(f"{API}/children", headers=mine, json=child)).status_code == 200
        babies.append(child["id"])
    event = {**visit([]), "child_id": babies[0]}
    assert (await c.post(f"{API}/records", headers=mine, json=event)).status_code == 200
    other = shared.payload("custom", title="DTaP", child_id=babies[1], data={"label": "Shot", "event_id": event["id"]})
    refused = await c.post(f"{API}/records", headers=mine, json=other)
    assert refused.status_code == 422 and refused.json()["detail"] == "Choose a visit for the same baby"
    note = shared.payload("journal")
    assert (await c.post(f"{API}/records", headers=mine, json=note)).status_code == 200
    stray = shared.payload("custom", title="DTaP", data={"label": "Shot", "event_id": note["id"]})
    refused = await c.post(f"{API}/records", headers=mine, json=stray)
    assert refused.status_code == 422 and refused.json()["detail"] == "Choose an event from your calendar"
    # The same baby's shot, or one for no baby, fits.
    for child_id in (babies[0], None):
        fits = shared.payload("custom", title="DTaP", child_id=child_id, data={"label": "Shot", "event_id": event["id"]})
        assert (await c.post(f"{API}/records", headers=mine, json=fits)).status_code == 200


async def test_a_shot_cant_link_to_a_visit_in_another_space(baby_api, family):
    c, mine = baby_api.client, records.headers(family)
    event = visit([])
    assert (await c.post(f"{API}/records", headers=mine, json=event)).status_code == 200
    async with baby_api.sessions() as db:
        personal = (await db.get(BabyMembership, "owner")).personal_space_id
        second = BabySpace(id=uuid4(), kind="family", generation=7, created_by="owner")
        db.add(second)
        await db.flush()
        db.add(BabySpaceMember(space_id=second.id, app_user_id="owner", role="parent"))
        await db.commit()
    # Her personal space, and another family she's in, can't hold a shot on this family's visit.
    for headers in (records.headers(personal, "owner", 1), records.headers(second.id)):
        shot = shared.payload("custom", title="DTaP", data={"label": "Shot", "event_id": event["id"]})
        refused = await c.post(f"{API}/records", headers=headers, json=shot)
        assert refused.status_code == 422, refused.text
        assert refused.json()["detail"] == "Related items must be in the same Baby space"


async def test_nobody_outside_the_family_can_put_its_paper_on_their_visit(baby_api, family, upload):  # noqa: F811
    c = baby_api.client
    _, paper = await family_visit(baby_api, family, upload)
    async with baby_api.sessions() as db:
        db.add(AppUser(id="outsider"))
        await db.commit()
    await c.post(f"{API}/bootstrap", headers={"X-Test-Owner": "outsider"})
    async with baby_api.sessions() as db:
        personal = await db.get(BabySpace, (await db.get(BabyMembership, "outsider")).personal_space_id)
    # Their own visit, in their own space, still can't hold a file they were never given.
    taken = await c.post(f"{API}/records", headers=records.headers(personal.id, "outsider", personal.generation), json=visit([paper]))
    assert taken.status_code == 404, taken.text
    async with baby_api.sessions() as db:
        assert (await db.get(BabyAttachment, paper)).state == "ready"


async def test_a_caregiver_cant_put_papers_on_a_visit_by_splitting_its_series(baby_api, family, upload):  # noqa: F811
    c = baby_api.client
    body = {**visit([], recurrence={"frequency": "daily"}), "child_id": await baby(c, family)}
    assert (await c.post(f"{API}/records", headers=records.headers(family), json=body)).status_code == 200
    paper = await upload()
    await make_caregiver(baby_api, family)
    replacement = {**body, "id": str(uuid4()), "occurred_at": "2026-10-21T12:00:00+10:00",
                   "data": {**body["data"], "attachment_ids": [paper]}}
    split = {"revision": 1, "from_start": replacement["occurred_at"], "event": replacement}
    refused = await c.post(f"{API}/events/{body['id']}/split", headers=records.headers(family, "other"), json=split)
    assert refused.status_code == 403 and refused.json()["detail"] == "Only a parent can add papers to a visit"
    assert (await c.get(f"{API}/records/{replacement['id']}", headers=records.headers(family))).status_code == 404
    # Without papers the caregiver's split goes through as before.
    split["event"] = {**replacement, "data": {**body["data"]}}
    assert (await c.post(f"{API}/events/{body['id']}/split", headers=records.headers(family, "other"), json=split)).status_code == 200
