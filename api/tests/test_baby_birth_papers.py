"""#986: the hospital papers on the baby's birth record. Both parents see them, a caregiver never does, and older builds keep them."""
from datetime import UTC, datetime, timedelta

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
        "data": {"all_day": True, "category": "other", "timezone": "Pacific/Guam"}})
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
    # Not theirs to change at all: not its papers, its baby, its notes or its dates (#986 review).
    for change in ({"data": read.json()["data"]}, {"data": {**read.json()["data"], "attachment_ids": []}}, {"child_id": None}, {"body": "x"}):
        refused = await c.patch(f"{API}/records/{body['id']}", headers=theirs, json={"revision": 1, **change})
        assert refused.status_code == 403 and refused.json()["detail"] == "Only a parent can change the birth record"
    assert (await c.get(f"{API}/records/{body['id']}", headers=records.headers(family))).json()["data"]["attachment_ids"] == [paper]
    gone = await c.delete(f"{API}/records/{body['id']}?revision=1", headers=theirs)
    assert gone.status_code == 403 and gone.json()["detail"] == "Only a parent can remove the birth record"
    assert (await c.get(f"{API}/attachments/{paper}", headers=records.headers(family))).status_code == 200


async def test_a_caregiver_never_reads_the_birth_records_notes(baby_api, family, upload):  # noqa: F811
    c, mine, theirs = baby_api.client, records.headers(family), records.headers(family, "other")
    body, _ = await family_record(baby_api, family, upload)
    noted = await c.patch(f"{API}/records/{body['id']}", headers=mine, json={"revision": 1, "body": "Cord clamp off Friday"})
    assert noted.status_code == 200, noted.text
    await make_caregiver(baby_api, family)
    read = await c.get(f"{API}/records/{body['id']}", headers=theirs)
    assert read.status_code == 200 and read.json()["body"] == ""
    listed = (await c.get(f"{API}/records", headers=theirs, params={"q": "Cord clamp"})).json()["items"]
    assert all(row["id"] != body["id"] for row in listed)
    assert (await c.get(f"{API}/records/{body['id']}", headers=mine)).json()["body"] == "Cord clamp off Friday"


async def test_the_birth_record_never_repeats_or_changes_kind(baby_api, family, upload):  # noqa: F811
    c, mine = baby_api.client, records.headers(family)
    yearly = {"frequency": "yearly", "interval": 1}
    made = await c.post(f"{API}/records", headers=mine, json=birth_record([], recurrence=yearly))
    assert made.status_code == 422 and made.json()["detail"] == "The birth record doesn't repeat"
    body, paper = await family_record(baby_api, family, upload)
    held = (await c.get(f"{API}/records/{body['id']}", headers=mine)).json()
    for change in ({"recurrence": yearly}, {"category": "appointment"}, {"category": None}):
        refused = await c.patch(f"{API}/records/{body['id']}", headers=mine, json={"revision": 1, "data": {**held["data"], **change}})
        assert refused.status_code == 422 and refused.json()["detail"] == "The birth record doesn't repeat or change kind", change
    # No series route reaches it.
    start = held["occurred_at"]
    assert (await c.put(f"{API}/events/{body['id']}/occurrences", headers=mine, json={"revision": 1, "original_start": start, "cancelled": True})).status_code == 422
    assert (await c.post(f"{API}/events/{body['id']}/end-series", headers=mine, json={"revision": 1, "last_date": "2026-12-09"})).status_code in (422,)
    # A split never forges the mark onto an ordinary repeating event, or carries it.
    series = shared.payload("event", title="Bath", body="", occurred_at="2026-12-08T00:00:00+10:00", data={
        "all_day": True, "category": "family", "timezone": "Pacific/Guam", "recurrence": {"frequency": "daily", "interval": 1}})
    assert (await c.post(f"{API}/records", headers=mine, json=series)).status_code == 200
    forged = shared.payload("event", title="Bath", body="", occurred_at="2026-12-10T00:00:00+10:00", data={
        "all_day": True, "category": "family", "timezone": "Pacific/Guam", "birth_record": True})
    split = await c.post(f"{API}/events/{series['id']}/split", headers=mine, json={"revision": 1, "from_start": "2026-12-10T00:00:00+10:00", "event": forged})
    assert split.status_code == 422 and split.json()["detail"] == "The birth record doesn't repeat"
    assert (await c.get(f"{API}/records/{body['id']}", headers=mine)).json()["data"]["attachment_ids"] == [paper]


async def test_the_birth_record_stays_with_its_baby(baby_api, family, upload):  # noqa: F811
    """CodeRabbit on #1000: a parent's edit can't detach it (an older build's "Whole family"), so its papers stay the baby's."""
    c, mine = baby_api.client, records.headers(family)
    first = (await c.post(f"{API}/children", headers=mine, json={"name": "Mia", "birth_date": "2026-12-08"})).json()["id"]
    second = (await c.post(f"{API}/children", headers=mine, json={"name": "Noa"})).json()["id"]
    paper = await upload()
    body = {**birth_record([paper]), "child_id": first}
    assert (await c.post(f"{API}/records", headers=mine, json=body)).status_code == 200
    for child_id in (None, second):
        moved = await c.patch(f"{API}/records/{body['id']}", headers=mine, json={"revision": 1, "child_id": child_id})
        assert moved.status_code == 422 and moved.json()["detail"] == "The birth record stays with its baby", child_id
    kept = await c.patch(f"{API}/records/{body['id']}", headers=mine, json={"revision": 1, "child_id": first, "title": "Mia's birth"})
    assert kept.status_code == 200 and kept.json()["child_id"] == first
    omitted = await c.patch(f"{API}/records/{body['id']}", headers=mine, json={"revision": 2, "title": "Birth record"})
    assert omitted.status_code == 200 and omitted.json()["child_id"] == first and omitted.json()["data"]["attachment_ids"] == [paper]


async def test_private_recovered_test_keeps_its_status_without_a_child(baby_api, family):
    c = baby_api.client
    boot = (await c.get(f"{API}/bootstrap", headers=records.headers(family))).json()
    mine = records.headers(boot["personal_space_id"], generation=boot["generation"])
    body = shared.payload("event", title="Hearing check", child_id=None, occurred_at="2026-11-07T00:00:00+10:00",
                          data={"category": "appointment", "timezone": "Pacific/Guam", "completed_test": True,
                                "all_day": True, "results": "Pending"})
    saved = await c.post(f"{API}/records", headers=mine, json=body)
    assert saved.status_code == 200, saved.text
    assert saved.json()["data"]["completed_test"] is True and saved.json()["child_id"] is None
    assert saved.json()["data"]["just_me"] is True
    assert saved.json()["data"]["results"] == "Pending"
    assert (await c.get(f"{API}/records/{body['id']}", headers=records.headers(family, "other"))).status_code == 404


async def test_completed_test_stays_on_child_calendar_and_requires_a_parent(baby_api, family):
    c, mine, theirs = baby_api.client, records.headers(family), records.headers(family, "other")
    child = (await c.post(f"{API}/children", headers=mine, json={"name": "Mia"})).json()["id"]
    body = shared.payload("event", title="Hearing check", child_id=child, body="", occurred_at="2026-11-08T10:00:00+10:00",
                          data={"category": "appointment", "timezone": "Pacific/Guam", "completed_test": True, "results": "Pending"})
    assert (await c.post(f"{API}/records", headers=mine, json={**body, "child_id": None})).status_code == 422
    await make_caregiver(baby_api, family)
    assert (await c.post(f"{API}/records", headers=theirs, json=body)).status_code == 403
    saved = await c.post(f"{API}/records", headers=mine, json=body)
    assert saved.status_code == 200, saved.text
    assert saved.json()["data"]["completed_test"] is True
    calendar = await c.get(f"{API}/events", headers=mine, params={"from": "2026-11-07", "to": "2026-11-09"})
    assert calendar.json()["items"][0]["completed_test"] is True
    url = f"{API}/records/{body['id']}"
    assert (await c.patch(url, headers=mine, json={"revision": 1, "child_id": None})).status_code == 422
    assert (await c.patch(url, headers=theirs, json={"revision": 1, "title": "Changed"})).status_code == 403
    assert (await c.delete(f"{url}?revision=1", headers=theirs)).status_code == 403
    assert (await c.get(url, headers=mine)).status_code == 200
    missing = {"timezone": "Pacific/Guam", "results": "Received"}
    assert (await c.patch(url, headers=mine, json={"revision": 1, "data": missing})).status_code == 422
    updated = await c.patch(url, headers=mine, json={"revision": 1, "data": {"category": "appointment", "timezone": "Pacific/Guam"}})
    assert updated.status_code == 200 and updated.json()["data"]["completed_test"] is True


@pytest.mark.parametrize("all_day", [False, True])
async def test_completed_test_rejects_future_create_and_reschedule(baby_api, family, all_day):
    c, mine = baby_api.client, records.headers(family)
    child = (await c.post(f"{API}/children", headers=mine, json={"name": "Mia"})).json()["id"]
    today = datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    future = (today + timedelta(days=14)).isoformat()
    past = (today - timedelta(days=1)).isoformat()
    body = shared.payload("event", title="Checkup", child_id=child, occurred_at=future,
                          data={"category": "appointment", "timezone": "UTC", "completed_test": True, "all_day": all_day})
    assert (await c.post(f"{API}/records", headers=mine, json=body)).status_code == 422
    assert (await c.post(f"{API}/records", headers=mine, json={**body, "occurred_at": past})).status_code == 200
    url = f"{API}/records/{body['id']}"
    assert (await c.patch(url, headers=mine, json={"revision": 1, "occurred_at": future})).status_code == 422
    assert (await c.patch(url, headers=mine, json={"revision": 1, "title": "Updated"})).status_code == 200
