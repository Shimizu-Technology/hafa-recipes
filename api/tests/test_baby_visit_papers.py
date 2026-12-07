"""#987: papers and photos on a checkup. Both parents see them, a caregiver never does, and older builds keep them."""
import pytest

from app.domains.baby.models import BabyAttachment
from app.models.identity import AppUser
from tests import test_baby_access as foundation
from tests import test_baby_family_records as records
from tests import test_baby_integration as shared
from tests.test_baby_diaper_photos import make_caregiver
from tests.test_baby_family_attachments import upload  # noqa: F401 - a fixture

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
    # An older build sends the visit's data without the papers it never knew about.
    older = {key: value for key, value in body["data"].items() if key != "attachment_ids"}
    edited = await c.patch(f"{API}/records/{body['id']}", headers=mine, json={"revision": 1, "data": {**older, "location": "Clinic"}})
    assert edited.status_code == 200, edited.text
    assert edited.json()["data"]["attachment_ids"] == [paper]
    # Taking the last one off is said out loud, and the file goes with it.
    removed = await c.patch(f"{API}/records/{body['id']}", headers=mine, json={"revision": 2, "data": {**older, "attachment_ids": []}})
    assert removed.status_code == 200, removed.text
    assert removed.json()["data"]["attachment_ids"] == []
    async with baby_api.sessions() as db:
        assert (await db.get(BabyAttachment, paper)).state == "deleted"


async def test_a_caregiver_never_sees_adds_or_takes_off_a_visits_papers(baby_api, family, upload):  # noqa: F811
    c, theirs = baby_api.client, records.headers(family, "other")
    body, paper = await family_visit(baby_api, family, upload)
    await make_caregiver(baby_api, family)
    read = await c.get(f"{API}/records/{body['id']}", headers=theirs)
    assert read.status_code == 200 and "attachment_ids" not in read.json()["data"]
    listed = (await c.get(f"{API}/records", headers=theirs)).json()["items"]
    assert all("attachment_ids" not in row["data"] for row in listed if row["id"] == body["id"])
    for suffix in ("", "/metadata"):
        assert (await c.get(f"{API}/attachments/{paper}{suffix}", headers=theirs)).status_code == 404
    another = await upload()
    added = await c.post(f"{API}/records", headers=theirs, json=visit([another], category="other"))
    assert added.status_code == 403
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
    assert (await c.post(f"{API}/records", headers=mine, json=other)).status_code == 422
    note = shared.payload("journal")
    assert (await c.post(f"{API}/records", headers=mine, json=note)).status_code == 200
    stray = shared.payload("custom", title="DTaP", data={"label": "Shot", "event_id": note["id"]})
    assert (await c.post(f"{API}/records", headers=mine, json=stray)).status_code == 422
