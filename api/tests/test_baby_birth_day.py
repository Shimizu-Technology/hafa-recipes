"""The birth day's steps (Kami, Dec 9): journal entries a parent times as they happen, shared with the other parent, never a caregiver's."""
from tests import test_baby_access as foundation
from tests import test_baby_family_records as records
from tests import test_baby_integration as shared
from tests.test_baby_diaper_photos import make_caregiver

baby_api, family, pytestmark = foundation.baby_api, foundation.family, foundation.pytestmark
API = "/api/v1/baby"


async def test_a_birth_step_is_both_parents_and_never_a_caregivers(baby_api, family):
    c, mine, theirs = baby_api.client, records.headers(family), records.headers(family, "other")
    saved = await c.post(f"{API}/records", headers=mine, json=shared.payload("journal", title="Left for the hospital", body="", data={"birth_step": "left_home"}))
    assert saved.status_code == 200, saved.text
    step = saved.json()
    assert step["space_id"] == str(family) and step["data"]["birth_step"] == "left_home"
    assert (await c.get(f"{API}/records/{step['id']}", headers=theirs)).json()["data"]["birth_step"] == "left_home"
    # An older build's edit that doesn't know the field keeps it.
    edited = await c.patch(f"{API}/records/{step['id']}", headers=mine, json={"revision": 1, "occurred_at": "2026-12-09T15:00:00Z", "data": {}})
    assert edited.status_code == 200 and edited.json()["data"]["birth_step"] == "left_home", edited.text
    await make_caregiver(baby_api, family)
    assert (await c.get(f"{API}/records/{step['id']}", headers=theirs)).status_code != 200


async def test_a_birth_step_is_one_of_its_own_and_never_a_moment(baby_api, family):
    c = baby_api.client
    for data, said in (({"birth_step": "lunch"}, "birth_step"), ({"birth_step": "other", "moment": True}, "A birth-day step is its own entry"),
                       ({"birth_step": "labor", "concern": True}, "A birth-day step is its own entry")):
        refused = await c.post(f"{API}/records", headers=records.headers(family), json=shared.payload("journal", data=data))
        assert refused.status_code == 422 and said in refused.text, refused.text


async def test_a_doctor_question_is_never_a_birth_step(baby_api, family):
    """#1023: questions share the journal's fields, so the API says which of them a question can't take."""
    c, mine = baby_api.client, records.headers(family)
    refused = await c.post(f"{API}/records", headers=mine, json=shared.payload("question", title="Ask about labor", data={"birth_step": "labor"}))
    assert refused.status_code == 422 and "A doctor question can't be a birth-day step" in refused.text, refused.text
    saved = await c.post(f"{API}/records", headers=mine, json=shared.payload("question", title="Ask about labor"))
    assert saved.status_code == 200, saved.text
    edited = await c.patch(f"{API}/records/{saved.json()['id']}", headers=mine, json={"revision": 1, "data": {"birth_step": "other"}})
    assert edited.status_code == 422, edited.text


def test_an_older_entry_hashes_as_before():
    from app.domains.baby.schemas import JournalData

    assert "birth_step" not in JournalData().model_dump(mode="json")
