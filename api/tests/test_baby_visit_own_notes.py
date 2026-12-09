"""A note kept to herself from a family visit keeps that visit for her own phone, and the family never holds or reads it."""
import pytest

from app.domains.baby.models import BabyMembership, BabySpaceMember
from tests import test_baby_access as foundation
from tests import test_baby_family_records as records
from tests import test_baby_integration as shared
from tests import test_baby_moves as moves

baby_api, family, pytestmark = foundation.baby_api, foundation.family, foundation.pytestmark
enabled = moves.enabled
API = "/api/v1/baby"


async def visit_and_note(baby_api, family):
    baby_api.settings.baby_new_kinds_enabled = True
    c = baby_api.client
    async with baby_api.sessions() as db:
        personal = (await db.get(BabyMembership, "owner")).personal_space_id
    visit = shared.payload("event", title="Checkup", data={"timezone": "Pacific/Guam", "category": "appointment"})
    assert (await c.post(API + "/records", headers=records.headers(family), json=visit)).status_code == 200
    note = shared.payload("journal", title="Kept to myself", body="Kept to myself", data={
        "provenance": "clinician_instruction", "just_me": True, "own_event_id": visit["id"]})
    saved = await c.post(API + "/records", headers=records.headers(personal, generation=1), json=note)
    assert saved.status_code == 200, saved.text
    assert saved.json()["space_id"] == str(personal) and saved.json()["data"]["own_event_id"] == visit["id"]
    return personal, visit, note


async def test_only_she_reads_her_own_note_with_the_visit(baby_api, family):
    c = baby_api.client
    _, visit, note = await visit_and_note(baby_api, family)
    shared_note = shared.payload("journal", body="For both of us", data={"provenance": "clinician_instruction", "event_id": visit["id"]})
    assert (await c.post(API + "/records", headers=records.headers(family), json=shared_note)).status_code == 200
    url = f"{API}/records?kinds=journal&event_id={visit['id']}"
    mine = await c.get(url, headers=records.headers(family))
    assert mine.status_code == 200
    assert {row["id"] for row in mine.json()["items"]} == {note["id"], shared_note["id"]}
    theirs = await c.get(url, headers=records.headers(family, "other"))
    assert [row["id"] for row in theirs.json()["items"]] == [shared_note["id"]]
    assert (await c.get(f"{API}/records/{note['id']}", headers=records.headers(family, "other"))).status_code in {403, 404}


async def test_an_older_build_editing_it_keeps_the_link(baby_api, family):
    personal, visit, note = await visit_and_note(baby_api, family)
    edited = await baby_api.client.patch(f"{API}/records/{note['id']}", headers=records.headers(personal, generation=1),
                                         json={"revision": 1, "body": "Reworded", "data": {"provenance": "clinician_instruction", "just_me": True}})
    assert edited.status_code == 200, edited.text
    assert edited.json()["data"]["own_event_id"] == visit["id"]


async def test_the_family_never_holds_one(baby_api, family):
    c = baby_api.client
    _, visit, _ = await visit_and_note(baby_api, family)
    note = shared.payload("journal", data={"own_event_id": visit["id"]})
    assert (await c.post(API + "/records", headers=records.headers(family), json=note)).status_code == 422



async def test_moving_it_to_the_family_drops_the_link(baby_api, enabled):
    baby_api.settings.baby_new_kinds_enabled = True
    c, family = baby_api.client, await moves.family_for(baby_api, enabled)
    visit = shared.payload("event", data={"timezone": "Pacific/Guam", "category": "appointment"})
    assert (await c.post(API + "/records", headers=records.headers(family, generation=1), json=visit)).status_code == 200
    note = shared.payload("journal", data={"just_me": True, "own_event_id": visit["id"]})
    assert (await c.post(API + "/records", headers=records.headers(enabled, generation=1), json=note)).status_code == 200
    moved = await c.post(f"{API}/records/{note['id']}/move", headers=records.headers(enabled, generation=1),
                         json={"space_id": str(family), "revision": 1})
    assert moved.status_code == 200, moved.text
    assert "own_event_id" not in moved.json()["data"]


def ids(rows):
    return {row["id"] for row in rows}


@pytest.mark.parametrize("role", ["parent", "caregiver"])
async def test_no_one_else_reads_it_anywhere(baby_api, family, role):
    c = baby_api.client
    _, visit, note = await visit_and_note(baby_api, family)
    async with baby_api.sessions() as db:
        (await db.get(BabySpaceMember, (family, "other"))).role = role
        await db.commit()
    other = records.headers(family, "other")
    reads = {
        "visit": await c.get(f"{API}/records?kinds=journal&event_id={visit['id']}", headers=other),
        "search": await c.get(f"{API}/search?q=myself", headers=other),
        "export": await c.get(f"{API}/export", headers={"X-Test-Owner": "other", "X-Baby-Client": "3"}),
        "changes": await c.get(f"{API}/changes", headers={"X-Test-Owner": "other", "X-Baby-Client": "3"}),
    }
    for name, result in reads.items():
        assert result.status_code == 200, (name, result.text)
        assert note["id"] not in result.text and "own_event_id" not in result.text, name
    # She still finds it, with its link, in her own search and export.
    mine = {"X-Test-Owner": "owner", "X-Baby-Client": "3"}
    assert note["id"] in ids((await c.get(f"{API}/search?q=myself", headers=mine)).json()["items"])
    exported = {row["id"]: row for row in (await c.get(f"{API}/export", headers=mine)).json()["records"]}
    assert exported[note["id"]]["data"]["own_event_id"] == visit["id"]


async def test_a_caregiver_keeps_her_note_but_not_a_link_to_a_family_visit(baby_api, family):
    # Only an active parent links a note to a family visit (D0). A build from before it saves the note again without
    # the link when this is refused, as long as the refusal isn't the related-space one.
    c = baby_api.client
    _, visit, _ = await visit_and_note(baby_api, family)
    async with baby_api.sessions() as db:
        (await db.get(BabySpaceMember, (family, "other"))).role = "caregiver"
        theirs = (await db.get(BabyMembership, "other")).personal_space_id
        await db.commit()
    note = shared.payload("journal", data={"just_me": True, "own_event_id": visit["id"]})
    refused = await c.post(f"{API}/records", headers=records.headers(theirs, "other", 1), json=note)
    assert refused.status_code == 422 and "same Baby space" not in refused.text
    bare = {**note, "data": {"just_me": True}}
    assert (await c.post(f"{API}/records", headers=records.headers(theirs, "other", 1), json=bare)).status_code == 200
    # Never in the family, even from a caregiver.
    assert (await c.post(f"{API}/records", headers=records.headers(family, "other"), json=shared.payload("journal", data={"own_event_id": visit["id"]}))).status_code in {403, 422}


async def test_it_stays_hers_and_editable_after_the_visit_is_deleted(baby_api, family):
    c = baby_api.client
    personal, visit, note = await visit_and_note(baby_api, family)
    gone = await c.delete(f"{API}/records/{visit['id']}?revision=1", headers=records.headers(family))
    assert gone.status_code == 204, gone.text
    # The link goes inert with the visit (D0): read as absent, and cleared by her next edit.
    edited = await c.patch(f"{API}/records/{note['id']}", headers=records.headers(personal, generation=1), json={"revision": 1, "body": "Still mine"})
    assert edited.status_code == 200, edited.text
    assert edited.json()["body"] == "Still mine" and "own_event_id" not in edited.json()["data"]
    found = await c.get(f"{API}/records?kinds=journal&event_id={visit['id']}", headers=records.headers(personal, generation=1))
    assert ids(found.json()["items"]) == set()


async def test_only_a_note_keeps_one(baby_api, family):
    c = baby_api.client
    personal, visit, note = await visit_and_note(baby_api, family)
    # A question shares a note's fields, and still can't hold her own visit link, made or edited.
    question = shared.payload("question", data={"own_event_id": visit["id"]})
    assert (await c.post(API + "/records", headers=records.headers(personal, generation=1), json=question)).status_code == 422
    plain = shared.payload("question", data={})
    assert (await c.post(API + "/records", headers=records.headers(personal, generation=1), json=plain)).status_code == 200
    edited = await c.patch(f"{API}/records/{plain['id']}", headers=records.headers(personal, generation=1), json={"revision": 1, "data": {"own_event_id": visit["id"]}})
    assert edited.status_code == 422
