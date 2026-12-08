"""#986: the hospital papers on the baby's birth record. Both parents see them, a caregiver never does, and older builds keep them."""
import pytest

from app.domains.baby.models import BabyAttachment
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


def birth_record(papers, **data):
    return shared.payload("event", title="Birth record", body="", occurred_at="2026-12-08T00:00:00+10:00", data={
        "all_day": True, "category": "other", "timezone": "Pacific/Guam", "birth_record": True, "attachment_ids": papers, **data})


async def family_record(baby_api, family, upload):  # noqa: F811
    paper = await upload()
    body = birth_record([paper])
    saved = await baby_api.client.post(f"{API}/records", headers=records.headers(family), json=body)
    assert saved.status_code == 200, saved.text
    assert saved.json()["data"]["birth_record"] is True and saved.json()["data"]["attachment_ids"] == [paper]
    return body, paper


async def test_the_papers_reach_the_other_parent(baby_api, family, upload):  # noqa: F811
    c = baby_api.client
    body, paper = await family_record(baby_api, family, upload)
    read = await c.get(f"{API}/records/{body['id']}", headers=records.headers(family, "other"))
    assert read.status_code == 200 and read.json()["data"]["attachment_ids"] == [paper]
    assert (await c.get(f"{API}/attachments/{paper}", headers=records.headers(family, "other"))).status_code == 200


async def test_an_edit_that_leaves_the_papers_out_keeps_them_and_the_mark_stays(baby_api, family, upload):  # noqa: F811
    c, mine = baby_api.client, records.headers(family)
    body, paper = await family_record(baby_api, family, upload)
    # An older build's editor, or any client that leaves the list or the mark out, changes neither.
    edited = await c.patch(f"{API}/records/{body['id']}", headers=mine, json={"revision": 1, "title": "Mia's birth",
        "data": {"all_day": True, "category": "celebration", "timezone": "Pacific/Guam"}})
    assert edited.status_code == 200, edited.text
    assert edited.json()["data"]["attachment_ids"] == [paper] and edited.json()["data"]["birth_record"] is True
    unmarked = await c.patch(f"{API}/records/{body['id']}", headers=mine, json={"revision": 2, "data": {**edited.json()["data"], "birth_record": False}})
    assert unmarked.status_code == 200 and unmarked.json()["data"]["birth_record"] is True
    # Taking the last paper off is said out loud, and the file goes with it.
    removed = await c.patch(f"{API}/records/{body['id']}", headers=mine, json={"revision": 3, "data": {**edited.json()["data"], "attachment_ids": []}})
    assert removed.status_code == 200 and removed.json()["data"]["attachment_ids"] == []
    async with baby_api.sessions() as db:
        assert (await db.get(BabyAttachment, paper)).state == "deleted"
    # And an ordinary event can't be turned into the birth record.
    other = shared.payload("event", title="Visit", body="", data={"category": "family", "timezone": "Pacific/Guam"})
    assert (await c.post(f"{API}/records", headers=mine, json=other)).status_code == 200
    marked = await c.patch(f"{API}/records/{other['id']}", headers=mine, json={"revision": 1, "data": {**other["data"], "birth_record": True}})
    assert marked.status_code == 200 and "birth_record" not in marked.json()["data"]


async def test_an_older_event_keeps_its_creation_hash(baby_api, family):
    c, mine = baby_api.client, records.headers(family)
    body = shared.payload("event", title="Visit", body="", data={"category": "family", "timezone": "Pacific/Guam"})
    assert (await c.post(f"{API}/records", headers=mine, json=body)).status_code == 200
    replay = await c.post(f"{API}/records", headers=mine, json={**body, "data": {**body["data"], "birth_record": False}})
    assert replay.status_code == 200 and "birth_record" not in replay.json()["data"]


async def test_a_caregiver_never_sees_adds_or_removes_the_birth_papers(baby_api, family, upload):  # noqa: F811
    c, theirs = baby_api.client, records.headers(family, "other")
    body, paper = await family_record(baby_api, family, upload)
    await make_caregiver(baby_api, family)
    read = await c.get(f"{API}/records/{body['id']}", headers=theirs)
    assert read.status_code == 200 and "attachment_ids" not in read.json()["data"]
    changes = await c.get(f"{API}/records", headers=theirs)
    assert all("attachment_ids" not in row["data"] for row in changes.json()["items"] if row["id"] == body["id"])
    for suffix in ("", "/metadata"):
        assert (await c.get(f"{API}/attachments/{paper}{suffix}", headers=theirs)).status_code == 404
    made = await c.post(f"{API}/records", headers=theirs, json=birth_record([]))
    assert made.status_code == 403 and made.json()["detail"] == "Only a parent can add the birth record"
    added = await c.post(f"{API}/records", headers=theirs, json=birth_record([await upload()]))
    assert added.status_code == 403
    # Their copy has no list: an edit from it keeps the parents' papers, and can't put theirs on.
    edited = await c.patch(f"{API}/records/{body['id']}", headers=theirs, json={"revision": 1, "data": read.json()["data"]})
    assert edited.status_code == 200, edited.text
    emptied = await c.patch(f"{API}/records/{body['id']}", headers=theirs, json={"revision": 2, "data": {**read.json()["data"], "attachment_ids": []}})
    assert emptied.status_code == 200
    assert (await c.get(f"{API}/records/{body['id']}", headers=records.headers(family))).json()["data"]["attachment_ids"] == [paper]
    gone = await c.delete(f"{API}/records/{body['id']}?revision=3", headers=theirs)
    assert gone.status_code == 403 and gone.json()["detail"] == "Only a parent can remove the birth record"
    assert (await c.get(f"{API}/attachments/{paper}", headers=records.headers(family))).status_code == 200
