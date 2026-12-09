"""A note kept to herself from a family visit keeps that visit for her own phone, and the family never holds or reads it."""
from app.domains.baby.models import BabyMembership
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
    note = shared.payload("journal", body="Kept to myself", data={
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
