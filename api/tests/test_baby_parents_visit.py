"""A parent's own doctor visit is view-only for caregivers (Dec 10): no edit, delete or series change, and no way to make
an event one or stop it being one. A baby's visit and every other family event keep the caregiver's edit."""
from uuid import uuid4

from app.domains.baby.models import BabyRecord
from tests import test_baby_access as foundation
from tests import test_baby_family_records as records
from tests import test_baby_integration as shared
from tests.test_baby_visit_links import set_member

baby_api, family, pytestmark = foundation.baby_api, foundation.family, foundation.pytestmark
API = "/api/v1/baby"
REFUSED = "Only parents can change their own visits"
DAILY = {"frequency": "daily"}


async def event(c, headers, child_id=None, **data):
    body = shared.payload("event", title="Kami's checkup", child_id=child_id,
                          data={"timezone": "Pacific/Guam", "category": "appointment", **data})
    result = await c.post(f"{API}/records", headers=headers, json=body)
    assert result.status_code == 200, result.text
    return body


async def baby(c, family):
    identifier = str(uuid4())
    result = await c.post(f"{API}/children", headers=records.headers(family), json={"id": identifier, "name": "Baby"})
    assert result.status_code == 200, result.text
    return identifier


async def as_stored(api, identifier):
    async with api.sessions() as db:
        row = await db.get(BabyRecord, identifier)
        return row.title, row.child_id, row.data, row.revision, row.deleted_at


def refused(result):
    assert result.status_code == 403 and result.json()["detail"] == REFUSED, result.text


async def test_a_caregiver_cannot_edit_or_delete_a_parents_own_visit(baby_api, family):
    baby_api.settings.baby_new_kinds_enabled = True
    c, parent, carer = baby_api.client, records.headers(family), records.headers(family, "other")
    visit = await event(c, parent)
    child = await baby(c, family)
    await set_member(baby_api, family, "other", role="caregiver")
    before = await as_stored(baby_api, visit["id"])
    path = f"{API}/records/{visit['id']}"
    refused(await c.patch(path, headers=carer, json={"revision": 1, "title": "Changed"}))
    # A stale revision, as an older build's queued edit carries, is still refused rather than sent to refresh.
    refused(await c.patch(path, headers=carer, json={"revision": 9, "title": "Changed"}))
    # Nor out of being one, by giving it a baby or another category.
    refused(await c.patch(path, headers=carer, json={"revision": 1, "child_id": child}))
    refused(await c.patch(path, headers=carer, json={"revision": 1, "data": {**visit["data"], "category": "other"}}))
    refused(await c.delete(f"{path}?revision=1", headers=carer))
    assert await as_stored(baby_api, visit["id"]) == before
    edited = await c.patch(path, headers=parent, json={"revision": 1, "title": "Kami's 6-week visit"})
    assert edited.status_code == 200 and edited.json()["title"] == "Kami's 6-week visit", edited.text
    assert (await c.delete(f"{path}?revision=2", headers=parent)).status_code == 204


async def test_a_caregiver_cannot_change_a_parents_visit_series(baby_api, family):
    baby_api.settings.baby_new_kinds_enabled = True
    c, parent, carer = baby_api.client, records.headers(family), records.headers(family, "other")
    visit = await event(c, parent, recurrence=DAILY)
    await set_member(baby_api, family, "other", role="caregiver")
    path, start = f"{API}/events/{visit['id']}", "2026-10-21T12:00:00+10:00"
    split = {"revision": 1, "from_start": start, "event": {**visit, "id": str(uuid4()), "occurred_at": start}}
    refused(await c.put(path + "/occurrences", headers=carer, json={"original_start": start, "cancelled": True, "revision": 1}))
    refused(await c.delete(path + "/occurrences", headers=carer, params={"original_start": start, "revision": 1}))
    refused(await c.post(path + "/end-series", headers=carer, json={"from_date": "2026-10-22", "revision": 1}))
    refused(await c.post(path + "/split", headers=carer, json=split))
    assert (await as_stored(baby_api, visit["id"]))[3] == 1
    assert (await c.post(path + "/split", headers=parent, json=split)).status_code == 200


async def test_a_caregiver_cannot_make_an_event_a_parents_own_visit(baby_api, family):
    baby_api.settings.baby_new_kinds_enabled = True
    c, parent, carer = baby_api.client, records.headers(family), records.headers(family, "other")
    child = await baby(c, family)
    dinner = await event(c, parent, category="other", recurrence=DAILY)
    checkup = await event(c, parent, child_id=child)
    await set_member(baby_api, family, "other", role="caregiver")
    refused(await c.patch(f"{API}/records/{dinner['id']}", headers=carer,
                          json={"revision": 1, "data": {**dinner["data"], "category": "appointment"}}))
    start = "2026-10-21T12:00:00+10:00"
    refused(await c.put(f"{API}/events/{dinner['id']}/occurrences", headers=carer,
                        json={"original_start": start, "revision": 1, "overrides": {"category": "appointment"}}))
    later = {**dinner, "id": str(uuid4()), "occurred_at": start, "data": {**dinner["data"], "category": "appointment"}}
    refused(await c.post(f"{API}/events/{dinner['id']}/split", headers=carer,
                         json={"revision": 1, "from_start": start, "event": later}))
    # Taking the baby off a baby's visit would make it one too.
    refused(await c.patch(f"{API}/records/{checkup['id']}", headers=carer, json={"revision": 1, "child_id": None}))
    # Everything else is as it was: a baby's visit and an ordinary family event are a caregiver's to edit.
    assert (await c.patch(f"{API}/records/{checkup['id']}", headers=carer, json={"revision": 1, "title": "2-month checkup"})).status_code == 200
    assert (await c.patch(f"{API}/records/{dinner['id']}", headers=carer, json={"revision": 1, "title": "Dinner"})).status_code == 200
    assert (await c.delete(f"{API}/records/{checkup['id']}?revision=2", headers=carer)).status_code == 204


async def test_a_caregivers_own_visit_and_logs(baby_api, family):
    baby_api.settings.baby_new_kinds_enabled = True
    c, parent, carer = baby_api.client, records.headers(family), records.headers(family, "other")
    child = await baby(c, family)
    visit, checkup = await event(c, parent), await event(c, parent, child_id=child)
    await set_member(baby_api, family, "other", role="caregiver")
    # One she booked for nobody is her own, so it stays hers to change.
    own = await event(c, carer)
    assert (await c.patch(f"{API}/records/{own['id']}", headers=carer, json={"revision": 1, "title": "Dentist"})).status_code == 200
    assert (await c.delete(f"{API}/records/{own['id']}?revision=2", headers=carer)).status_code == 204
    # Her logs go on a baby's visit, never on a parent's own.
    weight = {"weight": 4.1, "weight_unit": "kg"}
    on_parent = shared.payload("growth", child_id=child, data={**weight, "event_id": visit["id"]})
    refused(await c.post(f"{API}/records", headers=carer, json=on_parent))
    on_baby = shared.payload("growth", child_id=child, data={**weight, "event_id": checkup["id"]})
    assert (await c.post(f"{API}/records", headers=carer, json=on_baby)).status_code == 200
    loose = shared.payload("growth", child_id=child, data=weight)
    assert (await c.post(f"{API}/records", headers=carer, json=loose)).status_code == 200
    refused(await c.patch(f"{API}/records/{loose['id']}", headers=carer,
                          json={"revision": 1, "data": {**weight, "event_id": visit["id"]}}))


async def test_bootstrap_lists_each_familys_parents(baby_api, family):
    c = baby_api.client
    await set_member(baby_api, family, "other", role="caregiver")
    for actor in ("owner", "other"):
        boot = await c.post(f"{API}/bootstrap", headers={"X-Test-Owner": actor, "X-Baby-Client": "3"})
        spaces = {space["id"]: space for space in boot.json()["spaces"]}
        assert spaces[str(family)]["parents"] == ["owner"]
        assert all("parents" not in space for space in spaces.values() if space["kind"] == "personal")
    await set_member(baby_api, family, "other", role="parent")
    boot = await c.post(f"{API}/bootstrap", headers={"X-Test-Owner": "owner", "X-Baby-Client": "3"})
    assert next(space for space in boot.json()["spaces"] if space["id"] == str(family))["parents"] == ["other", "owner"]

