"""D0: whose visit it is (`for_member`), the visit a follow-up came from (`from_visit`), and her own link to a family
visit (`own_event_id`), on every read, write, Ask and move path."""
from datetime import UTC
from types import SimpleNamespace
from uuid import uuid4

import pytest

from app.domains.baby import ask_tools
from app.domains.baby.access import access_for
from app.domains.baby.chat import retrieve
from app.domains.baby.models import BabyMembership, BabyRecord, BabySpace, BabySpaceMember
from app.domains.baby.schemas import ChatRequest
from tests import test_baby_access as foundation
from tests import test_baby_family_records as records
from tests import test_baby_integration as shared
from tests import test_baby_moves as moves

baby_api, family, pytestmark = foundation.baby_api, foundation.family, foundation.pytestmark
enabled = moves.enabled
API = "/api/v1/baby"
OWNER = {"X-Test-Owner": "owner", "X-Baby-Client": "3"}
OTHER = {"X-Test-Owner": "other", "X-Baby-Client": "3"}


async def post(c, headers, kind="event", **data):
    body = shared.payload(kind, title=f"{kind} words", data={"timezone": "Pacific/Guam", **data} if kind == "event" else data)
    result = await c.post(f"{API}/records", headers=headers, json=body)
    return body["id"], result


async def saved(c, headers, kind="event", **data):
    identifier, result = await post(c, headers, kind, **data)
    assert result.status_code == 200, result.text
    return identifier


async def stored(api, identifier):
    async with api.sessions() as db:
        return (await db.get(BabyRecord, identifier)).data


async def set_member(api, space, person, **values):
    async with api.sessions() as db:
        member = await db.get(BabySpaceMember, (space, person))
        for key, value in values.items():
            setattr(member, key, value)
        await db.commit()


async def personal_of(api, person):
    async with api.sessions() as db:
        return (await db.get(BabyMembership, person)).personal_space_id


async def test_both_fields_round_trip_and_an_older_builds_edit_keeps_them(baby_api, family):
    baby_api.settings.baby_new_kinds_enabled = True
    c, h = baby_api.client, records.headers(family)
    visit = await saved(c, h, category="appointment", for_member="other")
    follow = await saved(c, h, category="reminder", from_visit=visit)
    assert (await c.get(f"{API}/records/{visit}", headers=h)).json()["data"]["for_member"] == "other"
    assert (await c.get(f"{API}/records/{follow}", headers=h)).json()["data"]["from_visit"] == visit
    for identifier, key, value in ((visit, "for_member", "other"), (follow, "from_visit", visit)):
        # A build that never knew the field sends data without it.
        edited = await c.patch(f"{API}/records/{identifier}", headers=h,
                               json={"revision": 1, "data": {"timezone": "Pacific/Guam", "category": "appointment"}})
        assert edited.status_code == 200, edited.text
        assert edited.json()["data"][key] == value
    cleared = await c.patch(f"{API}/records/{visit}", headers=h, json={"revision": 2, "data": {
        "timezone": "Pacific/Guam", "category": "appointment", "for_member": None}})
    assert cleared.status_code == 200 and "for_member" not in cleared.json()["data"]
    _, itself = await post(c, h, category="reminder", from_visit=str(uuid4()))
    assert itself.status_code in {404, 422}


async def test_for_member_is_checked_only_when_sent_or_changed(baby_api, family):
    baby_api.settings.baby_new_kinds_enabled = True
    c, h = baby_api.client, records.headers(family)
    visit = await saved(c, h, category="appointment", for_member="other")
    await set_member(baby_api, family, "other", status="left")
    data = {"timezone": "Pacific/Guam", "category": "appointment"}
    # She left, and the visit still saves, with or without its unchanged value.
    assert (await c.patch(f"{API}/records/{visit}", headers=h, json={"revision": 1, "body": "Moved to 10"})).status_code == 200
    kept = await c.patch(f"{API}/records/{visit}", headers=h, json={"revision": 2, "data": {**data, "for_member": "other"}})
    assert kept.status_code == 200, kept.text
    for who in ("stranger", "owner"):
        changed = await c.patch(f"{API}/records/{visit}", headers=h, json={"revision": 3, "data": {**data, "for_member": who}})
        assert changed.status_code == (200 if who == "owner" else 422), changed.text
    assert (await post(c, h, category="appointment", for_member="other"))[1].status_code == 422
    personal = records.headers(await personal_of(baby_api, "owner"), generation=1)
    assert (await post(c, personal, category="appointment", for_member="owner"))[1].status_code == 200
    assert (await post(c, personal, category="appointment", for_member="other"))[1].status_code == 422


async def test_caregivers_never_read_or_set_visit_links(baby_api, family):
    baby_api.settings.baby_new_kinds_enabled = True
    c, h = baby_api.client, records.headers(family)
    child = str(uuid4())
    assert (await c.post(f"{API}/children", headers=h, json={"id": child, "name": "Kai"})).status_code == 200
    visit = await saved(c, h, category="appointment", for_member="owner")
    follow = await saved(c, h, category="reminder", from_visit=visit)
    plain = await saved(c, h, category="other")
    growth = shared.payload("growth", child_id=child, data={"weight": 4.1, "weight_unit": "kg", "event_id": visit})
    assert (await c.post(f"{API}/records", headers=h, json=growth)).status_code == 200
    shot = shared.payload("custom", title="MMR", child_id=child, data={"label": "Shot", "event_id": visit})
    assert (await c.post(f"{API}/records", headers=h, json=shot)).status_code == 200
    found = await c.get(f"{API}/search?q={visit}", headers=OWNER)
    assert {row["id"] for row in found.json()["items"]} == {follow, growth["id"], shot["id"]}
    on_visit = f"{API}/records?event_id={visit}"
    assert {row["id"] for row in (await c.get(on_visit, headers=h)).json()["items"]} == {growth["id"], shot["id"]}
    await set_member(baby_api, family, "other", role="caregiver")
    helper = records.headers(family, "other")
    # Nor listed by the visit, which would say the same thing.
    by_visit = await c.get(on_visit, headers=helper)
    assert by_visit.status_code == 200 and by_visit.json()["items"] == [], by_visit.text
    reads = {
        "records": await c.get(f"{API}/records", headers=helper),
        "one": await c.get(f"{API}/records/{follow}", headers=helper),
        "changes": await c.get(f"{API}/changes", headers=OTHER),
        "export": await c.get(f"{API}/export", headers=OTHER),
        "search": await c.get(f"{API}/search?q=words", headers=OTHER),
    }
    for name, result in reads.items():
        assert result.status_code == 200, (name, result.text)
        assert "from_visit" not in result.text and "for_member" not in result.text, name
    listed = {row["id"]: row for row in reads["records"].json()["items"]}
    assert follow in listed and "event_id" not in listed[growth["id"]]["data"]
    assert (await c.get(f"{API}/search?q={visit}", headers=OTHER)).json()["items"] == []
    # Never set, changed or cleared by a caregiver, on a visit, a follow-up or a plain event.
    for identifier, sent in ((follow, {"from_visit": plain}), (plain, {"from_visit": visit}), (visit, {"for_member": "other"})):
        refused = await c.patch(f"{API}/records/{identifier}", headers=helper, json={"revision": 1, "data": {
            "timezone": "Pacific/Guam", "category": "reminder", **sent}})
        assert refused.status_code == 403, (identifier, refused.text)
    assert (await c.patch(f"{API}/records/{follow}", headers=helper, json={"revision": 1, "data": {
        "timezone": "Pacific/Guam", "category": "reminder", "from_visit": None}})).status_code == 200
    assert (await stored(baby_api, follow))["from_visit"] == visit
    for sent in ({"from_visit": visit}, {"for_member": "owner"}):
        assert (await post(c, helper, category="reminder", **sent))[1].status_code == 403


async def test_her_own_link_needs_an_active_parent_of_the_visits_family(baby_api, family):
    baby_api.settings.baby_new_kinds_enabled = True
    c = baby_api.client
    mine = records.headers(await personal_of(baby_api, "owner"), generation=1)
    async with baby_api.sessions() as db:
        elsewhere = BabySpace(id=uuid4(), kind="family", generation=1, created_by="other")
        db.add(elsewhere)
        await db.flush()
        db.add(BabySpaceMember(space_id=elsewhere.id, app_user_id="other", role="parent"))
        await db.commit()
    theirs = await saved(c, records.headers(elsewhere.id, "other", 1), category="appointment")
    their_own = await saved(c, records.headers(await personal_of(baby_api, "other"), "other", 1), category="appointment")
    ours = await saved(c, records.headers(family), category="appointment")
    for visit in (theirs, their_own):
        _, refused = await post(c, mine, "journal", own_event_id=visit)
        assert refused.status_code == 422 and "same Baby space" not in refused.text
    # Her own logs keep one too, and no other custom log does.
    weight = await saved(c, mine, "custom", label="My weight", value=61, unit="kg", own_event_id=ours)
    assert (await c.get(f"{API}/records/{weight}", headers=mine)).json()["data"]["own_event_id"] == ours
    assert (await post(c, mine, "custom", label="Note", own_event_id=ours))[1].status_code == 422
    # Helping in the family, her own note may still keep its event (#1027), and her own numbers from it may not.
    await set_member(baby_api, family, "owner", role="caregiver")
    note = await saved(c, mine, "journal", just_me=True, own_event_id=ours)
    assert (await c.get(f"{API}/records/{note}", headers=mine)).json()["data"]["own_event_id"] == ours
    _, refused = await post(c, mine, "custom", label="My weight", value=61, unit="kg", own_event_id=ours)
    assert refused.status_code == 422 and "same Baby space" not in refused.text


@pytest.mark.parametrize("change", ["caregiver", "left", "deleted"])
async def test_her_link_goes_inert_on_every_read_path(baby_api, family, change):
    baby_api.settings.baby_new_kinds_enabled = True
    c = baby_api.client
    personal = await personal_of(baby_api, "owner")
    mine = records.headers(personal, generation=1)
    visit = await saved(c, records.headers(family), category="appointment")
    note = await saved(c, mine, "journal", just_me=True, own_event_id=visit)
    weight = await saved(c, mine, "custom", label="My weight", value=61, unit="kg", own_event_id=visit)

    async def reads():
        async with baby_api.sessions() as db:
            access = await access_for(db, "owner", client="3")
            asked = [item for focus in (note, weight) for item in (await retrieve(
                db, access, 1, ChatRequest(message="my weight", record_id=focus)))[0]]
            rows = [await db.get(BabyRecord, identifier) for identifier in (note, weight)]
            tools = SimpleNamespace(zone=UTC, user_id="owner", tracked={"records": {}}, citable={}, logged={}, notes={}, displays={})
            asked += await ask_tools.entries(tools, db, access, rows)
        return {
            "one": [(await c.get(f"{API}/records/{identifier}", headers=mine)).json() for identifier in (note, weight)],
            "list": (await c.get(f"{API}/records?kinds=journal&kinds=custom", headers=OWNER)).json()["items"],
            "visit": (await c.get(f"{API}/records?event_id={visit}", headers=OWNER)).json()["items"],
            "changes": (await c.get(f"{API}/changes", headers=OWNER)).json(),
            "export": (await c.get(f"{API}/export", headers=OWNER)).json()["records"],
            "search": (await c.get(f"{API}/search?q=words", headers=OWNER)).json()["items"],
            "ask": asked,
        }

    before = await reads()
    assert {row["id"] for row in before["visit"]} == {note, weight}
    assert all(row["data"]["own_event_id"] == visit for row in before["one"])
    for name in ("list", "changes", "export", "search"):
        assert str(before[name]).count("own_event_id") == 2, name
    assert [item["kind"] for item in before["ask"]] == ["journal", "custom", "journal", "custom"]
    assert all(visit in item["excerpt"] for item in before["ask"] if item["kind"] == "custom")
    if change == "deleted":
        assert (await c.delete(f"{API}/records/{visit}?revision=1", headers=records.headers(family, "other"))).status_code == 204
    else:
        await set_member(baby_api, family, "owner", **({"role": "caregiver"} if change == "caregiver" else {"status": "left"}))
    after = await reads()
    # A caregiver still reads her own note's event (#1027), never her own numbers' visit.
    kept = {note} if change == "caregiver" else set()
    assert {row["id"] for row in after["visit"]} == kept
    for name, result in after.items():
        assert str(result).count("own_event_id") == (0 if name == "ask" else len(kept)), name
    assert all(visit not in str(item["excerpt"]) for item in after["ask"])
    # Read as absent, and cleared by her next edit rather than refused, even one that makes it a log that can't keep one.
    edited = await c.patch(f"{API}/records/{note}", headers=mine, json={"revision": 1, "body": "Still mine"})
    assert edited.status_code == 200, edited.text
    assert ("own_event_id" in await stored(baby_api, note)) == (change == "caregiver")
    relabelled = await c.patch(f"{API}/records/{weight}", headers=mine, json={"revision": 1, "data": {"label": "Note", "value": 61, "unit": "kg"}})
    assert relabelled.status_code == 200, relabelled.text
    assert "own_event_id" not in await stored(baby_api, weight)


async def test_create_family_keeps_her_notes_and_logs_on_her_visit(baby_api, enabled):
    baby_api.settings.baby_new_kinds_enabled = True
    c, h = baby_api.client, records.headers(enabled, generation=1)
    visit = await saved(c, h, category="appointment")
    note = await saved(c, h, "journal", provenance="clinician_instruction", event_id=visit)
    weight = await saved(c, h, "custom", label="My weight", value=61, unit="kg", event_id=visit)
    question = await saved(c, h, "question", just_me=True, event_id=visit)
    family = await moves.family_for(baby_api, enabled)
    assert (await c.get(f"{API}/records/{visit}", headers=records.headers(family, generation=1))).json()["space_id"] == str(family)
    for identifier in (note, weight):
        data = (await c.get(f"{API}/records/{identifier}", headers=h)).json()["data"]
        assert data.get("own_event_id") == visit and "event_id" not in data
    assert "event_id" not in await stored(baby_api, question) and "own_event_id" not in await stored(baby_api, question)
    found = await c.get(f"{API}/records?event_id={visit}", headers=OWNER)
    assert {row["id"] for row in found.json()["items"]} == {note, weight}


async def test_create_family_or_deleting_the_visit_drops_a_follow_ups_visit(baby_api, enabled):
    # Only Create family moves an event: a Just me visit stays while its follow-up goes, and the other way round.
    baby_api.settings.baby_new_kinds_enabled = True
    c, h = baby_api.client, records.headers(enabled, generation=1)
    stays = await saved(c, h, category="appointment", just_me=True)
    goes = await saved(c, h, category="reminder", from_visit=stays)
    moving = await saved(c, h, category="appointment")
    kept = await saved(c, h, category="reminder", just_me=True, from_visit=moving)
    family = await moves.family_for(baby_api, enabled)
    for identifier in (goes, kept):
        data = await stored(baby_api, identifier)
        assert "from_visit" not in data and data["medical_visit"] is True
    async with baby_api.sessions() as db:
        assert (await db.get(BabyRecord, goes)).space_id == family and (await db.get(BabyRecord, kept)).space_id == enabled
    h = records.headers(family, generation=1)
    visit = await saved(c, h, category="appointment")
    follow = await saved(c, h, category="reminder", from_visit=visit)
    assert (await c.delete(f"{API}/records/{visit}?revision=1", headers=h)).status_code == 204
    data = await stored(baby_api, follow)
    assert "from_visit" not in data and data["medical_visit"] is True


async def test_the_moved_answer_reads_as_every_other_answer(baby_api, family):
    baby_api.settings.baby_new_kinds_enabled = True
    c, h = baby_api.client, records.headers(family)
    child = str(uuid4())
    assert (await c.post(f"{API}/children", headers=h, json={"id": child, "name": "Kai"})).status_code == 200
    visit = await saved(c, h, category="appointment", for_member="owner")
    growth = shared.payload("growth", child_id=child, data={"weight": 4.1, "weight_unit": "kg", "event_id": visit})
    assert (await c.post(f"{API}/records", headers=h, json=growth)).status_code == 200
    mine = records.headers(await personal_of(baby_api, "owner"), generation=1)
    weight = await saved(c, mine, "custom", label="My weight", value=61, unit="kg", own_event_id=visit)
    await set_member(baby_api, family, "other", role="caregiver")
    await set_member(baby_api, family, "owner", role="caregiver")
    edit = {"revision": 1, "body": "Elsewhere"}
    # A write sent to the wrong space answers with the record as this reader reads it.
    for identifier, headers in ((growth["id"], records.headers(await personal_of(baby_api, "other"), "other", 1)),
                                (visit, records.headers(await personal_of(baby_api, "other"), "other", 1)),
                                (weight, h)):
        moved = await c.patch(f"{API}/records/{identifier}", headers=headers, json=edit)
        assert moved.status_code == 409 and moved.json()["code"] == "moved", moved.text
        data = moved.json()["record"]["data"]
        assert not {"event_id", "for_member", "own_event_id"} & data.keys(), (identifier, data)


async def test_a_split_keeps_whose_visit_it_is_and_only_a_parent_changes_it(baby_api, family):
    baby_api.settings.baby_new_kinds_enabled = True
    c, h = baby_api.client, records.headers(family)
    repeat = {"timezone": "Pacific/Guam", "category": "other", "recurrence": {"frequency": "daily"}}
    series = await saved(c, h, **repeat, for_member="owner")

    def split(revision, **data):
        start = f"2026-10-{20 + revision}T12:00:00+10:00"
        event = shared.payload("event", occurred_at=start, data={**repeat, **data})
        return event["id"], {"revision": revision, "from_start": start, "event": event}

    # A parent naming someone who isn't a parent there is refused, as on an edit.
    _, body = split(1, for_member="stranger")
    assert (await c.post(f"{API}/events/{series}/split", headers=h, json=body)).status_code == 422
    await set_member(baby_api, family, "other", role="caregiver")
    helper = records.headers(family, "other")
    for sent in ({"for_member": "other"}, {"from_visit": series}):
        _, body = split(1, **sent)
        refused = await c.post(f"{API}/events/{series}/split", headers=helper, json=body)
        assert refused.status_code == 403, refused.text
    # Sending neither, a caregiver's split (or an older build's) keeps whose visit the new dates are.
    identifier, body = split(1)
    result = await c.post(f"{API}/events/{series}/split", headers=helper, json=body)
    assert result.status_code == 200, result.text
    assert (await stored(baby_api, identifier))["for_member"] == "owner"
    # A parent's split that leaves it out clears it: a visit made the baby's from here on isn't hers any more.
    async with baby_api.sessions() as db:
        revision = (await db.get(BabyRecord, identifier)).revision
    later, body = split(3)
    body["revision"] = revision
    cleared = await c.post(f"{API}/events/{identifier}/split", headers=h, json=body)
    assert cleared.status_code == 200, cleared.text
    assert "for_member" not in await stored(baby_api, later)


async def test_relabelling_her_log_so_it_cant_keep_the_link_clears_it(baby_api, family):
    # An edit that turns her weight into an entry that can't keep a visit link drops the link instead of being refused.
    baby_api.settings.baby_new_kinds_enabled = True
    c = baby_api.client
    personal = await personal_of(baby_api, "owner")
    mine = records.headers(personal, generation=1)
    visit = await saved(c, records.headers(family), category="appointment")
    weight = await saved(c, mine, "custom", label="My weight", value=61, unit="kg", own_event_id=visit)
    current = (await c.get(f"{API}/records/{weight}", headers=mine)).json()
    data = {key: value for key, value in current["data"].items() if key != "own_event_id"}
    edited = await c.patch(f"{API}/records/{weight}", headers=mine,
                           json={"revision": current["revision"], "data": {**data, "label": "Note"}})
    assert edited.status_code == 200, edited.text
    assert "own_event_id" not in await stored(baby_api, weight)
