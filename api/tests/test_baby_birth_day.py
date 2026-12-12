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


async def changes_for(c, owner):
    found = await c.get(f"{API}/changes", headers={"X-Baby-Client": "3", "X-Test-Owner": owner}, params={"cursor": "{}", "access_version": "{}", "limit": 100})
    assert found.status_code == 200, found.text
    return {item.get("id"): item for space in found.json()["spaces"] for item in space["items"]}


async def test_the_water_breaking_keeps_amount_color_and_odor_for_both_parents(baby_api, family):
    """TACO (Kami, Dec 12): the step is the time; amount, color and odor are one tap each, changed or cleared later."""
    c, mine, theirs = baby_api.client, records.headers(family), records.headers(family, "other")
    # Logged at the tap, before she chooses anything: a water step with nothing picked yet.
    saved = await c.post(f"{API}/records", headers=mine, json=shared.payload("journal", title="Water broke", body="", data={"birth_step": "other", "water": {}}))
    assert saved.status_code == 200 and saved.json()["data"]["water"] == {}, saved.text
    step = saved.json()
    chosen = await c.patch(f"{API}/records/{step['id']}", headers=mine, json={"revision": 1, "data": {"birth_step": "other", "water": {"amount": "gush", "color": "clear", "odor": "not_sure"}}})
    assert chosen.status_code == 200 and chosen.json()["data"]["water"] == {"amount": "gush", "color": "clear", "odor": "not_sure"}, chosen.text
    # The other parent's phone reads it, by the record and through sync.
    assert (await c.get(f"{API}/records/{step['id']}", headers=theirs)).json()["data"]["water"]["amount"] == "gush"
    assert (await changes_for(c, "other"))[step["id"]]["data"]["water"] == {"amount": "gush", "color": "clear", "odor": "not_sure"}
    # Changed, and one cleared: the app sends the whole set, so a choice left out is gone.
    changed = await c.patch(f"{API}/records/{step['id']}", headers=mine, json={"revision": 2, "data": {"birth_step": "other", "water": {"amount": "trickle", "color": "green"}}})
    assert changed.status_code == 200 and changed.json()["data"]["water"] == {"amount": "trickle", "color": "green"}, changed.text
    # An older build's edit (a new time, no `water`) keeps it.
    older = await c.patch(f"{API}/records/{step['id']}", headers=mine, json={"revision": 3, "occurred_at": "2026-12-09T15:00:00Z", "data": {}})
    assert older.status_code == 200 and older.json()["data"] == {**older.json()["data"], "birth_step": "other", "water": {"amount": "trickle", "color": "green"}}, older.text
    # Only an explicit null takes it off.
    cleared = await c.patch(f"{API}/records/{step['id']}", headers=mine, json={"revision": 4, "data": {"birth_step": "other", "water": None}})
    assert cleared.status_code == 200 and "water" not in cleared.json()["data"] and cleared.json()["data"]["birth_step"] == "other", cleared.text


async def test_a_caregiver_never_sees_how_the_water_broke(baby_api, family):
    c, mine, theirs = baby_api.client, records.headers(family), records.headers(family, "other")
    saved = await c.post(f"{API}/records", headers=mine, json=shared.payload("journal", title="Water broke", body="", data={"birth_step": "other", "water": {"color": "pink"}}))
    assert saved.status_code == 200, saved.text
    await make_caregiver(baby_api, family)
    assert (await c.get(f"{API}/records/{saved.json()['id']}", headers=theirs)).status_code != 200
    assert saved.json()["id"] not in await changes_for(c, "other")


async def test_water_details_are_only_the_choices_and_only_on_a_birth_step(baby_api, family):
    c, mine = baby_api.client, records.headers(family)
    for data, said in (({"birth_step": "other", "water": {"amount": "lots"}}, "amount"), ({"birth_step": "other", "water": {"color": "Clear"}}, "color"),
                       ({"birth_step": "other", "water": {"odor": "sweet"}}, "odor"), ({"birth_step": "other", "water": {"smell": "none"}}, "smell"),
                       ({"water": {"amount": "gush"}}, "Only a birth-day step can say how the water broke"),
                       ({"water": {}}, "Only a birth-day step can say how the water broke")):
        refused = await c.post(f"{API}/records", headers=mine, json=shared.payload("journal", data=data))
        assert refused.status_code == 422 and said in refused.text, (data, refused.text)
    refused = await c.post(f"{API}/records", headers=mine, json=shared.payload("question", title="Ask about labor", data={"water": {"amount": "gush"}}))
    assert refused.status_code == 422, refused.text
    # Edited onto an entry that isn't a step: refused too (an edit's refusal is the API's general one).
    note = await c.post(f"{API}/records", headers=mine, json=shared.payload("journal", title="A note"))
    assert note.status_code == 200, note.text
    edited = await c.patch(f"{API}/records/{note.json()['id']}", headers=mine, json={"revision": 1, "data": {"water": {"amount": "gush"}}})
    assert edited.status_code == 422, edited.text


async def test_a_false_alarm_is_kept_beside_the_water_for_both_parents(baby_api, family):
    """Kami and Leon, Dec 12: a scare is marked, not deleted, for the doctor. Build 79's edits keep the mark."""
    c, mine, theirs = baby_api.client, records.headers(family), records.headers(family, "other")
    saved = await c.post(f"{API}/records", headers=mine, json=shared.payload("journal", title="Water broke", body="", data={"birth_step": "other", "water": {"amount": "trickle"}}))
    assert saved.status_code == 200 and "false_alarm" not in saved.json()["data"], saved.text
    step = saved.json()
    marked = await c.patch(f"{API}/records/{step['id']}", headers=mine, json={"revision": 1, "data": {"birth_step": "other", "water": {"amount": "trickle"}, "false_alarm": True}})
    assert marked.status_code == 200 and marked.json()["data"]["false_alarm"] is True, marked.text
    assert (await c.get(f"{API}/records/{step['id']}", headers=theirs)).json()["data"]["false_alarm"] is True
    assert (await changes_for(c, "other"))[step["id"]]["data"]["false_alarm"] is True
    # Build 79 on the other phone: a new choice sends the whole `water` and no mark; a new time sends no data at all.
    chosen = await c.patch(f"{API}/records/{step['id']}", headers=theirs, json={"revision": 2, "data": {"birth_step": "other", "water": {"amount": "trickle", "color": "clear"}}})
    assert chosen.status_code == 200 and chosen.json()["data"]["false_alarm"] is True and chosen.json()["data"]["water"] == {"amount": "trickle", "color": "clear"}, chosen.text
    moved = await c.patch(f"{API}/records/{step['id']}", headers=theirs, json={"revision": 3, "occurred_at": "2026-12-09T15:00:00Z"})
    assert moved.status_code == 200 and moved.json()["data"]["false_alarm"] is True, moved.text
    older = await c.patch(f"{API}/records/{step['id']}", headers=theirs, json={"revision": 4, "data": {}})
    assert older.status_code == 200 and older.json()["data"]["false_alarm"] is True, older.text
    # Unmarked by sending false, which is stored as nothing.
    unmarked = await c.patch(f"{API}/records/{step['id']}", headers=mine, json={"revision": 5, "data": {"birth_step": "other", "water": {"amount": "trickle", "color": "clear"}, "false_alarm": False}})
    assert unmarked.status_code == 200 and "false_alarm" not in unmarked.json()["data"], unmarked.text
    assert "false_alarm" not in (await changes_for(c, "other"))[step["id"]]["data"]


async def test_a_water_broke_typed_before_it_had_details_can_be_a_false_alarm(baby_api, family):
    c, mine = baby_api.client, records.headers(family)
    saved = await c.post(f"{API}/records", headers=mine, json=shared.payload("journal", title=" water broke ", body="", data={"birth_step": "other", "false_alarm": True}))
    assert saved.status_code == 200 and saved.json()["data"]["false_alarm"] is True, saved.text


async def test_a_caregiver_never_sees_a_false_alarm(baby_api, family):
    c, mine, theirs = baby_api.client, records.headers(family), records.headers(family, "other")
    saved = await c.post(f"{API}/records", headers=mine, json=shared.payload("journal", title="Water broke", body="", data={"birth_step": "other", "water": {}, "false_alarm": True}))
    assert saved.status_code == 200, saved.text
    await make_caregiver(baby_api, family)
    assert (await c.get(f"{API}/records/{saved.json()['id']}", headers=theirs)).status_code != 200
    assert saved.json()["id"] not in await changes_for(c, "other")


async def test_only_the_water_breaking_can_be_a_false_alarm(baby_api, family):
    c, mine = baby_api.client, records.headers(family)
    said = "Only the water breaking can be marked a false alarm"
    for title, data in (("Water broke", {"false_alarm": True}), ("A note", {"false_alarm": True}), ("Epidural", {"birth_step": "other", "false_alarm": True}),
                        ("Labor started", {"birth_step": "labor", "false_alarm": True})):
        refused = await c.post(f"{API}/records", headers=mine, json=shared.payload("journal", title=title, data=data))
        assert refused.status_code == 422 and said in refused.text, (title, data, refused.text)
    for kind, data in (("question", {"false_alarm": True}), ("diaper", {"type": "wet", "false_alarm": True}), ("custom", {"label": "Shot", "false_alarm": True})):
        refused = await c.post(f"{API}/records", headers=mine, json=shared.payload(kind, data=data))
        assert refused.status_code == 422, (kind, refused.text)
    assert (await c.post(f"{API}/records", headers=mine, json=shared.payload("journal", data={"birth_step": "other", "water": {}, "false_alarm": "yes"}))).status_code == 422
    # Edited onto a step that isn't the water: refused too.
    step = await c.post(f"{API}/records", headers=mine, json=shared.payload("journal", title="Epidural", data={"birth_step": "other"}))
    assert step.status_code == 200, step.text
    edited = await c.patch(f"{API}/records/{step.json()['id']}", headers=mine, json={"revision": 1, "data": {"birth_step": "other", "false_alarm": True}})
    assert edited.status_code == 422, edited.text


def test_an_older_entry_hashes_as_before():
    from app.domains.baby.schemas import JournalData

    assert "birth_step" not in JournalData().model_dump(mode="json")
    assert "water" not in JournalData(birth_step="other").model_dump(mode="json")
    assert JournalData(birth_step="other", water={}).model_dump(mode="json") == JournalData(birth_step="other", water={}, false_alarm=False).model_dump(mode="json")
    assert "false_alarm" not in JournalData(birth_step="other", water={"amount": "gush"}).model_dump(mode="json")
