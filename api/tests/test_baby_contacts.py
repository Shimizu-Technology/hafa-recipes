"""Her doctor, the baby's doctor and where she plans to deliver: what keeps them, who reads them, and that a model gets only the baby's doctor's name."""
import asyncio
import importlib
import json
import re
from datetime import UTC, datetime
from importlib import import_module
from pathlib import Path
from uuid import uuid4
from zoneinfo import ZoneInfo

import pytest
from pydantic import ValidationError
from sqlalchemy import select, text

from app.domains.baby.chat import context_pack
from app.domains.baby.contacts import FAMILY
from app.domains.baby.models import BabyChild, BabyMembership, BabySpaceMember
from app.domains.baby.router import child_details
from app.domains.baby.runtime import BabyWorker
from app.domains.baby.schemas import (
    SERVER_PROFILE_FIELDS,
    CareContact,
    CareLine,
    ChatRequest,
    Profile,
    ProfilePatch,
)
from tests import test_baby_access as foundation
from tests import test_baby_family_records as records
from tests import test_baby_integration as shared
from tests.test_baby_ask_research import research_bodies, research_call, search_reply
from tests.test_baby_ask_v2 import HEADERS, answered, enable, stub, tool_call  # noqa: F401

baby_api, family = foundation.baby_api, foundation.family
needs_database = foundation.pytestmark
CONTACTS, CHILDREN, PROFILE = "/api/v1/baby/profile/contacts", "/api/v1/baby/children", "/api/v1/baby/profile"
HER_DOCTOR = {"name": "HER_DOCTOR_NAME", "phone": "671-555-0101"}
BABY_DOCTOR = {"name": "BABY_DOCTOR_NAME", "phone": "(671) 555-0102"}
DELIVERY = {"name": "DELIVERY_PLACE_NAME", "phone": "+1 671 555 0103"}
PRIVATE = ("HER_DOCTOR_NAME", "BABY_DOCTOR_NAME", "DELIVERY_PLACE_NAME", "555-0101", "555-0102", "555-0103")
# A parent's Ask may read the baby's doctor's name (Leon, Dec 20), and no number or other contact.
NEVER_TO_ASK = tuple(word for word in PRIVATE if word != "BABY_DOCTOR_NAME")


@pytest.mark.parametrize("phone", [
    "671-555-0100", "(671) 555-0100", "+1 671 555 0100", "6715550100", "555-0100", "671.555.0100", "671-555-0100 ext 12", "671-555-0100 x12", "+1-800-555-0199",
    "671-555-0100 #12", "671-555-0100,12",
])
def test_every_layout_of_a_real_number_is_kept_as_she_typed_it(phone):
    assert CareContact(phone=f"  {phone} ").phone == phone


# The same pairs are in baby-mobile/lib/contacts.test.ts, so the app and the API agree.
@pytest.mark.parametrize(("copied", "kept"), [
    ("671\u2011555\u20110100", "671-555-0100"),  # nonbreaking hyphens
    ("671\u2013555\u20140100", "671-555-0100"),  # en and em dashes
    ("671\u2212555\uff0d0100", "671-555-0100"),  # minus and full-width hyphen
    ("671\u00a0555\u202f0100", "671 555 0100"),  # nonbreaking spaces
    ("\u202a+1 671 555 0100\u202c", "+1 671 555 0100"),  # a contact card's direction marks
    ("\ufeff671-555\u200b-0100", "671-555-0100"),  # invisible marks
    ("\uff16\uff17\uff11-555-0100", "671-555-0100"),  # full-width digits
    ("671-555-0100\n", "671-555-0100"),  # a line break at the end of what was copied
])
def test_what_comes_with_a_copied_number_is_cleaned_up(copied, kept):
    assert CareContact(phone=copied).phone == kept


@pytest.mark.parametrize("phone", [
    "12345", "call the office", "671-555-0100; drop", "tel:6715550100", "1" * 16, "1-800-FLOWERS",
    "671\n555\n0100", "671\t555\t0100", "671-555\x00-0100", "671-555-0100\u2028x12",
    "\u0666\u0667\u0661-555-0100",  # digits the phone's dialler wouldn't get
])
def test_what_cant_be_dialled_is_refused(phone):
    with pytest.raises(ValidationError):
        CareContact(phone=phone)


@pytest.mark.parametrize("name", ["Dr.\x00Cruz", "Dr.\nCruz", "Dr.\tCruz", "Dr.\u2028Cruz"])
def test_a_name_with_control_characters_is_refused(name):
    with pytest.raises(ValidationError):
        CareContact(name=name)


def test_blank_is_nothing_and_a_name_alone_is_fine():
    assert CareContact(name="  ", phone=" ").model_dump() == {"name": None, "phone": None}
    assert CareContact(name="Dr. Cruz").model_dump() == {"name": "Dr. Cruz", "phone": None}


def test_an_after_hours_number_is_checked_like_the_office_one():
    assert CareLine(phone="671-555-0100", after_hours_phone=" 671\u2011555\u20110199 ").after_hours_phone == "671-555-0199"
    assert CareLine(after_hours_phone=" ").model_dump() == {"name": None, "phone": None, "after_hours_phone": None}
    with pytest.raises(ValidationError):
        CareLine(after_hours_phone="call the cell")
    assert "after_hours_phone" not in CareContact.model_fields, "a baby's doctor, and the older save, keep the shape every build sends"


def test_child_details_keep_a_doctor_through_anything_that_doesnt_mention_one():
    stored = {"doctor": BABY_DOCTOR, "sex": "girl"}
    assert child_details(stored, {"feeding": "both", "sex": "boy"})["doctor"] == BABY_DOCTOR
    assert child_details(stored, {"doctor": {"name": "New", "phone": ""}})["doctor"] == {"name": "New"}
    assert "doctor" not in child_details(stored, {"doctor": None})
    assert "doctor" not in child_details(stored, {"doctor": {"name": " ", "phone": ""}})


def test_contacts_are_never_in_the_profile_a_phone_reads_and_echoes():
    assert "contacts" in SERVER_PROFILE_FIELDS and "contacts" not in ProfilePatch.model_fields
    stored = Profile(contacts={"doctor": HER_DOCTOR})
    assert stored.model_dump()["contacts"] == {"doctor": HER_DOCTOR}, "a profile save has to carry them along"
    assert "contacts" not in stored.model_dump(exclude=SERVER_PROFILE_FIELDS)


# Every module that reads these fields, each for a reason that isn't a model: new code that reads them has to be added here.
READERS = {
    "router": "bootstrap, children and export",
    "contacts": "the family's record or her own, read back in bootstrap, both saves and export",
    "schemas": "where they're defined",
    "access": "a moved row's reply to the app",
    "changes": "/changes, which returns child_response",
    "push_worker": "Expo's own ticket `details`",
    "family_news": "a birth's time, on the recipient's own Today; never a lock screen or a model",
    "ask_profile": "Ask's allow-list of profile answers, which takes the doctor's name, never a number, and leaves the hospital papers out",
    "today": "a shared Today save's reply to the app, which is child_response",
}


def test_only_the_known_modules_read_these_fields():
    folder = Path(import_module("app.domains.baby").__file__).parent
    readers = {path.stem for path in folder.rglob("*.py")
               if re.search(r"""\.details\b|["']details["']|["']contacts["']|\bchild_response\b""", path.read_text())}
    assert readers == set(READERS)


@needs_database
async def test_saving_merges_clears_and_is_refused_kindly(baby_api):
    c = baby_api.client
    assert (await c.post("/api/v1/baby/bootstrap", headers=shared.GEN)).json()["contacts"] == {}
    assert (await c.patch(CONTACTS, headers=shared.GEN, json={"doctor": HER_DOCTOR})).json() == {"doctor": HER_DOCTOR}
    both = (await c.patch(CONTACTS, headers=shared.GEN, json={"delivery": {**DELIVERY, "extra": "ignored"}})).json()
    assert both == {"doctor": HER_DOCTOR, "delivery": DELIVERY}
    assert (await c.patch(CONTACTS, headers=shared.GEN, json={"doctor": {"name": "", "phone": ""}})).json() == {"delivery": DELIVERY}
    assert (await c.patch(CONTACTS, headers=shared.GEN, json={"delivery": None})).json() == {}
    refused = await c.patch(CONTACTS, headers=shared.GEN, json={"doctor": {"phone": "soon"}})
    assert refused.status_code == 422 and (await c.get("/api/v1/baby/bootstrap", headers=shared.GEN)).json()["contacts"] == {}
    assert (await c.patch(CONTACTS, headers={"X-Baby-Generation": "9"}, json={"doctor": HER_DOCTOR})).status_code == 409


@needs_database
@pytest.mark.parametrize("client", [None, "2", "3"])
async def test_an_older_phone_saving_its_cached_profile_loses_nothing(baby_api, client):
    """Build 38 sends back all of the profile it read, less the epoch. The API refuses a key it doesn't know."""
    c = baby_api.client
    headers = {**shared.GEN, **({"X-Baby-Client": client} if client else {})}
    if client == "3":
        async with baby_api.sessions() as db:
            await c.post("/api/v1/baby/bootstrap", headers=shared.GEN)
            headers["X-Baby-Space"] = str((await db.get(BabyMembership, "owner")).personal_space_id)
    await c.post("/api/v1/baby/bootstrap", headers=headers)
    assert (await c.patch(CONTACTS, headers=headers, json={"doctor": HER_DOCTOR, "delivery": DELIVERY})).status_code == 200
    cached = (await c.get("/api/v1/baby/bootstrap", headers=headers)).json()["profile"]
    assert not any(word in json.dumps(cached) for word in PRIVATE)
    cached.pop("auto_process_epoch")
    saved = await c.patch(PROFILE, headers=headers, json={**cached, "display_name": "Kami", "ai_consent": False})
    assert saved.status_code == 200, saved.text
    state = (await c.get("/api/v1/baby/bootstrap", headers=headers)).json()
    assert state["profile"]["display_name"] == "Kami" and state["contacts"] == {"doctor": HER_DOCTOR, "delivery": DELIVERY}


@needs_database
async def test_an_older_phone_saving_a_baby_loses_no_doctor(baby_api):
    c = baby_api.client
    child = (await c.post(CHILDREN, headers=shared.GEN, json={"name": "Noa", "details": {"doctor": BABY_DOCTOR, "sex": "girl"}})).json()
    assert child["details"]["doctor"] == BABY_DOCTOR
    edited = await c.patch(f"{CHILDREN}/{child['id']}", headers=shared.GEN, json={"revision": child["revision"], "name": "Noa", "details": {"feeding": "both", "tracking": {"diaper": True}}})
    assert edited.status_code == 200 and edited.json()["details"]["doctor"] == BABY_DOCTOR
    bad = await c.patch(f"{CHILDREN}/{child['id']}", headers=shared.GEN, json={"revision": edited.json()["revision"], "details": {"doctor": {"phone": "soon"}}})
    assert bad.status_code == 422 and "digits" in bad.json()["detail"]
    bad = await c.patch(f"{CHILDREN}/{child['id']}", headers=shared.GEN, json={"revision": edited.json()["revision"], "details": {"doctor": {"name": "Dr.\x00Cruz"}}})
    assert bad.status_code == 422, "a NUL would otherwise reach the database"


@needs_database
async def test_her_doctor_stays_hers_and_the_babys_doctor_goes_with_the_baby(baby_api, family):
    c = baby_api.client
    mine, theirs = records.headers(family), {**records.headers(family, "other"), "X-Baby-Generation": "1"}
    async with baby_api.sessions() as db:
        (await db.get(BabySpaceMember, (family, "other"))).role = "caregiver"
        await db.commit()
    await c.post("/api/v1/baby/bootstrap", headers={"X-Baby-Client": "3"})
    async with baby_api.sessions() as db:
        personal = (await db.get(BabyMembership, "owner")).personal_space_id
    assert (await c.patch(CONTACTS, headers=records.headers(personal, generation=1), json={"doctor": HER_DOCTOR, "delivery": DELIVERY})).status_code == 200
    child = await c.post(CHILDREN, headers=mine, json={"name": "Noa", "details": {"doctor": BABY_DOCTOR}})
    assert child.status_code == 200, child.text
    reader = {"X-Test-Owner": "other", "X-Baby-Client": "3"}
    state = (await c.post("/api/v1/baby/bootstrap", headers=reader)).json()
    assert state["contacts"] == {}
    assert [one["details"]["doctor"] for one in state["children"]] == [BABY_DOCTOR]
    assert "HER_DOCTOR_NAME" not in json.dumps(state) and "DELIVERY_PLACE_NAME" not in json.dumps(state)
    exported = (await c.get("/api/v1/baby/export", headers=reader)).json()
    assert exported["contacts"] == {} and "HER_DOCTOR_NAME" not in json.dumps(exported)
    assert "BABY_DOCTOR_NAME" in json.dumps(exported)
    # A caregiver reads it and doesn't change it.
    assert (await c.patch(f"{CHILDREN}/{child.json()['id']}", headers=records.headers(family, "other"), json={"revision": 1, "details": {"doctor": None}})).status_code == 403
    assert (await c.patch(CONTACTS, headers={**theirs, "X-Baby-Space": str(family), "X-Baby-Generation": "7"}, json={"doctor": DELIVERY})).status_code == 200
    assert (await c.get("/api/v1/baby/bootstrap", headers={"X-Baby-Client": "3"})).json()["contacts"]["doctor"] == HER_DOCTOR, "their own, and not hers"
    own = (await c.get("/api/v1/baby/export", headers={"X-Baby-Client": "3"})).json()
    assert own["contacts"] == {"doctor": HER_DOCTOR, "delivery": DELIVERY}


@needs_database
async def test_erasing_takes_them_with_it(baby_api):
    c = baby_api.client
    await c.post("/api/v1/baby/bootstrap", headers=shared.GEN)
    await c.patch(CONTACTS, headers=shared.GEN, json={"doctor": HER_DOCTOR})
    child = (await c.post(CHILDREN, headers=shared.GEN, json={"name": "Noa", "details": {"doctor": BABY_DOCTOR}})).json()
    # Removing one baby clears that baby's.
    assert (await c.delete(f"{CHILDREN}/{child['id']}?revision={child['revision']}", headers=shared.GEN)).status_code == 204
    async with baby_api.sessions() as db:
        assert (await db.scalars(select(BabyChild).where(BabyChild.id == child["id"]))).one().details == {}
    assert (await c.delete("/api/v1/baby/data?generation=1", headers=shared.GEN)).status_code == 200
    async with baby_api.sessions() as db:
        assert (await db.get(BabyMembership, "owner")).profile == {}


@needs_database
async def test_ask_context_carries_the_babys_doctors_name_and_nothing_else(baby_api):
    c = baby_api.client
    await c.post("/api/v1/baby/bootstrap", headers=shared.GEN)
    await c.patch(CONTACTS, headers=shared.GEN, json={"doctor": HER_DOCTOR, "delivery": DELIVERY})
    await c.post(CHILDREN, headers=shared.GEN, json={"name": "Noa", "due_date": "2026-12-10", "details": {"doctor": BABY_DOCTOR}})
    async with baby_api.sessions() as db:
        pack = await context_pack(db, "owner", 1, ChatRequest(message="Hi"), ZoneInfo("Pacific/Guam"))
    assert pack["children"][0]["name"] == "Noa"
    assert pack["children"][0]["profile"] == {"doctor_name": "BABY_DOCTOR_NAME"}
    assert not any(word in json.dumps(pack, default=str) for word in NEVER_TO_ASK)


def clean(captured, never=PRIVATE):
    """Every request captured, safety checks included, with none of the values in any of them."""
    every = [*captured.sent, *captured.checks]
    assert not any(word in json.dumps(body) for body in every for word in never)
    return every


async def all_saved(baby_api, headers):
    c = baby_api.client
    await enable(baby_api)
    await c.patch(CONTACTS, headers=headers, json={"doctor": HER_DOCTOR, "delivery": DELIVERY})
    await c.post(CHILDREN, headers=headers, json={"name": "Noa", "due_date": "2026-12-10", "details": {"doctor": BABY_DOCTOR}})


@needs_database
@pytest.mark.parametrize("headers", [shared.GEN, HEADERS], ids=["old path", "new Ask"])
async def test_ask_sends_the_babys_doctors_name_and_never_a_number(baby_api, stub, headers):  # noqa: F811
    """A whole question at the HTTP layer. On the new Ask the model also reads the baby's profile through its own tool, and searches."""
    await all_saved(baby_api, headers)
    stub.replies = [tool_call("baby_profile", "{}"), research_call(), search_reply(), answered("Noa is due in December.")]
    reply = await baby_api.client.post("/api/v1/baby/chat", headers=headers, json={"request_id": str(uuid4()), "message": "Who is my baby's doctor?", "ask_v2": True})
    assert reply.status_code == 200, reply.text
    every = clean(stub, NEVER_TO_ASK)
    assert "BABY_DOCTOR_NAME" in json.dumps(stub.sent)
    assert "BABY_DOCTOR_NAME" not in json.dumps([*stub.checks, *research_bodies(stub)]), "only the answer needs it"
    assert stub.checks, "the safety check is a model request too"
    assert any("Noa" in json.dumps(body) for body in every), "what the model was told about her baby is in here"
    if headers is HEADERS:
        assert research_bodies(stub), "the search is a model request too"


@needs_database
async def test_processing_a_saved_post_carries_none_of_them(baby_api, stub):  # noqa: F811
    await all_saved(baby_api, shared.GEN)
    body = {"id": str(uuid4()), "text": "A_SYNTHETIC_POST about sleep", "topics": ["Saved"]}
    assert (await baby_api.client.post("/api/v1/baby/imports", headers=shared.GEN, json=body)).status_code == 200
    assert await BabyWorker(baby_api.sessions).tick()
    every = clean(stub)
    assert any("A_SYNTHETIC_POST" in json.dumps(request) for request in every), "the post itself did reach the model"



SHEIH = {"name": "Dr. Sheih", "phone": "671-555-0100", "after_hours_phone": "671-555-0199"}
CHANGE = "/api/v1/baby/care-contacts"
# Migration 069 applied: the family's record is in use.
FAMILY_RECORD = pytest.mark.parametrize("baby_api", [69], indirect=True)


async def both_parents(baby_api, family):
    """Kami ("other") and Leon ("owner"), both parents of one family, each bootstrapped on a family build."""
    for owner in ("owner", "other"):
        await baby_api.client.post("/api/v1/baby/bootstrap", headers={"X-Test-Owner": owner, "X-Baby-Client": "3"})
    return records.headers(family, "other"), records.headers(family)


async def state(baby_api, owner="owner", client="3"):
    headers = {"X-Test-Owner": owner, **({"X-Baby-Client": client} if client else {})}
    return (await baby_api.client.get("/api/v1/baby/bootstrap", headers=headers)).json()


SHOWN = object()


async def change(baby_api, headers, revision, space=None, seed=None, epoch=SHOWN, **contacts):
    """With the epoch, and at revision 0 the seed, this phone was shown: what bootstrap shows it now, unless the test says."""
    shown = (await state(baby_api, headers.get("X-Test-Owner", "owner")))["care_contacts"]
    if revision == 0 and seed is None:
        seed = shown.get("seed")
    body = {"space_id": str(space) if space else None, "expected_epoch": shown.get("epoch") if epoch is SHOWN else epoch,
            "expected_revision": revision, **contacts, **({"seed": seed} if seed else {})}
    return await baby_api.client.patch(CHANGE, headers=headers, json=body)


def care(seen):
    """What a newer build reads: whose record, its revision and contacts. Before the first save there's a seed too."""
    return {key: seen["care_contacts"][key] for key in ("space_id", "revision", "shared", "contacts")}


NOBODYS = {"space_id": None, "revision": 0, "shared": False, "contacts": {}}


def but_people(body):
    """A save's reply without the people to call, which test_baby_people_to_call.py checks."""
    return {key: value for key, value in body.items() if key != "people"}


async def profiles(baby_api):
    async with baby_api.sessions() as db:
        return {row.app_user_id: row.profile for row in await db.scalars(select(BabyMembership))}


async def family_row(baby_api, family):
    async with baby_api.engine.connect() as connection:
        return (await connection.execute(text("SELECT contacts, contacts_revision, contacts_epoch FROM baby_spaces WHERE id = :id"),
                                         {"id": family})).one()


@needs_database
@FAMILY_RECORD
async def test_a_number_kami_saves_is_on_leons_phone_and_in_nobodys_profile(baby_api, family):
    kami, _ = await both_parents(baby_api, family)
    saved = await change(baby_api, kami, 0, family, doctor=SHEIH, delivery=DELIVERY)
    assert saved.status_code == 200, saved.text
    epoch = str((await family_row(baby_api, family)).contacts_epoch)
    assert but_people(saved.json()) == {"space_id": str(family), "epoch": epoch, "revision": 1, "shared": True, "contacts": {"doctor": SHEIH, "delivery": DELIVERY}}
    leon = await state(baby_api)
    assert leon["care_contacts"] == saved.json()
    for client in ("3", "2", None):
        assert (await state(baby_api, client=client))["contacts"] == {}, "builds 47 and 49 show his own copy, which is what they send back"
    assert not any("contacts" in profile for profile in (await profiles(baby_api)).values())
    assert (await family_row(baby_api, family)).contacts == {"doctor": SHEIH, "delivery": DELIVERY}


@needs_database
@FAMILY_RECORD
async def test_two_phones_saving_from_the_same_read_lose_nothing(baby_api, family):
    kami, leon = await both_parents(baby_api, family)
    await change(baby_api, kami, 0, family, doctor={"name": "Dr. Sheih", "phone": "671-555-0100"})
    # Both read revision 1. Kami changes the office number; Leon, from that same read, adds only the after-hours one.
    assert (await change(baby_api, kami, 1, family, doctor={"phone": "671-555-0111"})).json()["revision"] == 2
    stale = await change(baby_api, leon, 1, family, doctor={"after_hours_phone": "671-555-0199"})
    assert stale.status_code == 409
    assert but_people(stale.json()["detail"]) == {"code": "contacts_changed", "space_id": str(family), "epoch": str((await family_row(baby_api, family)).contacts_epoch),
                                      "revision": 2, "shared": True,
                                      "contacts": {"doctor": {"name": "Dr. Sheih", "phone": "671-555-0111"}}}
    assert (await family_row(baby_api, family)).contacts_revision == 2, "nothing of his was applied"
    again = await change(baby_api, leon, 2, family, doctor={"after_hours_phone": "671-555-0199"})
    assert again.json()["contacts"] == {"doctor": {"name": "Dr. Sheih", "phone": "671-555-0111", "after_hours_phone": "671-555-0199"}}
    # One field cleared, then the whole contact.
    assert (await change(baby_api, kami, 3, family, doctor={"after_hours_phone": None})).json()["contacts"]["doctor"] == {"name": "Dr. Sheih", "phone": "671-555-0111"}
    assert (await change(baby_api, kami, 4, family, doctor=None)).json()["contacts"] == {}
    # A save aimed at someone else's record, or her own, is turned down the same way.
    assert (await change(baby_api, kami, 5, None, doctor=SHEIH)).status_code == 409


async def older(baby_api, headers, destination=None, **contacts):
    """PATCH /profile/contacts: from build 47 or 49 with no destination, or from a newer build's draft typed against an
    API without /care-contacts, naming the record it was typed for."""
    named = {"X-Baby-Contacts-Destination": str(destination)} if destination else {}
    return await baby_api.client.patch(CONTACTS, headers={**headers, **named}, json=contacts)


@needs_database
@FAMILY_RECORD
async def test_a_build_before_875_saves_what_it_changed_onto_the_family_record_and_never_clears_after_hours(baby_api, family):
    kami, leon = await both_parents(baby_api, family)
    await change(baby_api, kami, 0, family, doctor=SHEIH)
    # His copy is empty, so both fields are his change. What it sent as after-hours is dropped.
    saved = await older(baby_api, leon, doctor={"name": "Dr. Sheih MD", "phone": "671-555-0100", "after_hours_phone": "671-555-0000"})
    assert saved.status_code == 200 and saved.json() == {"doctor": {"name": "Dr. Sheih MD", "phone": "671-555-0100"}}, "his copy, which it shows"
    assert care(await state(baby_api, "other"))["contacts"]["doctor"] == {**SHEIH, "name": "Dr. Sheih MD"}
    assert (await state(baby_api, client=None))["contacts"] == saved.json()
    cleared = await older(baby_api, leon, doctor=None)
    assert cleared.json() == {}
    assert (await family_row(baby_api, family)).contacts == {"doctor": {"after_hours_phone": "671-555-0199"}}
    assert (await family_row(baby_api, family)).contacts_revision == 3
    assert (await change(baby_api, kami, 1, family, doctor={"name": "Dr. Sheih"})).status_code == 409, "a newer phone that read before it has to look again"
    assert "contacts" not in (await profiles(baby_api))["other"], "a newer build's save writes nobody's profile"


@needs_database
@FAMILY_RECORD
async def test_a_personal_draft_typed_before_the_api_rolled_forward_stays_his_own(baby_api, family):
    """Leon typed his own doctor while the API had no /care-contacts. It rolled forward and he's a parent of family f,
    but his phone saves from the state it cached, the older way, saying the draft was typed for his own record."""
    kami, leon = await both_parents(baby_api, family)
    await change(baby_api, kami, 0, family, doctor=SHEIH)
    row = await family_row(baby_api, family)
    saved = await older(baby_api, leon, "personal", doctor={"name": "Old clinic", "phone": "671-555-0111"})
    assert saved.status_code == 200 and saved.json() == {"doctor": {"name": "Old clinic", "phone": "671-555-0111"}}
    assert await family_row(baby_api, family) == row, "nothing reached the family's record"
    assert care(await state(baby_api, "other"))["contacts"] == {"doctor": SHEIH}
    assert (await profiles(baby_api))["owner"]["contacts"] == saved.json()
    # Without the header, as builds 47 and 49 send it, the change still goes to the family's record too.
    assert (await older(baby_api, leon, doctor={"name": "Old clinic", "phone": "671-555-0122"})).status_code == 200
    assert (await family_row(baby_api, family)).contacts["doctor"] == {**SHEIH, "phone": "671-555-0122"}


@needs_database
@FAMILY_RECORD
async def test_a_family_draft_sent_the_older_way_saves_only_to_that_family(baby_api, family):
    kami, leon = await both_parents(baby_api, family)
    await change(baby_api, kami, 0, family, doctor=SHEIH)
    row, before = await family_row(baby_api, family), await profiles(baby_api)
    for other in (uuid4(), "not-a-family"):
        refused = await older(baby_api, leon, other, doctor={"name": "Dr. Sheih MD", "phone": "671-555-0100"})
        if other == "not-a-family":
            assert refused.status_code == 422
            continue
        assert refused.status_code == 409
        assert refused.json()["detail"] == {"code": "contacts_changed", **(await state(baby_api))["care_contacts"]}
    assert await family_row(baby_api, family) == row and await profiles(baby_api) == before, "nothing saved anywhere"
    saved = await older(baby_api, leon, family, doctor={"name": "Dr. Sheih MD", "phone": "671-555-0100"})
    assert saved.status_code == 200 and saved.json() == {"doctor": {**SHEIH, "name": "Dr. Sheih MD"}}, "the family's record, which it saved to"
    assert (await family_row(baby_api, family)).contacts["doctor"] == {**SHEIH, "name": "Dr. Sheih MD"}
    assert await profiles(baby_api) == before, "and no copy in his profile"
    # Once he isn't a parent there, the family's id is refused too.
    async with baby_api.sessions() as db:
        (await db.get(BabySpaceMember, (family, "owner"))).status = "left"
        await db.commit()
    own_space = records.headers((await state(baby_api))["personal_space_id"])
    assert (await older(baby_api, own_space, family, doctor={"name": "x", "phone": "671-555-0100"})).status_code == 409
    assert (await family_row(baby_api, family)).contacts["doctor"] == {**SHEIH, "name": "Dr. Sheih MD"}


async def leon_on_47(baby_api, family):
    """Kami saves on a newer build, Leon on build 47 copies it into his own (what it shows), then Kami changes the office number."""
    kami, leon = await both_parents(baby_api, family)
    await change(baby_api, kami, 0, family, doctor={"name": "Dr. Sheih", "phone": "671-555-0100"})
    await older(baby_api, leon, doctor={"name": "Dr. Sheih", "phone": "671-555-0100"})
    assert (await change(baby_api, kami, 2, family, doctor={"phone": "671-555-0111", "after_hours_phone": "671-555-0199"})).status_code == 200
    return leon


@needs_database
@FAMILY_RECORD
async def test_an_older_build_changing_only_the_name_keeps_a_newer_office_number(baby_api, family):
    leon = await leon_on_47(baby_api, family)
    saved = await older(baby_api, leon, doctor={"name": "Dr. Sheih MD", "phone": "671-555-0100"})
    assert saved.json() == {"doctor": {"name": "Dr. Sheih MD", "phone": "671-555-0100"}}
    row = await family_row(baby_api, family)
    assert row.contacts == {"doctor": {"name": "Dr. Sheih MD", "phone": "671-555-0111", "after_hours_phone": "671-555-0199"}}
    assert row.contacts_revision == 4


@needs_database
@FAMILY_RECORD
async def test_an_office_number_an_older_build_changes_is_applied(baby_api, family):
    leon = await leon_on_47(baby_api, family)
    saved = await older(baby_api, leon, doctor={"name": "Dr. Sheih", "phone": "671-555-0122"})
    assert saved.json() == {"doctor": {"name": "Dr. Sheih", "phone": "671-555-0122"}}
    assert (await family_row(baby_api, family)).contacts == {"doctor": {"name": "Dr. Sheih", "phone": "671-555-0122", "after_hours_phone": "671-555-0199"}}
    assert (await profiles(baby_api))["owner"]["contacts"] == saved.json()


@needs_database
@FAMILY_RECORD
async def test_an_older_build_saving_nothing_new_writes_nothing(baby_api, family):
    leon = await leon_on_47(baby_api, family)
    before, row = await profiles(baby_api), await family_row(baby_api, family)
    async with baby_api.sessions() as db:
        touched = (await db.get(BabyMembership, "owner")).updated_at
    saved = await older(baby_api, leon, doctor={"name": " Dr. Sheih ", "phone": "671-555-0100"}, delivery=None)
    assert saved.status_code == 200 and saved.json() == {"doctor": {"name": "Dr. Sheih", "phone": "671-555-0100"}}
    assert await family_row(baby_api, family) == row and await profiles(baby_api) == before
    async with baby_api.sessions() as db:
        assert (await db.get(BabyMembership, "owner")).updated_at == touched


@needs_database
@FAMILY_RECORD
@pytest.mark.parametrize("client", ["2", None], ids=["client 2", "no client header"])
async def test_what_an_older_build_saves_to_the_family_is_in_its_export(baby_api, family, client):
    c = baby_api.client
    kami, _ = await both_parents(baby_api, family)
    await change(baby_api, kami, 0, family, doctor=SHEIH)
    headers = {"X-Test-Owner": "owner", "X-Baby-Generation": "1", **({"X-Baby-Client": client} if client else {})}
    assert (await c.patch(CONTACTS, headers=headers, json={"doctor": {"name": "Dr. Sheih MD", "phone": "671-555-0122"}})).status_code == 200
    exported = (await c.get("/api/v1/baby/export", headers={k: v for k, v in headers.items() if k != "X-Baby-Generation"})).json()
    assert exported["family_contacts"] == {"doctor": {**SHEIH, "name": "Dr. Sheih MD", "phone": "671-555-0122"}}
    assert exported["contacts"] == {"doctor": {"name": "Dr. Sheih MD", "phone": "671-555-0122"}}


@needs_database
@FAMILY_RECORD
async def test_a_caregiver_and_a_parent_who_left_have_nothing_of_the_familys(baby_api, family):
    c = baby_api.client
    kami, leon = await both_parents(baby_api, family)
    await change(baby_api, kami, 0, family, doctor=SHEIH)
    assert "family_contacts" in (await c.get("/api/v1/baby/export", headers={"X-Baby-Client": "3"})).json()
    for role, status in (("caregiver", "active"), ("parent", "left"), ("parent", "removed")):
        async with baby_api.sessions() as db:
            member = await db.get(BabySpaceMember, (family, "owner"))
            member.role, member.status = role, status
            await db.commit()
        seen = await state(baby_api)
        assert seen["contacts"] == {} and care(seen) == NOBODYS, (role, status)
        assert "Sheih" not in json.dumps(await state(baby_api, client=None))
        for client in ("3", "2", None):
            exported = await c.get("/api/v1/baby/export", headers={"X-Baby-Client": client} if client else {})
            assert "Sheih" not in exported.text and "family_contacts" not in exported.json(), (role, status, client)
        # Nothing they save reaches the family's record.
        assert (await change(baby_api, leon, 1, family, doctor={"phone": "671-555-0000"})).status_code in (403, 409)
    await c.patch(CONTACTS, headers={"X-Baby-Generation": "1"}, json={"doctor": {"phone": "671-555-0000"}})
    assert (await family_row(baby_api, family)).contacts == {"doctor": SHEIH}
    assert care(await state(baby_api, "other"))["contacts"] == {"doctor": SHEIH}


@needs_database
@FAMILY_RECORD
async def test_erasing_a_parent_leaves_no_copy_anywhere_and_the_family_keeps_its_numbers(baby_api, family):
    c = baby_api.client
    kami, _ = await both_parents(baby_api, family)
    await change(baby_api, kami, 0, family, doctor=SHEIH)
    async with baby_api.sessions() as db:
        (await db.get(BabySpaceMember, (family, "other"))).status = "left"
        await db.commit()
    erased = await c.delete("/api/v1/baby/data?generation=1", headers={"X-Test-Owner": "other", "X-Baby-Generation": "1"})
    assert erased.status_code == 200, erased.text
    assert not any("contacts" in profile for profile in (await profiles(baby_api)).values())
    assert care(await state(baby_api))["contacts"] == {"doctor": SHEIH}, "they're the family's doctor, not her personal data"


@needs_database
@FAMILY_RECORD
@pytest.mark.parametrize("still_in", [True, False], ids=["grant kept", "grant ended"])
async def test_a_parent_who_erased_on_an_older_build_reads_nothing_of_the_familys_until_back(baby_api, family, still_in):
    """Build 47's erase keeps the family place and deletes the Baby profile. Nothing of the family's reaches them until
    they enroll again, and then only while that place is still active."""
    c = baby_api.client
    kami, leon = await both_parents(baby_api, family)
    await change(baby_api, kami, 0, family, doctor=SHEIH)
    erased = await c.delete("/api/v1/baby/data?generation=1", headers={"X-Test-Owner": "owner", "X-Baby-Generation": "1"})
    assert erased.status_code == 200, erased.text
    async with baby_api.sessions() as db:
        assert (await db.get(BabySpaceMember, (family, "owner"))).status == "active", "the older erase kept the grant"
    for client in ("3", "2", None):
        seen = await state(baby_api, client=client)
        assert "Sheih" not in json.dumps(seen) and care(seen) == NOBODYS, client
    exported = await c.get("/api/v1/baby/export", headers={"X-Baby-Client": "3"})
    assert "Sheih" not in exported.text
    generation = {"X-Test-Owner": "owner", "X-Baby-Generation": "2"}
    assert (await c.patch(CONTACTS, headers=generation, json={"doctor": {"phone": "671-555-0000"}})).status_code in (200, 403, 409)
    assert (await change(baby_api, {**leon, "X-Baby-Generation": "7"}, 1, family, doctor={"phone": "671-555-0000"})).status_code in (403, 409)
    assert (await family_row(baby_api, family)).contacts == {"doctor": SHEIH}
    if not still_in:
        async with baby_api.sessions() as db:
            (await db.get(BabySpaceMember, (family, "owner"))).status = "left"
            await db.commit()
    assert (await c.post("/api/v1/baby/enroll", headers=generation)).status_code == 200
    seen = await state(baby_api)
    assert care(seen)["contacts"] == ({"doctor": SHEIH} if still_in else {}), "back in, only while the family place is"
    assert ("family_contacts" in (await c.get("/api/v1/baby/export", headers={"X-Baby-Client": "3"})).json()) is still_in


@needs_database
@FAMILY_RECORD
async def test_a_family_is_seeded_once_from_its_parents_own_saves(baby_api, family):
    await both_parents(baby_api, family)
    kamis, leons = {"name": "Dr. Sheih", "phone": "671-555-0100"}, {"name": "Old clinic", "phone": "671-555-0111"}
    delivery = {"name": "GMH", "phone": "671-555-0103"}
    async with baby_api.sessions() as db:
        for owner, contacts, day in (("other", {"doctor": kamis}, 2), ("owner", {"doctor": leons, "delivery": delivery}, 1)):
            member = await db.get(BabyMembership, owner)
            member.profile, member.updated_at = {**member.profile, "contacts": contacts}, datetime(2026, 12, day, tzinfo=UTC)
        await db.commit()
    # Each contact from whoever changed their profile last, then the lowest user id; nothing written yet.
    assert care(await state(baby_api))["contacts"] == {"doctor": kamis, "delivery": delivery}
    assert (await family_row(baby_api, family)).contacts_revision == 0
    async with baby_api.sessions() as db:
        (await db.get(BabyMembership, "owner")).updated_at = datetime(2026, 12, 2, tzinfo=UTC)
        await db.commit()
    assert care(await state(baby_api))["contacts"]["doctor"] == kamis, "a tie goes to the lower user id"
    saved = await change(baby_api, records.headers(family), 0, family, doctor={"after_hours_phone": "671-555-0199"})
    assert saved.json()["contacts"] == {"doctor": {**kamis, "after_hours_phone": "671-555-0199"}, "delivery": delivery}
    assert (await family_row(baby_api, family)).contacts == saved.json()["contacts"]
    # The profiles are as they were, for an API rolled back to read.
    assert (await profiles(baby_api))["owner"]["contacts"] == {"doctor": leons, "delivery": delivery}


@needs_database
@FAMILY_RECORD
async def test_a_first_save_made_against_a_seed_that_has_since_changed_is_turned_down(baby_api, family):
    """Revision 0 is whichever parent changed their profile last, so a profile save on the other phone can change it
    between Kami reading it and saving."""
    kami, leon = await both_parents(baby_api, family)
    kamis, leons = {"name": "Dr. Sheih", "phone": "671-555-0100"}, {"name": "Old clinic", "phone": "671-555-0111"}
    async with baby_api.sessions() as db:
        for owner, doctor, day in (("other", kamis, 2), ("owner", leons, 1)):
            member = await db.get(BabyMembership, owner)
            member.profile, member.updated_at = {**member.profile, "contacts": {"doctor": doctor}}, datetime(2020, 1, day, tzinfo=UTC)
        await db.commit()
    shown = (await state(baby_api, "other"))["care_contacts"]
    assert shown["contacts"] == {"doctor": kamis} and shown["seed"]
    # Leon renames himself, so his profile is the newest and his doctor is the seed now.
    assert (await baby_api.client.patch(PROFILE, headers={"X-Test-Owner": "owner", "X-Baby-Generation": "1"}, json={"display_name": "Leon"})).status_code == 200
    stale = await change(baby_api, kami, 0, family, seed=shown["seed"], doctor={"after_hours_phone": "671-555-0199"})
    assert stale.status_code == 409
    now = stale.json()["detail"]
    assert now["code"] == "contacts_changed" and now["revision"] == 0 and now["contacts"] == {"doctor": leons} and now["seed"] != shown["seed"]
    assert (await family_row(baby_api, family)).contacts_revision == 0, "nothing applied"
    assert (await change(baby_api, kami, 0, family, seed=None, doctor={"after_hours_phone": "671-555-0199"})).status_code == 200
    assert (await family_row(baby_api, family)).contacts == {"doctor": {**leons, "after_hours_phone": "671-555-0199"}}


@needs_database
async def test_a_first_save_without_the_seed_it_was_shown_is_turned_down(baby_api):
    await baby_api.client.post("/api/v1/baby/bootstrap", headers=shared.GEN)
    refused = await baby_api.client.patch(CHANGE, headers=shared.GEN, json={"space_id": None, "expected_epoch": None, "expected_revision": 0, "doctor": SHEIH})
    assert refused.status_code == 409 and refused.json()["detail"]["seed"]


@needs_database
@FAMILY_RECORD
async def test_rolled_back_past_069_everyone_has_their_own_again(baby_api, family):
    kami, _ = await both_parents(baby_api, family)
    async with baby_api.sessions() as db:
        member = await db.get(BabyMembership, "owner")
        member.profile = {**member.profile, "contacts": {"doctor": {"name": "Old clinic", "phone": "671-555-0111"}}}
        await db.commit()
    await change(baby_api, kami, 0, family, doctor=SHEIH)
    await importlib.import_module("migrations.069_add_baby_family_contacts").revert_migration(migration_engine=baby_api.engine)
    leon = await state(baby_api)
    assert leon["contacts"] == {"doctor": {"name": "Old clinic", "phone": "671-555-0111"}}
    assert care(leon) == {**NOBODYS, "contacts": leon["contacts"]}
    # A phone that still holds the family's revision is turned down, not saved somewhere it didn't mean.
    assert (await change(baby_api, records.headers(family), 1, family, doctor={"phone": "671-555-0000"})).status_code == 409
    assert (await change(baby_api, records.headers(family), 0, None, doctor={"after_hours_phone": "671-555-0199"})).status_code == 200
    await importlib.import_module("migrations.069_add_baby_family_contacts").run_migration(configured=baby_api.settings, migration_engine=baby_api.engine)
    assert (await state(baby_api, "other"))["care_contacts"]["shared"] is True


def migration_069():
    return importlib.import_module("migrations.069_add_baby_family_contacts")


@needs_database
@FAMILY_RECORD
async def test_a_family_record_has_its_epoch_from_069_and_keeps_it(baby_api, family):
    kami, leon = await both_parents(baby_api, family)
    epoch = (await family_row(baby_api, family)).contacts_epoch
    seeded = (await state(baby_api))["care_contacts"]
    assert epoch is not None and seeded["revision"] == 0 and seeded["epoch"] == str(epoch), "the seed read names it"
    # The first write is a build before #875's here, which never names an epoch.
    assert (await older(baby_api, leon, doctor={"name": "Dr. Sheih", "phone": "671-555-0100"})).status_code == 200
    assert (await family_row(baby_api, family)).contacts_epoch == epoch
    assert (await state(baby_api, "other"))["care_contacts"]["epoch"] == str(epoch)
    assert (await change(baby_api, kami, 1, family, doctor={"after_hours_phone": "671-555-0199"})).json()["epoch"] == str(epoch)
    await older(baby_api, leon, doctor={"name": "Dr. Sheih MD", "phone": "671-555-0100"})
    assert (await family_row(baby_api, family)).contacts_epoch == epoch
    # A newer save naming no epoch, or another one, is turned down with what's there now.
    for wrong in (None, str(uuid4())):
        refused = await change(baby_api, kami, 3, family, epoch=wrong, doctor={"name": "x"})
        assert refused.status_code == 409 and refused.json()["detail"]["epoch"] == str(epoch), wrong


@needs_database
@FAMILY_RECORD
async def test_a_draft_from_before_a_069_revert_cant_match_the_revision_it_had_once_069_runs_again(baby_api, family):
    """Sol's case: a newer build's draft at revision 2; 069 reverted and run again; a build before #875 saves (revision 1)
    and a newer one saves (revision 2). The old draft names revision 2, and is turned down with what's there now."""
    kami, leon = await both_parents(baby_api, family)
    await change(baby_api, kami, 0, family, doctor={"name": "Dr. Sheih", "phone": "671-555-0100"})
    await change(baby_api, kami, 1, family, doctor={"phone": "671-555-0111"})
    draft = (await state(baby_api))["care_contacts"]
    assert draft["revision"] == 2 and draft["epoch"]
    await migration_069().revert_migration(migration_engine=baby_api.engine)
    await migration_069().run_migration(configured=baby_api.settings, migration_engine=baby_api.engine)
    assert (await older(baby_api, kami, doctor={"name": "Clinic", "phone": "671-555-0122"})).status_code == 200
    assert (await family_row(baby_api, family)).contacts_revision == 1
    assert (await change(baby_api, kami, 1, family, delivery={"name": "GMH", "phone": "671-555-0103"})).json()["revision"] == 2
    row = await family_row(baby_api, family)
    assert row.contacts_revision == 2 and str(row.contacts_epoch) != draft["epoch"]
    stale = await change(baby_api, leon, 2, family, epoch=draft["epoch"], doctor={"after_hours_phone": "671-555-0199"})
    assert stale.status_code == 409
    assert but_people(stale.json()["detail"]) == {"code": "contacts_changed", "space_id": str(family), "epoch": str(row.contacts_epoch), "revision": 2,
                                      "shared": True, "contacts": row.contacts}
    assert await family_row(baby_api, family) == row, "nothing of the old draft was applied"


@needs_database
@FAMILY_RECORD
async def test_a_draft_at_revision_0_from_before_a_069_revert_cant_match_revision_0_after_it(baby_api, family):
    """Nothing saved yet: a draft typed at revision 0, then 069 reverted and run again. The record is at revision 0 with
    the same seed, but under a new epoch, so the draft is turned down with what's there now."""
    kami, _ = await both_parents(baby_api, family)
    draft = (await state(baby_api, "other"))["care_contacts"]
    assert draft["revision"] == 0 and draft["epoch"]
    await migration_069().revert_migration(migration_engine=baby_api.engine)
    await migration_069().run_migration(configured=baby_api.settings, migration_engine=baby_api.engine)
    now = (await state(baby_api, "other"))["care_contacts"]
    assert now["revision"] == 0 and now["seed"] == draft["seed"] and now["epoch"] != draft["epoch"]
    stale = await change(baby_api, kami, 0, family, seed=draft["seed"], epoch=draft["epoch"], doctor={"after_hours_phone": "671-555-0199"})
    assert stale.status_code == 409 and stale.json()["detail"]["epoch"] == now["epoch"]
    assert (await family_row(baby_api, family)).contacts_revision == 0, "nothing applied"


@needs_database
@FAMILY_RECORD
@pytest.mark.parametrize("ended", ["caregiver", "left", "removed", "erased", "family deleted"])
async def test_the_statement_that_reads_a_familys_contacts_returns_nothing_to_anyone_but_an_active_parent(baby_api, family, ended):
    """Who may read them is checked in the read itself, so nothing can change between a check and the read."""
    kami, _ = await both_parents(baby_api, family)
    await change(baby_api, kami, 0, family, doctor=SHEIH)
    async with baby_api.sessions() as db:
        for lock in ("", " FOR UPDATE OF s"):
            assert (await db.execute(text(FAMILY + lock), {"user": "owner"})).one().contacts == {"doctor": SHEIH}
        member = await db.get(BabySpaceMember, (family, "owner"))
        if ended == "caregiver":
            member.role = "caregiver"
        elif ended in ("left", "removed"):
            member.status = ended
        elif ended == "erased":
            (await db.get(BabyMembership, "owner")).status = "deleted"
        else:
            await db.execute(text("UPDATE baby_spaces SET status = 'deleted' WHERE id = :id"), {"id": family})
        await db.flush()
        for lock in ("", " FOR UPDATE OF s"):
            assert (await db.execute(text(FAMILY + lock), {"user": "owner"})).first() is None, (ended, lock)


@needs_database
@FAMILY_RECORD
async def test_a_leave_that_lands_while_a_save_waits_saves_nothing_to_the_family(baby_api, family):
    """A leave holds his lock and commits while his phone's save waits for it. The save then finds him gone."""
    kami, leon = await both_parents(baby_api, family)
    await change(baby_api, kami, 0, family, doctor=SHEIH)
    shown = (await state(baby_api))["care_contacts"]
    body = {"space_id": str(family), "expected_epoch": shown["epoch"], "expected_revision": shown["revision"], "doctor": {"phone": "671-555-0000"}}
    async with baby_api.engine.connect() as leaving:
        await leaving.begin()
        await leaving.execute(text("SELECT id FROM app_users WHERE id = 'owner' FOR UPDATE"))
        await leaving.execute(text("UPDATE baby_space_members SET status = 'left' WHERE space_id = :id AND app_user_id = 'owner'"), {"id": family})
        leaver = await leaving.scalar(text("SELECT pg_backend_pid()"))
        saving = asyncio.create_task(baby_api.client.patch(CHANGE, headers=leon, json=body))
        # Committed only once the save is seen waiting on the leave's lock, so it can't have read before or after it.
        async with baby_api.engine.connect() as watching:
            for _ in range(200):
                waiting = await watching.scalar(text("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE :pid = ANY(pg_blocking_pids(pid)))"),
                                                {"pid": leaver})
                await watching.rollback()
                if waiting or saving.done():
                    break
                await asyncio.sleep(0.05)
        assert waiting and not saving.done(), "the save waits for the leave"
        await leaving.commit()
    assert (await saving).status_code in (403, 409)
    assert (await family_row(baby_api, family)).contacts == {"doctor": SHEIH}
    assert "Sheih" not in json.dumps(await state(baby_api))


@needs_database
async def test_her_own_contacts_save_field_by_field_against_a_revision(baby_api):
    """No family, or 069 not run: her own, in her profile, with the same save."""
    c = baby_api.client
    first = (await c.post("/api/v1/baby/bootstrap", headers=shared.GEN)).json()
    assert care(first) == NOBODYS
    assert but_people((await change(baby_api, shared.GEN, 0, doctor=SHEIH)).json()) == {"space_id": None, "epoch": None, "revision": 1, "shared": False, "contacts": {"doctor": SHEIH}}
    assert (await change(baby_api, shared.GEN, 0, doctor={"name": "x"})).status_code == 409
    # The older save keeps the after-hours number and moves the revision on; a profile save keeps both.
    assert (await c.patch(CONTACTS, headers=shared.GEN, json={"doctor": {"name": "Dr. S", "phone": "671-555-0100"}})).json() == {"doctor": {**SHEIH, "name": "Dr. S"}}
    cached = (await c.get("/api/v1/baby/bootstrap", headers=shared.GEN)).json()["profile"]
    assert "contacts_revision" not in cached
    cached.pop("auto_process_epoch")
    assert (await c.patch(PROFILE, headers=shared.GEN, json={**cached, "display_name": "Kami"})).status_code == 200
    after = (await c.get("/api/v1/baby/bootstrap", headers=shared.GEN)).json()
    assert after["care_contacts"]["revision"] == 2 and after["contacts"] == {"doctor": {**SHEIH, "name": "Dr. S"}}


@needs_database
@pytest.mark.parametrize(("body", "where"), [
    ({"expected_epoch": None, "doctor": SHEIH}, ["body", "expected_revision"]),
    ({"space_id": None, "expected_revision": 0, "doctor": SHEIH}, ["body", "expected_epoch"]),
    ({"expected_epoch": None, "expected_revision": 0, "doctor": {**SHEIH, "extra": "x"}}, ["body", "doctor", "extra"]),
    ({"expected_epoch": None, "expected_revision": 0, "doctor": {"after_hours_phone": "soon"}}, ["body", "doctor", "after_hours_phone"]),
    ({"expected_epoch": None, "expected_revision": "0", "doctor": SHEIH}, ["body", "expected_revision"]),
    ({"expected_epoch": None, "expected_revision": 0, "pharmacy": SHEIH}, ["body", "pharmacy"]),
], ids=["no revision", "no epoch", "unknown field", "after-hours not a number", "revision as text", "unknown contact"])
async def test_a_newer_save_is_strict(baby_api, body, where):
    await baby_api.client.post("/api/v1/baby/bootstrap", headers=shared.GEN)
    refused = await baby_api.client.patch(CHANGE, headers=shared.GEN, json=body)
    assert refused.status_code == 422
    assert [error["loc"] for error in refused.json()["detail"]] == [where], "turned down for that rule alone"
