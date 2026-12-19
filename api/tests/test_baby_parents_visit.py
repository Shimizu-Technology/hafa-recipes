"""A parent's own doctor visit is view-only for caregivers (Dec 10): no edit, delete or series change, and no way to make
an event one or stop it being one. A baby's visit and every other family event keep the caregiver's edit."""
from uuid import uuid4

import pytest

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


@pytest.mark.parametrize("baby_api", [72], indirect=True)
async def test_a_caregiver_cannot_make_an_event_a_parents_own_visit(baby_api, family):
    baby_api.settings.baby_shared_photo_holds_enabled = True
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


@pytest.mark.parametrize("baby_api", [72], indirect=True)
async def test_a_caregivers_own_visit_and_logs(baby_api, family):
    baby_api.settings.baby_shared_photo_holds_enabled = True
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



async def test_one_date_made_an_appointment_is_a_parents_visit_too(baby_api, family):
    baby_api.settings.baby_new_kinds_enabled = True
    c, parent, carer = baby_api.client, records.headers(family), records.headers(family, "other")
    dinner = await event(c, parent, category="other", recurrence=DAILY)
    second, third = "2026-10-21T12:00:00+10:00", "2026-10-22T12:00:00+10:00"
    await set_member(baby_api, family, "other", role="caregiver")
    # A caregiver can't make one date of it a visit through an edit of the series, as through the date itself.
    one_date = {**dinner["data"], "exceptions": [{"original_start": second, "overrides": {"category": "appointment"}}]}
    refused(await c.patch(f"{API}/records/{dinner['id']}", headers=carer, json={"revision": 1, "data": one_date}))
    # One a parent made a visit is the parents' series to change, every route.
    made = await c.patch(f"{API}/records/{dinner['id']}", headers=parent, json={"revision": 1, "data": one_date})
    assert made.status_code == 200, made.text
    path = f"{API}/events/{dinner['id']}"
    refused(await c.patch(f"{API}/records/{dinner['id']}", headers=carer, json={"revision": 2, "title": "Supper"}))
    refused(await c.delete(f"{API}/records/{dinner['id']}?revision=2", headers=carer))
    refused(await c.put(path + "/occurrences", headers=carer, json={"original_start": third, "cancelled": True, "revision": 2}))
    refused(await c.delete(path + "/occurrences", headers=carer, params={"original_start": second, "revision": 2}))
    refused(await c.post(path + "/end-series", headers=carer, json={"from_date": "2026-10-23", "revision": 2}))
    later = {**dinner, "id": str(uuid4()), "occurred_at": third}
    refused(await c.post(path + "/split", headers=carer, json={"revision": 2, "from_start": third, "event": later}))
    assert (await as_stored(baby_api, dinner["id"]))[3] == 2


async def test_a_caregiver_is_told_which_visits_are_a_parents_without_whose(baby_api, family):
    baby_api.settings.baby_new_kinds_enabled = True
    c, parent, carer = baby_api.client, records.headers(family), records.headers(family, "other")
    child = await baby(c, family)
    visit, checkup = await event(c, parent), await event(c, parent, child_id=child)
    await set_member(baby_api, family, "other", role="caregiver")
    own = await event(c, carer)

    async def read(identifier, headers=carer):
        return (await c.get(f"{API}/records/{identifier}", headers=headers)).json()

    assert [(await read(row["id"]))["parents_visit"] for row in (visit, checkup, own)] == [True, False, False]
    assert "parents_visit" not in await read(visit["id"], parent)
    # Kami takes the visit Auntie booked as hers: Auntie's phone is told, though it never reads for whom.
    claimed = await c.patch(f"{API}/records/{own['id']}", headers=parent, json={"revision": 1, "data": {**own["data"], "for_member": "owner"}})
    assert claimed.status_code == 200, claimed.text
    seen = await read(own["id"])
    assert seen["parents_visit"] is True and "for_member" not in seen["data"]
    refused(await c.patch(f"{API}/records/{own['id']}", headers=carer, json={"revision": 2, "title": "Dentist"}))


async def test_a_caregivers_event_a_parent_makes_their_visit_is_that_parents(baby_api, family):
    baby_api.settings.baby_new_kinds_enabled = True
    c, parent, carer = baby_api.client, records.headers(family), records.headers(family, "other")
    await set_member(baby_api, family, "other", role="caregiver")
    lunch, dentist, checkup = await event(c, carer, category="other"), await event(c, carer), await event(c, carer)

    async def kamis_edit(row, **data):
        result = await c.patch(f"{API}/records/{row['id']}", headers=parent, json={"revision": 1, "data": {**row["data"], **data}})
        assert result.status_code == 200, result.text
        return (await as_stored(baby_api, row["id"]))[2].get("for_member")

    # Made a visit, or given her doctor: hers. Only renamed: still Auntie's own.
    assert await kamis_edit(lunch, category="appointment") == "owner"
    assert await kamis_edit(checkup, doctor="Dr Cruz") == "owner"
    assert (await c.patch(f"{API}/records/{dentist['id']}", headers=parent, json={"revision": 1, "title": "Auntie's dentist"})).status_code == 200
    assert (await as_stored(baby_api, dentist["id"]))[2].get("for_member") is None
    # Renamed in the app, which stamps the pregnancy's due date on every appointment it saves: still Auntie's own.
    clinic = await event(c, carer)
    assert await kamis_edit(clinic, due_date_snapshot="2026-12-10") is None
    refused(await c.patch(f"{API}/records/{lunch['id']}", headers=carer, json={"revision": 2, "title": "Lunch"}))
    refused(await c.delete(f"{API}/records/{checkup['id']}?revision=2", headers=carer))
    assert (await c.patch(f"{API}/records/{dentist['id']}", headers=carer, json={"revision": 2, "title": "Dentist"})).status_code == 200


async def test_a_caregiver_cant_take_a_log_off_a_parents_visit(baby_api, family):
    baby_api.settings.baby_new_kinds_enabled = True
    c, parent, carer = baby_api.client, records.headers(family), records.headers(family, "other")
    child = await baby(c, family)
    visit = await event(c, parent)
    weight = {"weight": 4.1, "weight_unit": "kg"}
    measured = shared.payload("growth", child_id=child, data={**weight, "event_id": visit["id"]})
    assert (await c.post(f"{API}/records", headers=parent, json=measured)).status_code == 200
    await set_member(baby_api, family, "other", role="caregiver")
    edited = await c.patch(f"{API}/records/{measured['id']}", headers=carer, json={"revision": 1, "data": {"weight": 4.2, "weight_unit": "kg", "event_id": None}})
    assert edited.status_code == 200, edited.text
    stored = (await as_stored(baby_api, measured["id"]))[2]
    assert stored["weight"] == 4.2 and stored["event_id"] == visit["id"]


async def test_a_parent_making_one_date_of_a_caregivers_series_a_visit_claims_it_through_either_route(baby_api, family):
    baby_api.settings.baby_new_kinds_enabled = True
    c, parent, carer = baby_api.client, records.headers(family), records.headers(family, "other")
    await set_member(baby_api, family, "other", role="caregiver")
    second = "2026-10-21T12:00:00+10:00"
    by_date, by_patch, renamed = (
        await event(c, carer, category="other", recurrence=DAILY), await event(c, carer, category="other", recurrence=DAILY),
        await event(c, carer, category="other", recurrence=DAILY))
    made = await c.put(f"{API}/events/{by_date['id']}/occurrences", headers=parent,
                       json={"original_start": second, "overrides": {"category": "appointment"}, "revision": 1})
    assert made.status_code == 200, made.text
    one_date = {**by_patch["data"], "exceptions": [{"original_start": second, "overrides": {"category": "appointment"}}]}
    patched = await c.patch(f"{API}/records/{by_patch['id']}", headers=parent, json={"revision": 1, "data": one_date})
    assert patched.status_code == 200, patched.text
    # Both routes make it the parent's; a plain rename of one date doesn't.
    assert (await as_stored(baby_api, by_date["id"]))[2].get("for_member") == "owner"
    assert (await as_stored(baby_api, by_patch["id"]))[2].get("for_member") == "owner"
    title = await c.put(f"{API}/events/{renamed['id']}/occurrences", headers=parent,
                        json={"original_start": second, "overrides": {"title": "Late lunch"}, "revision": 1})
    assert title.status_code == 200, title.text
    assert (await as_stored(baby_api, renamed["id"]))[2].get("for_member") is None
    refused(await c.put(f"{API}/events/{by_date['id']}/occurrences", headers=carer,
                        json={"original_start": second, "cancelled": True, "revision": 2}))
