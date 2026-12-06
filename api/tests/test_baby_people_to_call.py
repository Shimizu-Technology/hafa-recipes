"""The family's people to call (#905): kept on the contacts record, made from the doctor and delivery until a list is
saved, and read back as those for every build before it."""
import json

import pytest
from pydantic import ValidationError

from app.domains.baby.contacts import made, older_fields, patched, relisted
from app.domains.baby.models import BabyMembership, BabySpaceMember
from app.domains.baby.schemas import CareContactsChange, PeopleToCall
from tests import test_baby_access as foundation
from tests import test_baby_integration as shared
from tests.test_baby_contacts import (
    CHANGE,
    FAMILY_RECORD,
    NOBODYS,
    SHEIH,
    both_parents,
    care,
    change,
    family_row,
    older,
    profiles,
    state,
)

baby_api, family = foundation.baby_api, foundation.family
needs_database = foundation.pytestmark
GMH = {"name": "Guam Memorial", "phone": "671-555-0103"}
# Leon's list, Dec 6: the clinic when unsure, Dr. Sheih for emergencies, and where they deliver with no call button.
CLINIC = {"id": "doctor", "name": "Dr. Sheih's clinic", "phone": "671-555-0100", "note": "Not sure if it's time, office hours", "call": True}
SHEIH_CELL = {"id": "doctor-after-hours", "name": "Dr. Sheih", "phone": "671-555-0199", "note": "Emergencies", "call": True}
HOSPITAL = {"id": "delivery", "name": "Guam Memorial", "phone": "671-555-0103", "note": "Where we're delivering", "call": False}


def people(*entries, sheet=()):
    return {"entries": list(entries), "call_sheet": list(sheet)}


@pytest.mark.parametrize("legacy", [
    {},
    {"doctor": SHEIH, "delivery": GMH},
    {"doctor": {"name": "Dr. Sheih", "after_hours_phone": "671-555-0199"}},
    {"doctor": {"name": "Dr. Sheih"}},
    {"doctor": {"phone": "671-555-0100"}},
    {"delivery": {**GMH, "after_hours_phone": "671-555-0104"}},
], ids=["nothing", "doctor and delivery", "after-hours only", "a name alone", "a number alone", "delivery after hours"])
def test_a_list_made_from_the_doctor_and_delivery_gives_them_back_whole(legacy):
    assert older_fields(made(legacy)) == legacy


def test_the_made_list_has_every_number_and_starts_the_contraction_timer_with_the_doctor():
    listed = made({"doctor": SHEIH, "delivery": GMH})
    assert [(one["id"], one["phone"], one["role"], one["call"]) for one in listed["entries"]] == [
        ("doctor", "671-555-0100", "doctor", True), ("doctor-after-hours", "671-555-0199", "doctor_after_hours", True),
        ("delivery", "671-555-0103", "delivery", True)]
    assert listed["call_sheet"] == ["doctor", "doctor-after-hours"]
    assert made({"delivery": GMH})["call_sheet"] == ["delivery"], "with no doctor, the delivery place, as before #905"


def test_a_name_without_a_number_is_listed_without_a_call_button():
    assert made({"doctor": {"name": "Dr. Sheih"}})["entries"] == [{"id": "doctor", "name": "Dr. Sheih", "note": "Office hours", "call": False, "role": "doctor"}]


def test_roles_stay_with_their_entries_and_the_doctor_and_delivery_follow_them():
    saved = relisted({"doctor": SHEIH, "delivery": GMH}, [HOSPITAL, SHEIH_CELL, CLINIC, {"id": "mom", "name": "Mom", "phone": "671-555-0150", "call": True}],
                     ["doctor", "doctor-after-hours"])
    assert [one.get("role") for one in saved["people"]["entries"]] == ["delivery", "doctor_after_hours", "doctor", None]
    assert {key: value for key, value in saved.items() if key != "people"} == {
        "doctor": {"name": "Dr. Sheih's clinic", "phone": "671-555-0100", "after_hours_phone": "671-555-0199"}, "delivery": GMH}
    # Removing the after-hours entry clears that number for an older build; a role isn't handed to someone else.
    fewer = relisted(saved, [CLINIC, {"id": "mom", "name": "Mom", "phone": "671-555-0150", "call": True}], [])
    assert {key: value for key, value in fewer.items() if key != "people"} == {"doctor": {"name": "Dr. Sheih's clinic", "phone": "671-555-0100"}}


def test_an_older_builds_change_lands_in_the_entry_it_means():
    saved = relisted({"doctor": SHEIH, "delivery": GMH}, [CLINIC, SHEIH_CELL, HOSPITAL], ["doctor", "doctor-after-hours"])
    renamed = patched(saved, {"doctor": {"name": "Sheih OB"}})
    assert [one["name"] for one in renamed["people"]["entries"]] == ["Sheih OB", "Dr. Sheih", "Guam Memorial"], "his own name stays"
    assert renamed["doctor"] == {"name": "Sheih OB", "phone": "671-555-0100", "after_hours_phone": "671-555-0199"}
    late = patched(saved, {"doctor": {"after_hours_phone": "671-555-0222"}})["people"]["entries"][1]
    assert late == {**SHEIH_CELL, "phone": "671-555-0222", "role": "doctor_after_hours"}
    # Clearing a contact clears its fields; the entry, its note and its place stay, and it comes back into the same one.
    cleared = patched(saved, {"delivery": None})
    assert cleared["people"]["entries"][2] == {"id": "delivery", "note": HOSPITAL["note"], "call": False, "role": "delivery"} and "delivery" not in cleared
    again = patched(cleared, {"delivery": {"name": "GMH", "phone": "671-555-0103"}})
    assert again["people"]["entries"][2] == {**HOSPITAL, "name": "GMH", "role": "delivery"}
    # A contact nobody holds the role for comes back as a new entry, at the end, off the call sheet.
    unheld = relisted(saved, [CLINIC, SHEIH_CELL], ["doctor"])
    added = patched(unheld, {"delivery": {"name": "GMH", "phone": "671-555-0103"}})
    assert added["people"]["entries"][-1] == {"id": "delivery", "name": "GMH", "phone": "671-555-0103", "note": "Where you plan to deliver",
                                              "call": True, "role": "delivery"}
    assert added["people"]["call_sheet"] == ["doctor"]


def test_an_older_build_clearing_a_number_keeps_the_entry_its_note_and_its_place():
    """A tagged doctor entry with a number and a note and no name: an older build clears the number."""
    listed = {"doctor": {"phone": "671-555-0100"}, "people": people({"id": "doctor", "phone": "671-555-0100", "note": "Clinic, office hours", "call": True, "role": "doctor"},
                                                                   sheet=["doctor"])}
    cleared = patched(listed, {"doctor": {"phone": None}})
    assert cleared["people"] == people({"id": "doctor", "note": "Clinic, office hours", "call": True, "role": "doctor"}, sheet=["doctor"])
    assert "doctor" not in cleared, "an older build sees no doctor"


def test_a_cleared_office_name_stays_cleared_and_a_whole_clear_empties_both_entries():
    office = {"id": "doctor", "name": "Clinic", "phone": "671-555-0100", "note": "Office hours", "call": True, "role": "doctor"}
    late = {"id": "doctor-after-hours", "name": "On-call", "phone": "671-555-0199", "note": "Nights", "call": True, "role": "doctor_after_hours"}
    listed = {"doctor": {"name": "Clinic", "phone": "671-555-0100", "after_hours_phone": "671-555-0199"}, "people": people(office, late, sheet=["doctor", "doctor-after-hours"])}
    renamed = patched(listed, {"doctor": {"name": None}})
    assert renamed["doctor"] == {"phone": "671-555-0100", "after_hours_phone": "671-555-0199"}, "no after-hours label in its place"
    assert renamed["people"]["entries"][1]["name"] == "On-call"
    # Builds 50 and 51 clearing the doctor whole: both entries lose their names and numbers, and keep the rest.
    cleared = patched(listed, {"doctor": None})
    assert "doctor" not in cleared
    assert cleared["people"] == people({"id": "doctor", "note": "Office hours", "call": True, "role": "doctor"},
                                       {"id": "doctor-after-hours", "note": "Nights", "call": True, "role": "doctor_after_hours"}, sheet=["doctor", "doctor-after-hours"])
    # With no office entry, the after-hours one still gives the doctor's name.
    assert older_fields(people({**late, "role": "doctor_after_hours"})) == {"doctor": {"name": "On-call", "after_hours_phone": "671-555-0199"}}


def test_same_named_entries_both_follow_an_older_rename():
    made_list = made({"doctor": SHEIH})
    renamed = patched({"doctor": SHEIH, "people": made_list}, {"doctor": {"name": "Dr. Sheih MD"}})
    assert [one["name"] for one in renamed["people"]["entries"]] == ["Dr. Sheih MD", "Dr. Sheih MD"]


@pytest.mark.parametrize(("listed", "why"), [
    (people(*({"id": f"p{n}", "name": f"P{n}", "call": False} for n in range(13))), "more than 12"),
    (people({"id": "a", "name": "A"}, {"id": "a", "name": "B"}), "the same id twice"),
    (people({"id": "a", "name": "A"}, sheet=["b"]), "someone not on the list"),
    (people({"id": "a", "name": "A"}, sheet=["a", "a"]), "someone twice on the sheet"),
    (people({"id": "a", "phone": "soon"}), "a number that can't be dialled"),
    (people({"id": "a", "name": "A", "note": "line\nbreak"}), "a note with a line break"),
    (people({"id": "a b", "name": "A"}), "an id with a space"),
    (people({"id": "a", "name": "GMH", "delivery": True}, {"id": "b", "name": "Naval", "delivery": True}), "two delivery places"),
    (people({"id": "a", "name": "GMH", "delivery": "yes"}), "a non-boolean delivery marker"),
])
def test_a_list_is_checked(listed, why):
    with pytest.raises(ValidationError):
        PeopleToCall.model_validate(listed)


def test_one_entry_can_be_marked_or_unmarked_as_the_delivery_place():
    marked = PeopleToCall.model_validate(people({"id": "gmh", "name": "Guam Memorial", "call": False, "delivery": True},
                                                {"id": "ob", "name": "Dr. Sheih", "call": True}))
    dumped = marked.model_dump(mode="json")
    saved = relisted({}, dumped["entries"], dumped["call_sheet"])
    assert saved["people"]["entries"] == [
        {"id": "gmh", "name": "Guam Memorial", "call": False, "delivery": True},
        {"id": "ob", "name": "Dr. Sheih", "call": True},
    ]
    # An older build (52-54) omits `delivery`; saving its payload keeps the stored delivery marker.
    old_build = PeopleToCall.model_validate(people({"id": "gmh", "name": "Guam Memorial", "call": False},
                                                   {"id": "ob", "name": "Dr. Sheih", "note": "Office", "call": True}))
    kept = relisted(saved, old_build.model_dump(mode="json")["entries"], old_build.model_dump(mode="json")["call_sheet"])
    assert kept["people"]["entries"] == [
        {"id": "gmh", "name": "Guam Memorial", "call": False, "delivery": True},
        {"id": "ob", "name": "Dr. Sheih", "note": "Office", "call": True},
    ]
    # Moving the marker to another entry clears the previously marked one even if its key is omitted.
    moved_implicit = PeopleToCall.model_validate(people({"id": "gmh", "name": "Guam Memorial", "call": False},
                                                        {"id": "ob", "name": "Dr. Sheih", "call": True, "delivery": True}))
    moved = relisted(kept, moved_implicit.model_dump(mode="json")["entries"], moved_implicit.model_dump(mode="json")["call_sheet"])
    assert moved["people"]["entries"] == [
        {"id": "gmh", "name": "Guam Memorial", "call": False},
        {"id": "ob", "name": "Dr. Sheih", "call": True, "delivery": True},
    ]
    # Explicit delivery=False clears the marker.
    cleared_in = PeopleToCall.model_validate(people({"id": "gmh", "name": "Guam Memorial", "call": False},
                                                    {"id": "ob", "name": "Dr. Sheih", "call": True, "delivery": False}))
    cleared = relisted(moved, cleared_in.model_dump(mode="json")["entries"], cleared_in.model_dump(mode="json")["call_sheet"])
    assert cleared["people"]["entries"] == [
        {"id": "gmh", "name": "Guam Memorial", "call": False},
        {"id": "ob", "name": "Dr. Sheih", "call": True},
    ]
    # Unmarking a legacy delivery entry stores delivery=False while preserving its role for older builds,
    # and an older build saving afterward keeps it unmarked.
    unmarked = PeopleToCall.model_validate(people({**HOSPITAL, "delivery": False}))
    dumped_unmarked = unmarked.model_dump(mode="json")
    saved_legacy = relisted({"delivery": GMH}, dumped_unmarked["entries"], dumped_unmarked["call_sheet"])
    assert saved_legacy["people"]["entries"] == [{**HOSPITAL, "delivery": False, "role": "delivery"}]
    legacy_after_old = relisted(saved_legacy, [{**HOSPITAL, "note": "Updated"}], [])
    assert legacy_after_old["people"]["entries"] == [{**HOSPITAL, "note": "Updated", "delivery": False, "role": "delivery"}]


def test_a_list_is_sent_on_its_own():
    base = {"space_id": None, "expected_epoch": None, "expected_revision": 0}
    with pytest.raises(ValidationError):
        CareContactsChange.model_validate({**base, "people": people({"id": "a", "name": "A"}), "doctor": SHEIH})
    with pytest.raises(ValidationError):
        CareContactsChange.model_validate({**base, "people": None})
    # A phone sends back the role it read; it never sets one.
    sent = CareContactsChange.model_validate({**base, "people": people({"id": "a", "name": "A", "role": "doctor"})})
    assert "role" not in sent.people.model_dump()["entries"][0]


@needs_database
@FAMILY_RECORD
async def test_existing_contacts_show_as_a_list_and_the_first_list_save_keeps_every_number(baby_api, family):
    kami, leon = await both_parents(baby_api, family)
    await change(baby_api, kami, 0, family, doctor=SHEIH, delivery=GMH)
    row = await family_row(baby_api, family)
    shown = (await state(baby_api))["care_contacts"]
    assert shown["people"] == made({"doctor": SHEIH, "delivery": GMH}) and "people" not in row.contacts, "nothing is rewritten until a list is saved"
    # Leon renames, rewrites the notes, turns off the hospital's call button and adds nobody.
    saved = await change(baby_api, leon, 1, family, people=people(CLINIC, SHEIH_CELL, HOSPITAL, sheet=["doctor", "doctor-after-hours"]))
    assert saved.status_code == 200, saved.text
    body = saved.json()
    assert body["revision"] == 2 and body["epoch"] == str(row.contacts_epoch)
    assert body["people"]["entries"] == [{**CLINIC, "role": "doctor"}, {**SHEIH_CELL, "role": "doctor_after_hours"}, {**HOSPITAL, "role": "delivery"}]
    assert body["contacts"] == {"doctor": {"name": "Dr. Sheih's clinic", "phone": "671-555-0100", "after_hours_phone": "671-555-0199"}, "delivery": GMH}
    assert (await state(baby_api, "other"))["care_contacts"] == body, "Kami sees it as he saved it"
    stored = (await family_row(baby_api, family)).contacts
    assert stored["people"] == body["people"] and {key: stored[key] for key in ("doctor", "delivery")} == body["contacts"]
    assert not any("contacts" in profile for profile in (await profiles(baby_api)).values()), "and it's in nobody's profile"


@needs_database
@FAMILY_RECORD
async def test_the_list_is_added_to_reordered_and_trimmed_against_its_revision(baby_api, family):
    kami, leon = await both_parents(baby_api, family)
    mom = {"id": "5f0c8a1e-mom", "name": "Mom", "phone": "671-555-0150", "note": "Rides", "call": True}
    first = await change(baby_api, kami, 0, family, people=people(CLINIC, mom, sheet=["doctor"]))
    assert first.status_code == 200 and [one.get("role") for one in first.json()["people"]["entries"]] == [None, None], \
        "nothing was saved before, so no entry stands for the doctor"
    assert first.json()["contacts"] == {}
    moved = (await change(baby_api, leon, 1, family, people=people(mom, CLINIC, sheet=["5f0c8a1e-mom", "doctor"]))).json()
    assert [one["id"] for one in moved["people"]["entries"]] == ["5f0c8a1e-mom", "doctor"] and moved["people"]["call_sheet"] == ["5f0c8a1e-mom", "doctor"]
    trimmed = (await change(baby_api, kami, 2, family, people=people(CLINIC, sheet=[]))).json()
    assert trimmed["people"] == people({**CLINIC}) and trimmed["revision"] == 3
    emptied = (await change(baby_api, kami, 3, family, people=people())).json()
    assert emptied["people"] == people() and emptied["contacts"] == {}, "an empty list stays empty; it isn't made again from nothing"


@needs_database
@FAMILY_RECORD
async def test_two_phones_saving_the_list_from_the_same_read_lose_nothing(baby_api, family):
    kami, leon = await both_parents(baby_api, family)
    await change(baby_api, kami, 0, family, people=people(CLINIC, SHEIH_CELL, sheet=["doctor"]))
    assert (await change(baby_api, kami, 1, family, people=people(CLINIC, SHEIH_CELL, HOSPITAL, sheet=["doctor"]))).status_code == 200
    stale = await change(baby_api, leon, 1, family, people=people(SHEIH_CELL, CLINIC, sheet=["doctor-after-hours"]))
    assert stale.status_code == 409
    detail = stale.json()["detail"]
    assert detail["code"] == "contacts_changed" and detail["revision"] == 2 and [one["id"] for one in detail["people"]["entries"]] == ["doctor", "doctor-after-hours", "delivery"]
    assert (await family_row(baby_api, family)).contacts_revision == 2, "nothing of his was applied"
    old_epoch = await change(baby_api, leon, 2, family, epoch="00000000-0000-0000-0000-000000000000", people=people(CLINIC))
    assert old_epoch.status_code == 409 and (await family_row(baby_api, family)).contacts_revision == 2


@needs_database
@FAMILY_RECORD
async def test_older_builds_keep_working_against_a_saved_list(baby_api, family):
    kami, leon = await both_parents(baby_api, family)
    await change(baby_api, kami, 0, family, doctor=SHEIH, delivery=GMH)
    await change(baby_api, kami, 1, family, people=people(CLINIC, SHEIH_CELL, HOSPITAL, sheet=["doctor", "doctor-after-hours"]))
    # Builds 50 and 51 read the doctor and delivery, and change one field of them.
    assert (await state(baby_api, "other"))["care_contacts"]["contacts"]["doctor"]["after_hours_phone"] == "671-555-0199"
    late = await change(baby_api, leon, 2, family, doctor={"after_hours_phone": "671-555-0222"})
    assert late.status_code == 200 and late.json()["people"]["entries"][1] == {**SHEIH_CELL, "phone": "671-555-0222", "role": "doctor_after_hours"}
    # Build 47 sends back its own copy, which is empty, so both fields are its change: the clinic's entry takes them.
    saved = await older(baby_api, leon, doctor={"name": "Sheih OB", "phone": "671-555-0111"})
    assert saved.status_code == 200 and saved.json() == {"doctor": {"name": "Sheih OB", "phone": "671-555-0111"}}, "its copy, which it shows"
    listed = (await state(baby_api, "other"))["care_contacts"]
    assert [(one["name"], one["phone"], one["note"]) for one in listed["people"]["entries"]] == [
        ("Sheih OB", "671-555-0111", CLINIC["note"]), ("Dr. Sheih", "671-555-0222", "Emergencies"), ("Guam Memorial", "671-555-0103", HOSPITAL["note"])]
    assert listed["people"]["call_sheet"] == ["doctor", "doctor-after-hours"] and listed["revision"] == 4
    cleared = await change(baby_api, kami, 4, family, delivery=None)
    assert cleared.json()["people"]["entries"][2] == {"id": "delivery", "note": HOSPITAL["note"], "call": False, "role": "delivery"}
    assert "delivery" not in cleared.json()["contacts"]
    # A newer build sends that emptied entry back as it is, and that's fine; someone new with nothing isn't.
    back = await change(baby_api, leon, 5, family, people=cleared.json()["people"])
    assert back.status_code == 200, back.text
    empty = await change(baby_api, leon, 6, family, people=people(*back.json()["people"]["entries"], {"id": "new", "note": "Spare"}))
    assert empty.status_code == 422 and (await family_row(baby_api, family)).contacts_revision == 6


CUSTOM = [{"id": f"p{n}", "name": f"Person {n}", "phone": f"671-555-02{n:02}", "call": True} for n in range(8)]


@needs_database
@FAMILY_RECORD
async def test_eight_people_she_added_plus_the_four_role_entries_and_no_more(baby_api, family):
    kami, leon = await both_parents(baby_api, family)
    full = await change(baby_api, kami, 0, family, people=people(*CUSTOM))
    assert full.status_code == 200, full.text
    ninth = await change(baby_api, kami, 1, family, people=people(*CUSTOM, {"id": "p8", "name": "Person 8", "call": False}))
    assert ninth.status_code == 422 and (await family_row(baby_api, family)).contacts_revision == 1
    # An older build adds a doctor: that's a role entry, so it's allowed beyond the eight.
    assert (await older(baby_api, leon, doctor={"name": "Dr. Sheih", "phone": "671-555-0100"})).status_code == 200
    listed = (await state(baby_api, "other"))["care_contacts"]
    assert len(listed["people"]["entries"]) == 9 and listed["people"]["entries"][-1]["role"] == "doctor"
    # Which a newer build can send back as it is, but not with a ninth of hers beside it.
    again = await change(baby_api, kami, 2, family, people=listed["people"])
    assert again.status_code == 200, again.text
    more = await change(baby_api, kami, 3, family, people=people(*again.json()["people"]["entries"], {"id": "p8", "name": "Person 8", "call": False}))
    assert more.status_code == 422


@needs_database
@FAMILY_RECORD
async def test_a_parents_own_list_seeds_the_family_with_the_others_numbers_added(baby_api, family):
    await both_parents(baby_api, family)
    own_list = {"doctor": {"name": "Dr. Sheih's clinic", "phone": "671-555-0100"},
                "people": people({**CLINIC, "role": "doctor"}, {"id": "mom", "name": "Mom", "phone": "671-555-0150", "call": True}, sheet=["doctor"])}
    async with baby_api.sessions() as db:
        for owner, contacts in (("owner", own_list), ("other", {"doctor": {"name": "Somebody else", "phone": "671-555-0001"}, "delivery": GMH})):
            member = await db.get(BabyMembership, owner)
            member.profile = {**member.profile, "contacts": contacts}
        await db.commit()
    shown = (await state(baby_api))["care_contacts"]
    assert [one["id"] for one in shown["people"]["entries"]] == ["doctor", "mom", "delivery"], "her list, and the delivery place it didn't have"
    assert shown["contacts"] == {"doctor": own_list["doctor"], "delivery": GMH}, "the list has the say on the doctor it holds"
    assert shown["revision"] == 0 and shown["seed"]


@needs_database
@FAMILY_RECORD
async def test_a_full_own_list_seeded_with_the_partners_doctor_stays_within_the_cap(baby_api, family):
    kami, _ = await both_parents(baby_api, family)
    async with baby_api.sessions() as db:
        for owner, contacts in (("owner", {"people": people(*CUSTOM, sheet=["p0"])}), ("other", {"doctor": SHEIH})):
            member = await db.get(BabyMembership, owner)
            member.profile = {**member.profile, "contacts": contacts}
        await db.commit()
    shown = (await state(baby_api, "other"))["care_contacts"]
    assert [one.get("role") for one in shown["people"]["entries"]] == [None] * 8 + ["doctor", "doctor_after_hours"]
    saved = await change(baby_api, kami, 0, family, people=shown["people"])
    assert saved.status_code == 200, saved.text


async def seed_with(baby_api, owners):
    async with baby_api.sessions() as db:
        for owner, contacts in owners:
            member = await db.get(BabyMembership, owner)
            member.profile = {**member.profile, "contacts": contacts}
        await db.commit()


@needs_database
@FAMILY_RECORD
async def test_a_seed_whose_role_id_is_taken_reads_the_same_every_time_and_saves(baby_api, family):
    """Leon's own list has someone he added under the id `doctor`; Kami's own doctor joins it in the family's seed."""
    kami, _ = await both_parents(baby_api, family)
    await seed_with(baby_api, (("owner", {"people": people({"id": "doctor", "name": "Mom", "phone": "671-555-0150", "call": True})}), ("other", {"doctor": SHEIH})))
    first, second = (await state(baby_api, "other"))["care_contacts"], (await state(baby_api, "other"))["care_contacts"]
    assert first["seed"] == second["seed"]
    assert [one["id"] for one in first["people"]["entries"]] == ["doctor", "doctor-legacy", "doctor-after-hours"]
    saved = await change(baby_api, kami, 0, family, people=first["people"])
    assert saved.status_code == 200, saved.text


@needs_database
@FAMILY_RECORD
async def test_a_seed_never_refills_a_contact_the_list_emptied_and_fills_one_it_never_had(baby_api, family):
    await both_parents(baby_api, family)
    emptied = {"people": people({"id": "doctor", "note": "Clinic", "call": True, "role": "doctor"}, sheet=["doctor"])}
    await seed_with(baby_api, (("owner", emptied), ("other", {"doctor": SHEIH, "delivery": GMH})))
    shown = (await state(baby_api, "other"))["care_contacts"]
    assert shown["people"]["entries"][0] == {"id": "doctor", "note": "Clinic", "call": True, "role": "doctor"}
    assert "doctor" not in shown["contacts"], "the list's emptied doctor stays empty"
    assert shown["contacts"]["delivery"] == GMH and shown["people"]["entries"][-1]["role"] == "delivery"


@needs_database
@FAMILY_RECORD
async def test_builds_50_and_51_clearing_the_doctor_leave_no_name_behind(baby_api, family):
    kami, _ = await both_parents(baby_api, family)
    await change(baby_api, kami, 0, family, doctor=SHEIH)
    await change(baby_api, kami, 1, family, people=people({**CLINIC, "name": "Clinic"}, {**SHEIH_CELL, "name": "On-call"}, sheet=["doctor", "doctor-after-hours"]))
    cleared = await change(baby_api, kami, 2, family, doctor=None)
    assert cleared.status_code == 200 and "doctor" not in cleared.json()["contacts"]
    assert cleared.json()["people"] == people({"id": "doctor", "note": CLINIC["note"], "call": True, "role": "doctor"},
                                              {"id": "doctor-after-hours", "note": "Emergencies", "call": True, "role": "doctor_after_hours"},
                                              sheet=["doctor", "doctor-after-hours"])


@needs_database
@FAMILY_RECORD
async def test_a_caregiver_and_a_parent_who_left_read_nobodys_list(baby_api, family):
    kami, leon = await both_parents(baby_api, family)
    await change(baby_api, kami, 0, family, people=people(CLINIC, SHEIH_CELL, HOSPITAL, sheet=["doctor"]))
    for role, status in (("caregiver", "active"), ("parent", "left")):
        async with baby_api.sessions() as db:
            member = await db.get(BabySpaceMember, (family, "owner"))
            member.role, member.status = role, status
            await db.commit()
        seen = await state(baby_api)
        assert care(seen) == NOBODYS and seen["care_contacts"]["people"] == people(), (role, status)
        assert "Emergencies" not in json.dumps(seen) and "Sheih" not in json.dumps(await state(baby_api, client=None))
        exported = await baby_api.client.get("/api/v1/baby/export", headers={"X-Baby-Client": "3"})
        assert exported.status_code == 200, (role, status, exported.text)
        assert "family_contacts" not in exported.json() and "Emergencies" not in exported.text, (role, status)
        assert (await change(baby_api, leon, 1, family, people=people(CLINIC))).status_code in (403, 409)
    assert (await family_row(baby_api, family)).contacts_revision == 1


@needs_database
async def test_her_own_list_saves_and_keeps_her_profile_readable(baby_api):
    c = baby_api.client
    await c.post("/api/v1/baby/bootstrap", headers=shared.GEN)
    saved = await change(baby_api, shared.GEN, 0, people=people(CLINIC, HOSPITAL, sheet=["doctor"]))
    assert saved.status_code == 200 and saved.json()["shared"] is False and saved.json()["contacts"] == {}
    seen = (await c.get("/api/v1/baby/bootstrap", headers=shared.GEN)).json()
    assert seen["care_contacts"]["people"]["entries"][0]["note"] == CLINIC["note"] and seen["contacts"] == {}, "a build before #875 sees only the doctor and delivery"
    exported = (await c.get("/api/v1/baby/export", headers={"X-Baby-Client": "3"})).json()
    assert exported["contacts"]["people"]["call_sheet"] == ["doctor"]
    refused = await c.patch(CHANGE, headers=shared.GEN, json={"space_id": None, "expected_epoch": None, "expected_revision": 1,
                                                                "people": people(CLINIC), "delivery": GMH})
    assert refused.status_code == 422


@needs_database
@FAMILY_RECORD
async def test_family_can_mark_one_delivery_place_with_name_only_and_unmark_legacy_entry(baby_api, family):
    kami, leon = await both_parents(baby_api, family)
    # Fresh family marks a name-only hospital (no phone, no call button).
    gmh = {"id": "gmh", "name": "Guam Memorial", "call": False, "delivery": True}
    ob = {"id": "ob", "name": "Dr. Sheih", "phone": "671-555-0100", "call": True}
    saved = await change(baby_api, kami, 0, family, people=people(ob, gmh, sheet=["ob"]))
    assert saved.status_code == 200, saved.text
    assert saved.json()["people"]["entries"] == [ob, gmh]
    seen = (await state(baby_api, "other"))["care_contacts"]["people"]["entries"]
    assert seen == [ob, gmh]
    # An older build (52-54) saves an unrelated edit without the `delivery` key: the marker survives.
    old_build = await change(baby_api, leon, 1, family, people=people({**ob, "note": "Office"}, {"id": "gmh", "name": "Guam Memorial", "call": False}, sheet=["ob"]))
    assert old_build.status_code == 200, old_build.text
    assert old_build.json()["people"]["entries"][1] == gmh
    # Marking two entries as delivery place is rejected.
    two = await change(baby_api, leon, 2, family, people=people({**ob, "note": "Office", "delivery": True}, gmh, sheet=["ob"]))
    assert two.status_code == 422 and (await family_row(baby_api, family)).contacts_revision == 2
    # Moving the marker to `ob` with an explicit false on `gmh` clears it. The omitted-key move is covered by the unit test above.
    moved = await change(baby_api, leon, 2, family, people=people({**ob, "note": "Office", "delivery": True}, {"id": "gmh", "name": "Guam Memorial", "call": False, "delivery": False}, sheet=["ob"]))
    assert moved.status_code == 200, moved.text
    assert moved.json()["people"]["entries"] == [{**ob, "note": "Office", "delivery": True}, {"id": "gmh", "name": "Guam Memorial", "call": False}]
    # Explicit delivery=False clears the marker.
    unmarked = await change(baby_api, leon, 3, family, people=people({**ob, "note": "Office", "delivery": False}, {"id": "gmh", "name": "Guam Memorial", "call": False}, sheet=["ob"]))
    assert unmarked.status_code == 200, unmarked.text
    assert "delivery" not in unmarked.json()["people"]["entries"][0]
    assert "delivery" not in unmarked.json()["people"]["entries"][1]
