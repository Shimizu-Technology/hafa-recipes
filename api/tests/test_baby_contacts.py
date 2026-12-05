"""Her doctor, the baby's doctor and where she plans to deliver: what keeps them, who reads them, and what never sends them to a model."""
import json
import re
from datetime import UTC, datetime
from importlib import import_module
from pathlib import Path
from uuid import uuid4
from zoneinfo import ZoneInfo

import pytest
from pydantic import ValidationError
from sqlalchemy import select

from app.domains.baby.chat import context_pack
from app.domains.baby.contacts import updated_contact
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
    assert "after_hours_phone" not in CareContact.model_fields, "a baby's doctor keeps the shape every build saves"


def test_an_older_build_editing_a_contact_keeps_the_after_hours_number():
    saved = {"name": "Dr. Sheih", "phone": "671-555-0100", "after_hours_phone": "671-555-0199"}
    assert updated_contact(saved, {"name": "Dr. Sheih MD", "phone": "671-555-0100"}) == {**saved, "name": "Dr. Sheih MD"}
    assert updated_contact(saved, {"name": "Dr. Sheih", "phone": "671-555-0100", "after_hours_phone": None}) == {"name": "Dr. Sheih", "phone": "671-555-0100"}
    assert updated_contact(saved, {"name": None, "phone": None, "after_hours_phone": "671-555-0199"}) == {"after_hours_phone": "671-555-0199"}
    assert updated_contact(saved, {"name": None, "phone": None}) is None, "an older build's two empty boxes still clear it"
    assert updated_contact(saved, None) is None
    assert updated_contact(None, {"phone": "671-555-0100"}) == {"phone": "671-555-0100"}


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
    "contacts": "the parents' shared view, read back in bootstrap and the contacts save",
    "schemas": "where they're defined",
    "access": "a moved row's reply to the app",
    "changes": "/changes, which returns child_response",
    "push_worker": "Expo's own ticket `details`",
    "family_news": "a birth's time, on the recipient's own Today; never a lock screen or a model",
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
async def test_ask_context_carries_none_of_them(baby_api):
    c = baby_api.client
    await c.post("/api/v1/baby/bootstrap", headers=shared.GEN)
    await c.patch(CONTACTS, headers=shared.GEN, json={"doctor": HER_DOCTOR, "delivery": DELIVERY})
    await c.post(CHILDREN, headers=shared.GEN, json={"name": "Noa", "due_date": "2026-12-10", "details": {"doctor": BABY_DOCTOR}})
    async with baby_api.sessions() as db:
        pack = await context_pack(db, "owner", 1, ChatRequest(message="Hi"), ZoneInfo("Pacific/Guam"))
    assert pack["children"][0]["name"] == "Noa"
    assert not any(word in json.dumps(pack, default=str) for word in PRIVATE)


def clean(captured):
    """Every request captured, safety checks included, with none of the values in any of them."""
    every = [*captured.sent, *captured.checks]
    assert not any(word in json.dumps(body) for body in every for word in PRIVATE)
    return every


async def all_saved(baby_api, headers):
    c = baby_api.client
    await enable(baby_api)
    await c.patch(CONTACTS, headers=headers, json={"doctor": HER_DOCTOR, "delivery": DELIVERY})
    await c.post(CHILDREN, headers=headers, json={"name": "Noa", "due_date": "2026-12-10", "details": {"doctor": BABY_DOCTOR}})


@needs_database
@pytest.mark.parametrize("headers", [shared.GEN, HEADERS], ids=["old path", "new Ask"])
async def test_no_request_to_a_model_carries_any_of_them(baby_api, stub, headers):  # noqa: F811
    """A whole question at the HTTP layer. On the new Ask the model also reads the baby's profile through its own tool, and searches."""
    await all_saved(baby_api, headers)
    stub.replies = [tool_call("baby_profile", "{}"), research_call(), search_reply(), answered("Noa is due in December.")]
    reply = await baby_api.client.post("/api/v1/baby/chat", headers=headers, json={"request_id": str(uuid4()), "message": "Who is my baby's doctor?", "ask_v2": True})
    assert reply.status_code == 200, reply.text
    every = clean(stub)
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


async def both_parents(baby_api, family):
    """Kami ("other") and Leon ("owner"), both parents of one family, each bootstrapped on a family build."""
    for owner in ("owner", "other"):
        await baby_api.client.post("/api/v1/baby/bootstrap", headers={"X-Test-Owner": owner, "X-Baby-Client": "3"})
    return records.headers(family, "other"), records.headers(family)


async def seen_by(baby_api, owner, client="3"):
    headers = {"X-Test-Owner": owner, **({"X-Baby-Client": client} if client else {})}
    return (await baby_api.client.get("/api/v1/baby/bootstrap", headers=headers)).json()["contacts"]


@needs_database
async def test_a_number_kami_saves_is_on_leons_phone(baby_api, family):
    c = baby_api.client
    kami, leon = await both_parents(baby_api, family)
    saved = await c.patch(CONTACTS, headers=kami, json={"doctor": SHEIH, "delivery": DELIVERY})
    assert saved.status_code == 200 and saved.json() == {"doctor": SHEIH, "delivery": DELIVERY}
    for client in ("3", "2", None):
        assert await seen_by(baby_api, "owner", client) == {"doctor": SHEIH, "delivery": DELIVERY}, f"client {client}"
    state = (await c.get("/api/v1/baby/bootstrap", headers={"X-Baby-Client": "3"})).json()
    assert state["contacts_shared"] is True and "saved_at" not in json.dumps(state)
    # Leon's build 47 edits the name: it sends name and phone only, and the after-hours number Kami saved stays.
    edited = await c.patch(CONTACTS, headers=leon, json={"doctor": {"name": "Dr. Sheih MD", "phone": "671-555-0100"}})
    assert edited.json()["doctor"] == {**SHEIH, "name": "Dr. Sheih MD"}
    assert (await seen_by(baby_api, "other"))["doctor"] == {**SHEIH, "name": "Dr. Sheih MD"}
    # Cleared on one phone is cleared on both, though Kami's own save is still in her profile.
    assert (await c.patch(CONTACTS, headers=leon, json={"delivery": None})).json() == {"doctor": {**SHEIH, "name": "Dr. Sheih MD"}}
    assert "delivery" not in await seen_by(baby_api, "other")
    async with baby_api.sessions() as db:
        assert (await db.get(BabyMembership, "other")).profile["contacts"]["delivery"]["name"] == DELIVERY["name"]
    # Each export is what that person saved.
    assert (await c.get("/api/v1/baby/export", headers={"X-Test-Owner": "other", "X-Baby-Client": "3"})).json()["contacts"] == {"doctor": SHEIH, "delivery": DELIVERY}
    assert (await c.get("/api/v1/baby/export", headers={"X-Baby-Client": "3"})).json()["contacts"] == {"doctor": {**SHEIH, "name": "Dr. Sheih MD"}}


@needs_database
async def test_nobody_outside_the_parents_reads_them(baby_api, family):
    c = baby_api.client
    kami, _ = await both_parents(baby_api, family)
    await c.patch(CONTACTS, headers=kami, json={"doctor": SHEIH})
    async with baby_api.sessions() as db:
        (await db.get(BabySpaceMember, (family, "owner"))).role = "caregiver"
        await db.commit()
    assert await seen_by(baby_api, "owner") == {}, "a caregiver"
    async with baby_api.sessions() as db:
        member = await db.get(BabySpaceMember, (family, "owner"))
        member.role, member.status = "parent", "left"
        await db.commit()
    assert await seen_by(baby_api, "owner") == {}, "a parent who left"
    async with baby_api.sessions() as db:
        (await db.get(BabySpaceMember, (family, "owner"))).status = "active"
        await db.commit()
    assert await seen_by(baby_api, "owner") == {"doctor": SHEIH}
    baby_api.settings.baby_family_enabled = False
    assert await seen_by(baby_api, "owner", None) == {}, "with families off, everyone has only their own"


@needs_database
async def test_contacts_saved_before_sharing_are_all_kept(baby_api, family):
    """Saves from before this release have no stamp. They rank below any stamped save, and among themselves by
    whose profile changed last. Nothing is rewritten, so each stays in its owner's profile and export."""
    await both_parents(baby_api, family)
    kamis, leons = {"name": "Dr. Sheih", "phone": "671-555-0100"}, {"name": "Old clinic", "phone": "671-555-0111"}
    async with baby_api.sessions() as db:
        for owner, doctor, days in (("other", kamis, 1), ("owner", leons, 2)):
            member = await db.get(BabyMembership, owner)
            member.profile = {**member.profile, "contacts": {"doctor": doctor}}
            member.updated_at = datetime(2026, 12, days, tzinfo=UTC)
        await db.commit()
    assert await seen_by(baby_api, "other") == await seen_by(baby_api, "owner") == {"doctor": leons}
    assert (await baby_api.client.patch(CONTACTS, headers=records.headers(family, "other"), json={"doctor": kamis})).json() == {"doctor": kamis}
    assert await seen_by(baby_api, "owner") == {"doctor": kamis}, "any stamped save outranks the older ones"
    exported = (await baby_api.client.get("/api/v1/baby/export", headers={"X-Baby-Client": "3"})).json()
    assert exported["contacts"] == {"doctor": leons}


@needs_database
async def test_a_clear_on_her_own_leaves_no_mark(baby_api):
    c = baby_api.client
    await c.post("/api/v1/baby/bootstrap", headers=shared.GEN)
    await c.patch(CONTACTS, headers=shared.GEN, json={"doctor": SHEIH})
    await c.patch(CONTACTS, headers=shared.GEN, json={"doctor": None})
    async with baby_api.sessions() as db:
        assert (await db.get(BabyMembership, "owner")).profile["contacts"] == {}, "or it would hide a partner's save once she joins a family"
