"""J1b child details: what old clients can't lose, and what a bad value is told."""
from importlib import import_module
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text

from app.domains.baby.models import BabyChild, BabyMembership, BabySpaceMember
from app.domains.baby.runtime import verify_baby_schema
from tests import test_baby_access as foundation
from tests import test_baby_family_records as records
from tests import test_baby_integration as shared

baby_api, family, pytestmark = foundation.baby_api, foundation.family, foundation.pytestmark
CHILDREN = "/api/v1/baby/children"
FULL = {"sex": "girl", "weight_at_birth_g": 3402, "length_at_birth_cm": 50.8,
        "weeks_at_birth": 39, "feeding": "both", "tracking": {"diaper": True, "bottle": False}}


async def born_with_details(api, headers, details=FULL):
    identifier = str(uuid4())
    result = await api.client.post(CHILDREN, headers=headers, json={"id": identifier, "name": "Synthetic", "details": details})
    assert result.status_code == 200, result.text
    return identifier


async def test_returned_by_create_patch_list_bootstrap_and_export(baby_api):
    c = baby_api.client
    identifier = await born_with_details(baby_api, shared.GEN)
    plain = await c.post(CHILDREN, headers=shared.GEN, json={"name": "No details"})
    assert plain.status_code == 200 and plain.json()["details"] == {}
    listed = {row["id"]: row for row in (await c.get(CHILDREN)).json()["items"]}
    assert listed[identifier]["details"] == FULL
    booted = {row["id"]: row for row in (await c.post("/api/v1/baby/bootstrap")).json()["children"]}
    assert booted[identifier]["details"] == FULL
    exported = {row["id"]: row for row in (await c.get("/api/v1/baby/export")).json()["children"]}
    assert exported[identifier]["details"] == FULL


@pytest.mark.parametrize("client", [None, "2"])
@pytest.mark.parametrize("edit", [{"birth_date": "2026-11-01"}, {"name": "Renamed", "birth_date": "2026-11-01", "due_date": None}])
async def test_build_33_patch_without_details_keeps_them(baby_api, client, edit):
    h = {**shared.GEN, **({"X-Baby-Client": client} if client else {})}
    identifier = await born_with_details(baby_api, h)
    result = await baby_api.client.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 1, **edit})
    assert result.status_code == 200, result.text
    assert result.json()["birth_date"] == "2026-11-01" and result.json()["details"] == FULL
    assert result.json()["revision"] == 2
    assert (await baby_api.client.get(CHILDREN, headers=h)).json()["items"][0]["details"] == FULL


async def test_client_3_patch_without_details_keeps_them(baby_api, family):
    h = records.headers(family)
    identifier = await born_with_details(baby_api, h)
    result = await baby_api.client.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 1, "birth_date": "2026-11-01"})
    assert result.status_code == 200 and result.json()["details"] == FULL
    assert result.json()["space_id"] == str(family)


async def test_patch_changes_only_what_was_sent(baby_api):
    c = baby_api.client
    identifier = await born_with_details(baby_api, shared.GEN)
    result = await c.patch(f"{CHILDREN}/{identifier}", headers=shared.GEN, json={
        "revision": 1, "details": {"sex": None, "feeding": "bottle", "tracking": {"bottle": True, "sleep": False}}})
    assert result.status_code == 200, result.text
    expected = {key: value for key, value in FULL.items() if key != "sex"} | {
        "feeding": "bottle", "tracking": {"diaper": True, "bottle": True, "sleep": False}}
    assert result.json()["details"] == expected
    # A null `details` or an empty one is no change at all, not a wipe.
    for revision, body in ((2, None), (3, {})):
        result = await c.patch(f"{CHILDREN}/{identifier}", headers=shared.GEN, json={"revision": revision, "details": body})
        assert result.status_code == 200 and result.json()["details"] == expected


async def test_unknown_keys_are_ignored_not_rejected_or_kept(baby_api):
    h, c = shared.GEN, baby_api.client
    identifier = await born_with_details(baby_api, h, {"sex": "boy", "from_the_future": {"a": 1}})
    async with baby_api.sessions() as db:
        assert (await db.get(BabyChild, UUID(identifier))).details == {"sex": "boy"}
    result = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 1, "details": {"another": 1}})
    assert result.status_code == 200 and result.json()["details"] == {"sex": "boy"}


@pytest.mark.parametrize("details,detail", [
    ({"sex": "other"}, "Choose girl or boy, or leave it blank"),
    ({"weight_at_birth_g": 99}, "Enter a birth weight between 100 g and 10 kg"),
    ({"weight_at_birth_g": 10001}, "Enter a birth weight between 100 g and 10 kg"),
    ({"weight_at_birth_g": "3400"}, "Enter a birth weight between 100 g and 10 kg"),
    ({"weight_at_birth_g": True}, "Enter a birth weight between 100 g and 10 kg"),
    ({"length_at_birth_cm": 14.9}, "Enter a birth length between 15 and 80 cm"),
    ({"length_at_birth_cm": 80.1}, "Enter a birth length between 15 and 80 cm"),
    ({"weeks_at_birth": 19}, "Enter weeks at birth between 20 and 45"),
    ({"weeks_at_birth": 46}, "Enter weeks at birth between 20 and 45"),
    ({"feeding": "formula"}, "Choose nursing, bottle or both, or leave it blank"),
    ({"tracking": {"Diaper!": True}}, "A tracker setting could not be read"),
    ({"tracking": {"diaper": "yes"}}, "A tracker setting could not be read"),
    ({"tracking": {f"t{n}": True for n in range(41)}}, "A tracker setting could not be read"),
])
async def test_bad_values_get_a_plain_answer_and_change_nothing(baby_api, details, detail):
    c = baby_api.client
    result = await c.post(CHILDREN, headers=shared.GEN, json={"name": "Synthetic", "details": details})
    assert result.status_code == 422 and result.json()["detail"] == detail
    identifier = await born_with_details(baby_api, shared.GEN)
    result = await c.patch(f"{CHILDREN}/{identifier}", headers=shared.GEN, json={"revision": 1, "details": details})
    assert result.status_code == 422 and result.json()["detail"] == detail
    async with baby_api.sessions() as db:
        row = await db.get(BabyChild, UUID(identifier))
        assert row.revision == 1 and row.details == FULL


async def test_the_tracker_limit_holds_on_the_merged_map(baby_api):
    c, h = baby_api.client, shared.GEN
    first = {f"a{n}": True for n in range(40)}
    identifier = await born_with_details(baby_api, h, {"tracking": first})
    result = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 1, "details": {"tracking": {"one_more": True}}})
    assert result.status_code == 422 and result.json()["detail"] == "A tracker setting could not be read"
    async with baby_api.sessions() as db:
        row = await db.get(BabyChild, UUID(identifier))
        assert row.revision == 1 and row.details["tracking"] == first
    # Changing one already there is still fine at the limit.
    result = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 1, "details": {"tracking": {"a0": False}}})
    assert result.status_code == 200 and len(result.json()["details"]["tracking"]) == 40


async def test_birth_time_is_kept_again_and_checked(baby_api):
    """Leon's Nov 15 decision: the time of birth is recorded with the date, and it's optional."""
    identifier = await born_with_details(baby_api, shared.GEN, {"sex": "boy", "birth_time": "03:15"})
    async with baby_api.sessions() as db:
        assert (await db.get(BabyChild, UUID(identifier))).details == {"sex": "boy", "birth_time": "03:15"}
    refused = await baby_api.client.patch(f"{CHILDREN}/{identifier}", headers=shared.GEN,
                                          json={"revision": 1, "details": {"birth_time": "3:15 AM"}})
    assert refused.status_code == 422
    assert refused.json()["detail"] == "Enter the time of birth as hours and minutes, or leave it blank"
    cleared = await baby_api.client.patch(f"{CHILDREN}/{identifier}", headers=shared.GEN,
                                          json={"revision": 1, "details": {"birth_time": None}})
    assert cleared.status_code == 200 and cleared.json()["details"] == {"sex": "boy"}


async def test_length_keeps_one_decimal_and_a_whole_number_is_fine(baby_api):
    identifier = await born_with_details(baby_api, shared.GEN, {"length_at_birth_cm": 50})
    result = await baby_api.client.patch(f"{CHILDREN}/{identifier}", headers=shared.GEN,
                                         json={"revision": 1, "details": {"length_at_birth_cm": 50.8000001}})
    assert result.status_code == 200 and result.json()["details"] == {"length_at_birth_cm": 50.8}


async def test_a_retry_from_before_this_change_still_replays(baby_api):
    """Rows saved by older code hashed four fields. Their lost-response retries must not turn into conflicts."""
    from app.domains.baby.lifecycle import digest

    identifier = str(uuid4())
    body = {"id": identifier, "name": "Synthetic", "birth_date": None, "due_date": None}
    async with baby_api.sessions() as db:
        member = await db.get(BabyMembership, "owner")
        db.add(BabyChild(id=UUID(identifier), app_user_id="owner", space_id=member.personal_space_id, generation=1,
                         revision=1, name="Synthetic", creation_hash=digest(body)))
        await db.commit()
    result = await baby_api.client.post(CHILDREN, headers=shared.GEN, json={"id": identifier, "name": "Synthetic"})
    assert result.status_code == 200 and result.json()["details"] == {}
    # With details the answer has to match too: the same id for different details is a different save.
    other = await baby_api.client.post(CHILDREN, headers=shared.GEN, json={"id": identifier, "name": "Synthetic", "details": {"sex": "boy"}})
    assert other.status_code == 409


async def test_replay_with_the_same_details_returns_the_one_row(baby_api):
    h, c = shared.GEN, baby_api.client
    identifier = await born_with_details(baby_api, h)
    replay = await c.post(CHILDREN, headers=h, json={"id": identifier, "name": "Synthetic", "details": FULL})
    assert replay.status_code == 200 and replay.json()["revision"] == 1


async def test_removing_a_profile_erases_its_details(baby_api):
    identifier = await born_with_details(baby_api, shared.GEN)
    result = await baby_api.client.delete(f"{CHILDREN}/{identifier}?revision=1", headers=shared.GEN)
    assert result.status_code == 204
    async with baby_api.sessions() as db:
        row = await db.get(BabyChild, UUID(identifier))
        assert row.deleted_at and row.details == {} and row.name == ""


async def test_caregiver_cannot_change_details_but_reads_them(baby_api, family):
    c = baby_api.client
    identifier = await born_with_details(baby_api, records.headers(family))
    async with baby_api.sessions() as db:
        (await db.get(BabySpaceMember, (family, "other"))).role = "caregiver"
        await db.commit()
    h = records.headers(family, "other")
    result = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 1, "details": {"sex": "boy"}})
    assert result.status_code == 403
    assert (await c.get(CHILDREN, headers=h)).json()["items"][0]["details"] == FULL


async def test_the_shared_api_refuses_to_start_without_the_column(baby_api, monkeypatch):
    """Why #546 deploys only after 059 is applied: this stops every app on the API, Recipes and Workouts too."""
    monkeypatch.setattr("app.domains.baby.runtime.get_settings", lambda: baby_api.settings)
    await verify_baby_schema(baby_api.sessions)
    async with baby_api.engine.begin() as db:
        await db.execute(text("ALTER TABLE baby_children DROP COLUMN details"))
    with pytest.raises(RuntimeError, match="schema is incomplete"):
        await verify_baby_schema(baby_api.sessions)


async def test_create_family_carries_details_and_moved_answer_shows_them(baby_api):
    baby_api.settings.baby_family_enabled = baby_api.settings.baby_invites_enabled = True
    await import_module("migrations.058_contract_baby_spaces").run_migration(
        configured=baby_api.settings, migration_engine=baby_api.engine)
    async with baby_api.sessions() as db:
        personal = (await db.get(BabyMembership, "owner")).personal_space_id
    c, h = baby_api.client, records.headers(personal, generation=1)
    identifier = await born_with_details(baby_api, h)
    made = await c.post("/api/v1/baby/family/invites", headers=h, json={"publish_shared": True, "disclosure_version": 1})
    assert made.status_code == 201, made.text
    target = records.headers(made.json()["space_id"], generation=1)
    moved = {row["id"]: row for row in (await c.get(CHILDREN, headers=target)).json()["items"]}[identifier]
    assert moved["details"] == FULL and moved["space_id"] == made.json()["space_id"]
    stale = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 1, "name": "Stale"})
    assert stale.status_code == 409 and stale.json()["record"]["details"] == FULL
    edited = await c.patch(f"{CHILDREN}/{identifier}", headers=target, json={"revision": moved["revision"], "birth_date": "2026-11-01"})
    assert edited.status_code == 200 and edited.json()["details"] == FULL


async def test_changes_feed_shows_details_and_a_removed_child_gives_none(baby_api, family, monkeypatch):
    baby_api.client._transport.app.include_router(import_module("app.domains.baby.changes").router, prefix="/api/v1/baby")
    monkeypatch.setattr("app.domains.baby.changes.family_enabled", lambda: True, raising=False)
    c, h = baby_api.client, records.headers(family)
    identifier = await born_with_details(baby_api, h)
    page = (await c.get("/api/v1/baby/changes", headers=h)).json()
    items = [item for space in page["spaces"] if space["id"] == str(family) for item in space["items"]]
    assert next(item for item in items if item["id"] == identifier)["details"] == FULL
    assert (await c.delete(f"{CHILDREN}/{identifier}?revision=1", headers=h)).status_code == 204
    page = (await c.get("/api/v1/baby/changes", headers=h)).json()
    items = [item for space in page["spaces"] if space["id"] == str(family) for item in space["items"]]
    assert next(item for item in items if item["id"] == identifier) == {"id": identifier, "removed": True, "seq": items[-1]["seq"], "entity": "child"}


async def test_labor_rule_is_kept_replaced_whole_checked_and_cleared(baby_api):
    """Leon's Dec 7 decision (#979): her doctor's "when to go" numbers ride with the baby, so both parents' phones use them."""
    c, h = baby_api.client, shared.GEN
    rule = {"apart_min": 3, "long_min": 1, "hours": 1}
    identifier = await born_with_details(baby_api, h, {"sex": "girl", "labor_rule": rule})
    async with baby_api.sessions() as db:
        assert (await db.get(BabyChild, UUID(identifier))).details == {"sex": "girl", "labor_rule": rule}
    # A client that doesn't know the key, or sends other keys, can't lose it.
    kept = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 1, "details": {"sex": "boy"}})
    assert kept.status_code == 200 and kept.json()["details"]["labor_rule"] == rule
    # Sent again, it's replaced whole: no half of the old rule is left behind.
    changed = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 2, "details": {"labor_rule": {"apart_min": 4, "long_min": 2, "hours": 2}}})
    assert changed.status_code == 200 and changed.json()["details"]["labor_rule"] == {"apart_min": 4, "long_min": 2, "hours": 2}
    for bad in ({"apart_min": 1, "long_min": 1, "hours": 1}, {"apart_min": 16, "long_min": 1, "hours": 1}, {"apart_min": 5, "long_min": 0, "hours": 1},
                {"apart_min": 5, "long_min": 4, "hours": 1}, {"apart_min": 5, "long_min": 1, "hours": 5}, {"apart_min": "5", "long_min": 1, "hours": 1},
                {"apart_min": 5, "long_min": 1}, {"apart_min": 5, "long_min": 1, "hours": 1, "extra": 1}, "5-1-1",
                {"apart_min": True, "long_min": 1, "hours": 1}, {"apart_min": 5, "long_min": 1, "hours": True},
                {"apart_min": 5.5, "long_min": 1, "hours": 1}, {"apart_min": 5.0, "long_min": 1, "hours": 1}, {"apart_min": None, "long_min": 1, "hours": 1}):
        refused = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 3, "details": {"labor_rule": bad}})
        assert refused.status_code == 422, bad
        assert refused.json()["detail"] == "Choose contractions 2 to 15 minutes apart, lasting 1 to 3 minutes, for 1 to 4 hours"
    cleared = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 3, "details": {"labor_rule": None}})
    assert cleared.status_code == 200 and "labor_rule" not in cleared.json()["details"]


HOSPITAL = {"place": "Guam Memorial", "delivery": "c_section", "apgar_1": 8, "apgar_5": 9, "blood_type": "O+",
            "newborn_screening": True, "hearing": "passed", "vitamin_k": True, "hep_b": False,
            "discharge_weight_g": 3200, "discharge_date": "2026-12-12", "notes": "Jaundice check at 3 days.\nAll fine."}


async def test_hospital_details_are_kept_merged_field_by_field_checked_and_cleared(baby_api):
    """#986: what she copies from the hospital papers. An older build never sends it, so it can't lose it."""
    c, h = baby_api.client, shared.GEN
    identifier = await born_with_details(baby_api, h, {**FULL, "hospital": HOSPITAL})
    assert (await c.get(CHILDREN, headers=h)).json()["items"][0]["details"]["hospital"] == HOSPITAL
    # Build 61's profile edit and birth flow send only the keys they know.
    for revision, body in ((1, {"birth_date": "2026-12-10", "details": {"birth_time": "04:10", "weight_at_birth_g": 3300}}),
                           (2, {"name": "Renamed", "details": {"sex": "boy", "feeding": "nursing"}})):
        kept = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": revision, **body})
        assert kept.status_code == 200 and kept.json()["details"]["hospital"] == HOSPITAL
    # Merged field by field: a value sets one, null or a blank takes that one off, and the rest stay.
    changed = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 3, "details": {"hospital": {"place": "  Home  ", "apgar_1": None, "notes": " "}}})
    assert changed.status_code == 200
    assert changed.json()["details"]["hospital"] == {key: value for key, value in HOSPITAL.items() if key not in ("apgar_1", "notes")} | {"place": "Home"}
    for bad in ({"apgar_1": 11}, {"apgar_5": -1}, {"apgar_1": "8"}, {"apgar_1": True}, {"blood_type": "C+"}, {"delivery": "other"},
                {"hearing": "failed"}, {"vitamin_k": "yes"}, {"discharge_weight_g": 50}, {"discharge_weight_g": 3200.5},
                {"discharge_date": "12/12/2026"}, {"place": "x" * 121}, {"place": "a\nb"}, {"notes": "x" * 2001}, "Guam Memorial"):
        refused = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 4, "details": {"hospital": bad}})
        assert refused.status_code == 422, bad
        assert refused.json()["detail"].startswith("Check what you copied from the hospital papers")
    # An empty object changes nothing; only `hospital: null` clears it all.
    same = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 4, "details": {"hospital": {}}})
    assert same.status_code == 200 and same.json()["details"]["hospital"]["place"] == "Home"
    await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 5, "details": {"hospital": {"place": "Home"}}})
    cleared = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 6, "details": {"hospital": None}})
    assert cleared.status_code == 200 and "hospital" not in cleared.json()["details"]


async def test_hospital_details_leave_old_creation_hashes_alone(baby_api):
    """A build-61 retry of a create (no hospital key) still matches its row, and a create with one is its own save."""
    h, c = shared.GEN, baby_api.client
    identifier = await born_with_details(baby_api, h)
    replay = await c.post(CHILDREN, headers=h, json={"id": identifier, "name": "Synthetic", "details": FULL})
    assert replay.status_code == 200 and replay.json()["revision"] == 1
    other = await c.post(CHILDREN, headers=h, json={"id": identifier, "name": "Synthetic", "details": {**FULL, "hospital": {"place": "Home"}}})
    assert other.status_code == 409


async def test_caregiver_never_reads_the_hospital_details(baby_api, family, monkeypatch):
    baby_api.client._transport.app.include_router(import_module("app.domains.baby.changes").router, prefix="/api/v1/baby")
    monkeypatch.setattr("app.domains.baby.changes.family_enabled", lambda: True, raising=False)
    c = baby_api.client
    identifier = await born_with_details(baby_api, records.headers(family), {**FULL, "hospital": HOSPITAL})
    async with baby_api.sessions() as db:
        (await db.get(BabySpaceMember, (family, "other"))).role = "caregiver"
        await db.commit()
    parent, carer = records.headers(family), records.headers(family, "other")

    async def seen(headers):
        listed = (await c.get(CHILDREN, headers=headers)).json()["items"][0]["details"]
        booted = next(row for row in (await c.post("/api/v1/baby/bootstrap", headers=headers)).json()["children"] if row["id"] == identifier)["details"]
        page = (await c.get("/api/v1/baby/changes", headers=headers)).json()
        changed = next(item for space in page["spaces"] for item in space["items"] if item["id"] == identifier)["details"]
        return listed, booted, changed

    assert all(details == {**FULL, "hospital": HOSPITAL} for details in await seen(parent))
    assert all(details == FULL for details in await seen(carer))
    # Still parent-only to change, and a parent's later edit keeps it.
    assert (await c.patch(f"{CHILDREN}/{identifier}", headers=carer, json={"revision": 1, "details": {"hospital": None}})).status_code == 403
    edited = await c.patch(f"{CHILDREN}/{identifier}", headers=parent, json={"revision": 1, "details": {"sex": "boy"}})
    assert edited.status_code == 200 and edited.json()["details"]["hospital"] == HOSPITAL


async def test_a_moved_answer_never_shows_a_caregiver_the_hospital_details(baby_api, family):
    """#986 review: the 409 "moved" answer carries the row, so it must be the reader's view of it."""
    c = baby_api.client
    identifier = await born_with_details(baby_api, records.headers(family), {**FULL, "hospital": HOSPITAL})
    async with baby_api.sessions() as db:
        (await db.get(BabySpaceMember, (family, "other"))).role = "caregiver"
        personal = (await db.get(BabyMembership, "other")).personal_space_id
        await db.commit()
    mine = records.headers(personal, "other", generation=1)
    answers = [
        await c.patch(f"{CHILDREN}/{identifier}", headers=mine, json={"revision": 1, "name": "x"}),
        await c.delete(f"{CHILDREN}/{identifier}?revision=1", headers=mine),
        await c.post("/api/v1/baby/records", headers=mine, json=shared.payload("diaper", title="Diaper", body="", child_id=identifier, data={"type": "wet"})),
    ]
    for answer in answers:
        assert answer.status_code == 409 and answer.json()["code"] == "moved", answer.text
        assert "hospital" not in answer.json()["record"]["details"] and answer.json()["record"]["details"]["sex"] == "girl"
    # A parent's own moved answer still has it.
    async with baby_api.sessions() as db:
        own = (await db.get(BabyMembership, "owner")).personal_space_id
    parent = await c.patch(f"{CHILDREN}/{identifier}", headers=records.headers(own, generation=1), json={"revision": 1, "name": "x"})
    assert parent.status_code == 409 and parent.json()["record"]["details"]["hospital"] == HOSPITAL


async def test_a_stale_phone_changes_only_the_hospital_fields_it_sent(baby_api):
    """#986 round 4: merged on the server, so a phone without the other parent's answers can't wipe them."""
    c, h = baby_api.client, shared.GEN
    identifier = await born_with_details(baby_api, h, {"sex": "girl"})
    partner = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 1, "details": {"hospital": {"place": "GMH", "apgar_1": 8, "hep_b": False}}})
    assert partner.status_code == 200
    # Her phone never saw those: its change of one other field leaves them all.
    stale = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 2, "details": {"hospital": {"blood_type": "O+"}}})
    assert stale.json()["details"]["hospital"] == {"place": "GMH", "apgar_1": 8, "hep_b": False, "blood_type": "O+"}
    # A null takes off only that one field; a false stays a saved answer.
    one = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 3, "details": {"hospital": {"apgar_1": None}}})
    assert one.json()["details"]["hospital"] == {"place": "GMH", "hep_b": False, "blood_type": "O+"}
    # Details sent without hospital leave it as it is.
    other = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 4, "details": {"sex": "boy"}})
    assert other.json()["details"]["hospital"] == {"place": "GMH", "hep_b": False, "blood_type": "O+"}
    # Taking off the last field leaves no empty object behind.
    for revision, field in ((5, "place"), (6, "hep_b")):
        await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": revision, "details": {"hospital": {field: None}}})
    last = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 7, "details": {"hospital": {"blood_type": None}}})
    assert "hospital" not in last.json()["details"]


DOCTOR = {"name": "Dr. Cruz", "phone": "671-555-0100", "after_hours_phone": "671-555-0199"}


async def test_the_babys_doctor_keeps_an_after_hours_number(baby_api):
    """#893: the fever call dials it first. Saved with the office number, checked the same way, and cleared by null."""
    c, h = baby_api.client, shared.GEN
    identifier = await born_with_details(baby_api, h, {"doctor": DOCTOR})
    assert (await c.get(CHILDREN, headers=h)).json()["items"][0]["details"]["doctor"] == DOCTOR
    refused = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 1, "details": {"doctor": {**DOCTOR, "after_hours_phone": "call me"}}})
    assert refused.status_code == 422 and refused.json()["detail"].startswith("Check the doctor's name and number")
    cleared = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 1, "details": {"doctor": {**DOCTOR, "after_hours_phone": None}}})
    assert cleared.json()["details"]["doctor"] == {"name": "Dr. Cruz", "phone": "671-555-0100"}
    gone = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 2, "details": {"doctor": None}})
    assert "doctor" not in gone.json()["details"]


async def test_an_older_builds_doctor_save_keeps_the_after_hours_number(baby_api):
    """Builds 61-72 send the name and office number only. Their edit changes those and leaves the number they can't show."""
    c, h = baby_api.client, shared.GEN
    identifier = await born_with_details(baby_api, h, {"doctor": DOCTOR})
    older = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 1, "details": {"doctor": {"name": "Dr. Reyes", "phone": "671-555-0111"}}})
    assert older.status_code == 200, older.text
    assert older.json()["details"]["doctor"] == {"name": "Dr. Reyes", "phone": "671-555-0111", "after_hours_phone": "671-555-0199"}
    # Clearing the office number leaves the after-hours one.
    blanked = await c.patch(f"{CHILDREN}/{identifier}", headers=h, json={"revision": 2, "details": {"doctor": {"name": None, "phone": None}}})
    assert blanked.json()["details"]["doctor"] == {"after_hours_phone": "671-555-0199"}


async def test_a_caregiver_never_reads_the_doctors_after_hours_number(baby_api, family, monkeypatch):
    """Caregivers see nothing new: the office number, as before, and never the after-hours one, in any answer."""
    baby_api.client._transport.app.include_router(import_module("app.domains.baby.changes").router, prefix="/api/v1/baby")
    monkeypatch.setattr("app.domains.baby.changes.family_enabled", lambda: True, raising=False)
    c = baby_api.client
    identifier = await born_with_details(baby_api, records.headers(family), {**FULL, "doctor": DOCTOR})
    other = await born_with_details(baby_api, records.headers(family), {"doctor": {"after_hours_phone": "671-555-0199"}})
    async with baby_api.sessions() as db:
        (await db.get(BabySpaceMember, (family, "other"))).role = "caregiver"
        personal = (await db.get(BabyMembership, "other")).personal_space_id
        await db.commit()
    parent, carer = records.headers(family), records.headers(family, "other")

    async def seen(headers, child):
        listed = next(row for row in (await c.get(CHILDREN, headers=headers)).json()["items"] if row["id"] == child)["details"]
        booted = next(row for row in (await c.post("/api/v1/baby/bootstrap", headers=headers)).json()["children"] if row["id"] == child)["details"]
        page = (await c.get("/api/v1/baby/changes", headers=headers)).json()
        changed = next(item for space in page["spaces"] for item in space["items"] if item["id"] == child)["details"]
        return listed, booted, changed

    assert all(details == {**FULL, "doctor": DOCTOR} for details in await seen(parent, identifier))
    office = {**FULL, "doctor": {"name": "Dr. Cruz", "phone": "671-555-0100"}}
    assert all(details == office for details in await seen(carer, identifier))
    assert all(details == {} for details in await seen(carer, other))
    # Nor in a moved answer, which carries the row.
    mine = records.headers(personal, "other", generation=1)
    moved = await c.post("/api/v1/baby/records", headers=mine, json=shared.payload("diaper", title="Diaper", body="", child_id=identifier, data={"type": "wet"}))
    assert moved.status_code == 409 and moved.json()["record"]["details"] == office, moved.text
