"""The birth day's steps (Kami, Dec 9): journal entries a parent times as they happen, shared with the other parent, never a caregiver's."""
from tests import test_baby_access as foundation
from tests import test_baby_family_records as records
from tests import test_baby_integration as shared
from tests.test_baby_diaper_photos import make_caregiver
from tests.test_baby_family_attachments import upload  # noqa: F401 - pytest fixture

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
    assert "check" not in JournalData(birth_step="other").model_dump(mode="json")
    assert "sent_home" not in JournalData(birth_step="other").model_dump(mode="json")
    assert JournalData(birth_step="other", water={}).model_dump(mode="json") == JournalData(birth_step="other", water={}, false_alarm=False).model_dump(mode="json")
    assert "false_alarm" not in JournalData(birth_step="other", water={"amount": "gush"}).model_dump(mode="json")


async def test_a_check_keeps_dilation_range_effacement_station_and_weight_for_both_parents(baby_api, family):
    """Hospital check (Leon, Dec 12): dilation (single or range), effacement, station, her weight and note, shared between parents."""
    c, mine, theirs = baby_api.client, records.headers(family), records.headers(family, "other")
    saved = await c.post(
        f"{API}/records",
        headers=mine,
        json=shared.payload(
            "journal",
            title="Check",
            body="Still about 2-3cm dilated",
            data={
                "birth_step": "check",
                "check": {
                    "dilation_cm": 2,
                    "dilation_to_cm": 3,
                    "effacement_pct": 60,
                    "station": -1,
                    "weight": 189,
                    "weight_unit": "lb",
                },
            },
        ),
    )
    assert saved.status_code == 200, saved.text
    step = saved.json()
    assert step["data"]["birth_step"] == "check"
    assert step["data"]["check"] == {
        "dilation_cm": 2.0,
        "dilation_to_cm": 3.0,
        "effacement_pct": 60,
        "station": -1,
        "weight": 189.0,
        "weight_unit": "lb",
    }
    assert step["body"] == "Still about 2-3cm dilated"
    # The other parent sees the check, including her weight, by record and through sync.
    assert (await c.get(f"{API}/records/{step['id']}", headers=theirs)).json()["data"]["check"]["weight"] == 189.0
    assert (await changes_for(c, "other"))[step["id"]]["data"]["check"]["dilation_to_cm"] == 3.0
    # Half cm and kg work too.
    updated = await c.patch(
        f"{API}/records/{step['id']}",
        headers=mine,
        json={
            "revision": 1,
            "data": {
                "birth_step": "check",
                "check": {"dilation_cm": 2.5, "weight": 85.7, "weight_unit": "kg"},
            },
        },
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["data"]["check"] == {"dilation_cm": 2.5, "weight": 85.7, "weight_unit": "kg"}
    # An older build's edit (new time, note, or empty data) keeps both birth_step and check.
    older = await c.patch(
        f"{API}/records/{step['id']}",
        headers=theirs,
        json={"revision": 2, "occurred_at": "2026-12-12T13:05:00Z", "body": "Nurse rechecked", "data": {}},
    )
    assert older.status_code == 200, older.text
    assert older.json()["data"]["birth_step"] == "check"
    assert older.json()["data"]["check"] == {"dilation_cm": 2.5, "weight": 85.7, "weight_unit": "kg"}
    assert older.json()["body"] == "Nurse rechecked"
    # Explicit null clears check details while keeping the step.
    cleared = await c.patch(
        f"{API}/records/{step['id']}",
        headers=mine,
        json={"revision": 3, "data": {"birth_step": "check", "check": None}},
    )
    assert cleared.status_code == 200 and "check" not in cleared.json()["data"] and cleared.json()["data"]["birth_step"] == "check"


async def test_sent_home_and_admitted_keep_reasons_and_instructions_and_survive_older_edits(baby_api, family):
    c, mine, theirs = baby_api.client, records.headers(family), records.headers(family, "other")
    sent_home = await c.post(
        f"{API}/records",
        headers=mine,
        json=shared.payload(
            "journal",
            title="Sent home",
            body="Told to rest and hydrate",
            data={
                "birth_step": "sent_home",
                "sent_home": {
                    "reasons": ["not_dilated_enough", "contractions_slowed"],
                    "instructions": "  Come back when 5-1-1 or water breaks  ",
                },
            },
        ),
    )
    assert sent_home.status_code == 200, sent_home.text
    step = sent_home.json()
    assert step["data"]["birth_step"] == "sent_home"
    assert step["data"]["sent_home"] == {
        "reasons": ["not_dilated_enough", "contractions_slowed"],
        "instructions": "Come back when 5-1-1 or water breaks",
    }
    assert (await c.get(f"{API}/records/{step['id']}", headers=theirs)).json()["data"]["sent_home"]["instructions"] == "Come back when 5-1-1 or water breaks"
    # Older client omits sent_home and birth_step on edit: both are preserved.
    older = await c.patch(
        f"{API}/records/{step['id']}",
        headers=theirs,
        json={"revision": 1, "occurred_at": "2026-12-12T14:15:00Z", "data": {}},
    )
    assert older.status_code == 200, older.text
    assert older.json()["data"]["birth_step"] == "sent_home"
    assert older.json()["data"]["sent_home"]["reasons"] == ["not_dilated_enough", "contractions_slowed"]
    # Staying (admitted) saves and survives older edits too.
    admitted = await c.post(
        f"{API}/records",
        headers=mine,
        json=shared.payload("journal", title="Staying (admitted)", body="Room 412", data={"birth_step": "admitted"}),
    )
    assert admitted.status_code == 200 and admitted.json()["data"]["birth_step"] == "admitted", admitted.text
    admitted_old = await c.patch(
        f"{API}/records/{admitted.json()['id']}",
        headers=theirs,
        json={"revision": 1, "body": "Moved to L&D room 412", "data": {}},
    )
    assert admitted_old.status_code == 200 and admitted_old.json()["data"]["birth_step"] == "admitted"


async def test_a_caregiver_never_sees_checks_weight_or_visit_outcomes(baby_api, family):
    c, mine, theirs = baby_api.client, records.headers(family), records.headers(family, "other")
    created = []
    for title, data in (
        ("Check", {"birth_step": "check", "check": {"dilation_cm": 2, "dilation_to_cm": 3, "weight": 189, "weight_unit": "lb"}}),
        ("Sent home", {"birth_step": "sent_home", "sent_home": {"reasons": ["not_dilated_enough"], "instructions": "Come back when 5-1-1"}}),
        ("Staying (admitted)", {"birth_step": "admitted"}),
    ):
        res = await c.post(f"{API}/records", headers=mine, json=shared.payload("journal", title=title, body="Private to parents", data=data))
        assert res.status_code == 200, res.text
        created.append(res.json()["id"])
    await make_caregiver(baby_api, family)
    listed = (await c.get(f"{API}/records", headers=theirs)).json()["items"]
    listed_ids = {item["id"] for item in listed}
    changed = await changes_for(c, "other")
    for record_id in created:
        assert (await c.get(f"{API}/records/{record_id}", headers=theirs)).status_code != 200
        assert record_id not in listed_ids
        assert record_id not in changed


async def test_a_caregiver_cannot_read_a_check_photo_attachment(baby_api, family, upload):  # noqa: F811
    c, mine, theirs = baby_api.client, records.headers(family), records.headers(family, "other")
    photo_id = await upload()
    saved = await c.post(
        f"{API}/records",
        headers=mine,
        json=shared.payload(
            "journal",
            title="Check",
            body="Monitor strip",
            data={"birth_step": "check", "check": {"dilation_cm": 3}, "attachment_ids": [photo_id]},
        ),
    )
    assert saved.status_code == 200, saved.text
    # The other parent can read the photo and its metadata.
    assert (await c.get(f"{API}/attachments/{photo_id}", headers=theirs)).status_code == 200
    assert (await c.get(f"{API}/attachments/{photo_id}/metadata", headers=theirs)).status_code == 200
    # Once demoted to caregiver, attachment reads are denied.
    await make_caregiver(baby_api, family)
    assert (await c.get(f"{API}/attachments/{photo_id}", headers=theirs)).status_code != 200
    assert (await c.get(f"{API}/attachments/{photo_id}/metadata", headers=theirs)).status_code != 200
    assert (await c.get(f"{API}/attachments/{photo_id}/thumbnail", headers=theirs)).status_code != 200


async def test_check_and_sent_home_validation(baby_api, family):
    c, mine = baby_api.client, records.headers(family)
    bad_cases = (
        ({"birth_step": "check", "check": {"dilation_cm": 2.3}}, "whole or half"),
        ({"birth_step": "check", "check": {"dilation_cm": 11}}, "dilation_cm"),
        ({"birth_step": "check", "check": {"dilation_to_cm": 3}}, "lower dilation"),
        ({"birth_step": "check", "check": {"dilation_cm": 3, "dilation_to_cm": 3}}, "higher"),
        ({"birth_step": "check", "check": {"dilation_cm": 4, "dilation_to_cm": 2}}, "higher"),
        ({"birth_step": "check", "check": {"dilation_cm": True}}, "Enter a number"),
        ({"birth_step": "check", "check": {"effacement_pct": 110}}, "effacement_pct"),
        ({"birth_step": "check", "check": {"station": 6}}, "station"),
        ({"birth_step": "check", "check": {"weight": 189}}, "unit"),
        ({"birth_step": "check", "check": {"weight": 0, "weight_unit": "lb"}}, "weight"),
        ({"birth_step": "other", "check": {"dilation_cm": 2}}, "Only a check step"),
        ({"check": {"dilation_cm": 2}}, "Only a check step"),
        ({"birth_step": "sent_home", "sent_home": {"reasons": ["tired"]}}, "reasons"),
        ({"birth_step": "sent_home", "sent_home": {"reasons": ["other", "other"]}}, "once"),
        ({"birth_step": "other", "sent_home": {"reasons": ["other"]}}, "Only a sent-home step"),
        ({"sent_home": {"reasons": ["other"]}}, "Only a sent-home step"),
    )
    for data, expected in bad_cases:
        refused = await c.post(f"{API}/records", headers=mine, json=shared.payload("journal", data=data))
        assert refused.status_code == 422 and expected in refused.text, (data, refused.text)
    for data in ({"birth_step": "check", "check": {"dilation_cm": 2}}, {"birth_step": "sent_home", "sent_home": {"reasons": ["other"]}}):
        refused = await c.post(f"{API}/records", headers=mine, json=shared.payload("question", title="Ask", data=data))
        assert refused.status_code == 422, (data, refused.text)
