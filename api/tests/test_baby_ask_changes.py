"""What Ask prepares to save: the save routes take every bit of it, every change is on the card, and nothing is written here."""

import json
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import func, select

from app.domains.baby import ask_changes
from app.domains.baby.ask_change_forms import Place, Problem
from app.domains.baby.ask_changes import SHOWN, happened, prepare
from app.domains.baby.models import BabyRecord, BabySpaceMember
from app.domains.baby.schemas import DATA_MODELS
from tests import test_baby_family_records as records
from tests.test_baby_ask_change_forms import form
from tests.test_baby_ask_tools import HEADERS as TOOLS_HEADERS
from tests.test_baby_ask_tools import (  # noqa: F401
    OTHER,
    add,
    add_child,
    baby_api,
    family,
    family_setup,
    make_tools,
    run,
    with_this_persons_space,
)
from tests.test_baby_spit_up import migrated, needs_database

pytestmark = [needs_database, migrated]

HEADERS = {**TOOLS_HEADERS, "X-Baby-Feed-Pause": "1"}  # As the app sends, so a paused feed is read whole.
NOW = datetime(2026, 11, 4, 10, 0, tzinfo=UTC)  # 8 PM in Guam.
EVENT = {"timezone": "Pacific/Guam", "all_day": False}


@pytest.fixture(autouse=True)
def evening(monkeypatch, baby_api):  # noqa: F811
    baby_api.settings.baby_new_kinds_enabled = True
    monkeypatch.setattr(ask_changes, "now", lambda: NOW)


async def ask_for(baby_api, tools, *forms):  # noqa: F811
    await with_this_persons_space(baby_api, tools)
    async with baby_api.sessions() as db:
        return await prepare(tools, db, await tools.scope(db), json.dumps({"changes": forms}))


async def ready(baby_api, tools, *forms):  # noqa: F811
    result = await ask_for(baby_api, tools, *forms)
    assert result.get("status") == "ready_for_the_parent_to_save", result
    return tools.changes


async def refused(baby_api, tools, *forms):  # noqa: F811
    result = await ask_for(baby_api, tools, *forms)
    assert "error" in result and tools.changes == [], result
    return " ".join(problem["problem"] for problem in result["problems"])


async def read(baby_api, tools, identifier):  # noqa: F811
    result = await run(baby_api, tools, "open_entry", record_id=identifier)
    assert result["id"] == identifier


async def stored(baby_api, identifier):  # noqa: F811
    response = await baby_api.client.get(f"/api/v1/baby/records/{identifier}", headers=HEADERS)
    assert response.status_code == 200, response.text
    return response.json()


async def save(baby_api, change):  # noqa: F811
    """What the phone does with a change once she taps Save."""
    path = "/api/v1/baby/records"
    if change["action"] == "delete":
        return await baby_api.client.delete(f"{path}/{change['record_id']}?revision={change['revision']}", headers=HEADERS)
    if change["action"] == "add":
        return await baby_api.client.post(path, headers=HEADERS, json={
            "id": change["record_id"], **{key: change[key] for key in ("kind", "title", "child_id", "occurred_at")}, **change["entry"]})
    if change["action"] == "tap":
        return await baby_api.client.post(f"{path}/{change['record_id']}/feed-action", headers=HEADERS, json={**change["tap"], "action_id": change["id"]})
    row, now = await stored(baby_api, change["record_id"]), change["now"]
    data, start = {**row["data"], **now["data"]}, now.get("occurred_at") or row["occurred_at"]
    ended, retimed = {}, now.get("occurred_at") or "duration_minutes" in now["data"]
    timed = row["kind"] == "feeding" and row["data"].get("actions") and data.get("side") == row["data"]["side"]
    if timed and (change.get("keeps_timer") or not retimed):  # As `feedEdit` does: what follows from the taps isn't sent.
        data = {key: value for key, value in data.items() if key not in ("side", "duration_minutes")}
    elif row["kind"] == "feeding" and data["method"] == "breast" and row["data"].get("end_at") and retimed and not (
            change.get("keeps_timer") and row["data"].get("actions")):
        ended = {"occurred_at": start, "feed_end_at": (datetime.fromisoformat(start) + timedelta(minutes=data["duration_minutes"])).isoformat()}
    for key in ("actions", "state", "end_at") if row["kind"] == "feeding" else ():
        data.pop(key, None)  # As `api.save` leaves them out of an edit.
    return await baby_api.client.patch(f"{path}/{change['record_id']}", headers=HEADERS, json={
        "revision": change["revision"], **{key: value for key, value in now.items() if key != "data"}, "data": data, **ended})


def lines(change):
    return {line["label"]: line["after"] for line in change["lines"]}


def moved(change):
    return {line["label"]: (line["before"], line["after"]) for line in change["lines"]}


async def test_every_field_an_entry_keeps_is_on_a_line_or_left_alone():
    """A new field on an entry has to be put on the card, or named here as one Ask never changes."""
    journal = set(DATA_MODELS["journal"].model_fields)
    untouched = {
        "feeding": {"state", "actions", "end_at", "attachment_ids"}, "diaper": {"source", "attachment_ids"}, "spit_up": {"attachment_ids"},
        "pumping": {"end_at"}, "growth": {"visit_time_edited"}, "milestone": {"milestone_id", "attachment_ids", "caregivers"},
        "custom": {"visit_time_edited", "own_event_id"}, "journal": journal - {"event_id"}, "question": journal - {"event_id"},
        "event": {"just_me", "medical_visit", "completed_test", "birth_record", "provider_default_at", "provider_default", "paste_origin",
                  "clinician_age", "due_date_snapshot", "from_visit", "attachment_ids", "timezone"},
    }
    for kind, shown in SHOWN.items():
        assert shown.keys() | untouched.get(kind, set()) == set(DATA_MODELS[kind].model_fields), kind
        assert not shown.keys() & untouched.get(kind, set()), kind


ADDED = [
    (form("feed", method="bottle", amount=40, unit="ml", contents="breast_milk", at="2026-11-04T18:40:00+10:00"),
     {"When": "Wed, Nov 4 at 6:40 PM", "For": "Juniper", "Feed": "Bottle", "Amount": "40 mL", "What": "Breast milk"}),
    (form("feed", method="bottle", amount=2, made_amount=3, unit="oz", contents="formula"),
     {"When": "Wed, Nov 4 at 8:00 PM", "For": "Juniper", "Feed": "Bottle", "Amount": "2 oz", "What": "Formula", "Made": "3 oz"}),
    (form("feed", method="breast", side="both", minutes=25, at="2026-11-04T19:00:00", note="Fussy"),
     {"When": "Wed, Nov 4 at 7:00 PM", "For": "Juniper", "Feed": "Breastfeed", "Side": "Both", "How long": "25 min", "Note": "Fussy"}),
    (form("diaper", type="both", color="yellow", texture="other", texture_note="Stringy"),
     {"When": "Wed, Nov 4 at 8:00 PM", "For": "Juniper", "Diaper": "Pee and poo", "Color": "Yellow", "Texture": "Stringy"}),
    (form("sleep", at="2026-11-04T13:00:00+10:00", end="2026-11-04T14:30:00+10:00"),
     {"When": "Wed, Nov 4 at 1:00 PM", "For": "Juniper", "Woke": "Wed, Nov 4 at 2:30 PM"}),
    (form("sleep"), {"When": "Wed, Nov 4 at 8:00 PM", "For": "Juniper", "Woke": "Still asleep"}),
    (form("spit_up", type="vomit", size="most", bile=True),
     {"When": "Wed, Nov 4 at 8:00 PM", "For": "Juniper", "What": "Vomit", "How much": "Most of the feed", "Green or yellow": "Yes"}),
    (form("pumping", amount=3.5, unit="oz", side="left", minutes=20),
     {"When": "Wed, Nov 4 at 8:00 PM", "For": "Juniper", "Amount": "3.5 oz", "Side": "Left", "How long": "20 min"}),
    (form("medicine", name="Vitamin D", dose="1 mL"), {"When": "Wed, Nov 4 at 8:00 PM", "For": "Juniper", "Medicine": "Vitamin D", "Dose": "1 mL"}),
    (form("temperature", value=98.6, unit="f", method="armpit"),
     {"When": "Wed, Nov 4 at 8:00 PM", "For": "Juniper", "Temperature": "98.6°F", "Taken": "Armpit"}),
    (form("growth", pounds=7, ounces=4, length=20, length_unit="in", head=35, head_unit="cm"),
     {"When": "Wed, Nov 4 at 8:00 PM", "For": "Juniper", "Weight": "7 lb 4 oz (3.289 kg)", "Length": "20 in (50.8 cm)", "Head": "13.8 in (35 cm)"}),
    (form("milestone", title="First bath", at="2026-11-03T16:00:00+10:00"), {"Title": "First bath", "When": "Tue, Nov 3", "For": "Juniper"}),
    (form("shot", name="Hep B", at="2026-11-04T09:00:00+10:00"), {"Title": "Hep B", "When": "Wed, Nov 4", "For": "Juniper", "Log": "Shot"}),
    (form("parent_log", what="blood_pressure", text="118 / 76"), {"Title": "118/76", "When": "Wed, Nov 4 at 8:00 PM", "Log": "Blood pressure"}),
    (form("parent_log", what="weight", weight=150.5, weight_unit="lb"), {"When": "Wed, Nov 4 at 8:00 PM", "Log": "My weight", "Value": "150.5 lb"}),
    (form("custom", title="Tummy time", note="5 minutes"),
     {"When": "Wed, Nov 4 at 8:00 PM", "For": "Juniper", "Log": "Tummy time", "Note": "5 minutes"}),
    (form("journal", title="Cord fell off", note="Clean and dry", child_id=None),
     {"Title": "Cord fell off", "When": "Wed, Nov 4 at 8:00 PM", "For": "Juniper", "Note": "Clean and dry"}),
    (form("question", title="Is the rash normal?", note="On her cheeks", child_id="none"),
     {"Question": "Is the rash normal?\nOn her cheeks", "When": "Wed, Nov 4 at 8:00 PM", "For": "Everyone"}),
    (form("event", title="2-week checkup", at="2026-11-06T10:00:00+10:00", end="2026-11-06T10:30:00+10:00", category="appointment",
          doctor="Dr. Cruz", location="Clinic", reminder_minutes=[60, 1440]),
     {"Title": "2-week checkup", "When": "Fri, Nov 6 at 10:00 AM", "For": "Juniper", "Ends": "Fri, Nov 6 at 10:30 AM", "Type": "Appointment",
      "Place": "Clinic", "Doctor": "Dr. Cruz", "Reminder": "1 hour before, 1 day before"}),
    (form("event", title="Grandma visits", at="2026-11-20T09:00:00+10:00", end="2026-11-21", all_day=True, child_id="none", attendees=["Grandma"]),
     {"Title": "Grandma visits", "When": "Fri, Nov 20", "For": "Everyone", "All day": "Yes", "Ends": "Sat, Nov 21", "With": "Grandma"}),
    (form("event", title="Music class", at="2026-11-06T10:00:00+10:00", repeat={"every": 2, "unit": "weekly", "until": "2027-01-29"}),
     {"Title": "Music class", "When": "Fri, Nov 6 at 10:00 AM", "For": "Juniper", "Repeats": "Every 2 weeks until Fri, Jan 29, 2027"}),
    (form("checklist", title="Diaper bag", add_items=["Wipes", "Spare outfit"]),
     {"Title": "Diaper bag", "For": "Juniper", "List": "Checklist", "Items": "○ Wipes\n○ Spare outfit"}),
    (form("checklist", title="Vitamin D", remind_at="2026-11-05T09:00:00+10:00", remind_repeat="daily"),
     {"Title": "Vitamin D", "For": "Juniper", "List": "Reminder or routine", "Reminder": "Thu, Nov 5 at 9:00 AM, then every day"}),
]


@pytest.mark.parametrize(("asked", "shown"), ADDED, ids=[f"{index}-{asked['kind']}" for index, (asked, _) in enumerate(ADDED)])
async def test_everything_it_can_add_is_shown_and_saves(baby_api, asked, shown):  # noqa: F811
    await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20")
    [change] = await ready(baby_api, make_tools(), asked)
    assert lines(change) == shown
    async with baby_api.sessions() as db:
        assert await db.scalar(select(func.count()).select_from(BabyRecord)) == 0  # Preparing writes nothing.
    first = await save(baby_api, change)
    assert first.status_code == 200, first.text
    again = await save(baby_api, change)  # A second tap, or a retry, is the same entry.
    assert again.json()["id"] == first.json()["id"] == change["record_id"] and again.json()["revision"] == 1


DAY = "2026-11-04T08:00:00+10:00"
TIMED = {"method": "breast", "side": "left", "actions": [  # Twenty minutes on the timer, five of them paused.
    {"id": str(uuid4()), "action": "start", "at": DAY, "side": "left"}, {"id": str(uuid4()), "action": "pause", "at": "2026-11-04T08:10:00+10:00"},
    {"id": str(uuid4()), "action": "resume", "at": "2026-11-04T08:15:00+10:00"}, {"id": str(uuid4()), "action": "finish", "at": "2026-11-04T08:20:00+10:00"}]}
CHANGED = [
    ({"kind": "feeding", "title": "Feeding", "data": {"method": "bottle", "amount": 40, "unit": "ml", "contents": "formula", "duration_minutes": 9}},
     form("feed", amount=60), {"Amount": ("40 mL", "60 mL")}),
    ({"kind": "feeding", "title": "Feeding", "data": {"method": "bottle", "amount": 40, "unit": "ml", "contents": "formula"}},
     form("feed", method="breast", side="left", minutes=15),
     {"Feed": ("Bottle", "Breastfeed"), "Amount": ("40 mL", None), "What": ("Formula", None), "Side": (None, "Left"), "How long": (None, "15 min")}),
    ({"kind": "diaper", "title": "Diaper", "data": {"type": "both", "color": "green"}}, form("diaper", type="wet"),
     {"Diaper": ("Pee and poo", "Pee"), "Color": ("Green", None)}),
    ({"kind": "pumping", "title": "Pumping", "data": {"duration_minutes": 0.5}}, form("pumping", minutes=1), {"How long": ("0.5 min", "1 min")}),
    ({"kind": "sleep", "title": "Sleep", "data": {}}, form("sleep", end="2026-11-04T09:15:00+10:00"), {"Woke": ("Still asleep", "Wed, Nov 4 at 9:15 AM")}),
    ({"kind": "medicine", "title": "Tylenol", "data": {"name": "Tylenol", "dose": "2 mL"}}, form("medicine", dose="1.25 mL", at="2026-11-04T08:30:00+10:00"),
     {"When": ("Wed, Nov 4 at 8:00 AM", "Wed, Nov 4 at 8:30 AM"), "Dose": ("2 mL", "1.25 mL")}),
    ({"kind": "feeding", "title": "Feeding", "data": TIMED}, form("feed", at="2026-11-04T07:50:00+10:00"),
     {"When": ("Wed, Nov 4 at 8:00 AM", "Wed, Nov 4 at 7:50 AM"), "How long": ("15 min", "25 min")}),
    ({"kind": "feeding", "title": "Feeding", "data": TIMED}, form("feed", at="2026-11-04T09:00:00+10:00", minutes=15),
     {"When": ("Wed, Nov 4 at 8:00 AM", "Wed, Nov 4 at 9:00 AM")}),
    ({"kind": "feeding", "title": "Feeding", "data": TIMED}, form("feed", side="both"), {"Side": ("Left", "Both")}),
    ({"kind": "feeding", "title": "Feeding", "body": "", "data": TIMED}, form("feed", minutes=30, note="Sleepy"),
     {"How long": ("15 min", "30 min"), "Note": (None, "Sleepy")}),
    ({"kind": "spit_up", "title": "Spit-up", "data": {"type": "vomit", "size": "most", "bile": True}}, form("spit_up", bile=False, size="half"),
     {"How much": ("Most of the feed", "About half the feed"), "Green or yellow": ("Yes", None)}),
    ({"kind": "question", "title": "Vitamin D?", "body": "Vitamin D?"}, form("question", title="Does she need vitamin D?"),
     {"Question": ("Vitamin D?", "Does she need vitamin D?")}),
    ({"kind": "question", "title": "Vitamins", "body": "Does she need any?"}, form("question", title="Vitamin D"), {"Title": ("Vitamins", "Vitamin D")}),
    ({"kind": "journal", "title": "Notes", "body": "Old"}, form("journal", clear=["note"]), {"Note": ("Old", None)}),
    ({"kind": "event", "title": "Checkup", "body": "", "data": {**EVENT, "category": "appointment", "end": "2026-11-04T08:30:00+10:00",
                                                                "reminder_minutes": [60]}},
     form("event", at="2026-11-06T14:00:00+10:00"),
     {"When": ("Wed, Nov 4 at 8:00 AM", "Fri, Nov 6 at 2:00 PM"), "Ends": ("Wed, Nov 4 at 8:30 AM", "Fri, Nov 6 at 2:30 PM")}),
    ({"kind": "event", "title": "Class", "body": "", "data": {**EVENT, "recurrence": {"frequency": "weekly", "interval": 1}}},
     form("event", only_on="2026-11-11T08:00:00+10:00", cancel=True), {"Single dates": (None, "Wed, Nov 11 at 8:00 AM: cancelled")}),
    ({"kind": "event", "title": "Class", "body": "", "data": {**EVENT, "recurrence": {"frequency": "weekly", "interval": 1}}},
     form("event", only_on="2026-11-11T08:00:00+10:00", at="2026-11-12T09:00:00+10:00", location="Gym"),
     {"Single dates": (None, "Wed, Nov 11 at 8:00 AM: moved to Thu, Nov 12 at 9:00 AM, place Gym")}),
    ({"kind": "event", "title": "Class", "body": "", "data": {**EVENT, "recurrence": {"frequency": "weekly", "interval": 1}}},
     form("event", at="2026-11-04T09:00:00+10:00", repeat={"every": 1, "unit": "weekly", "until": "2026-12-16"}),
     {"When": ("Wed, Nov 4 at 8:00 AM", "Wed, Nov 4 at 9:00 AM"), "Repeats": ("Every week", "Every week until Wed, Dec 16")}),
    ({"kind": "routine", "title": "Bag", "body": "", "data": {"routine_type": "checklist", "items": [
        {"id": "a", "label": "Wipes", "done": False}, {"id": "b", "label": "Hat", "done": False}]}},
     form("checklist", tick=["wipes"], remove_items=["Hat"], add_items=["Bottle"]), {"Items": ("○ Wipes\n○ Hat", "✓ Wipes\n○ Bottle")}),
]


@pytest.mark.parametrize(("saved", "asked", "shown"), CHANGED, ids=[f"{index}-{asked['kind']}" for index, (_, asked, _) in enumerate(CHANGED)])
async def test_a_change_shows_before_and_after_saves_and_undoes(baby_api, saved, asked, shown):  # noqa: F811
    child = await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20")
    identifier = await add(baby_api, HEADERS, child_id=child, occurred_at=DAY, **saved)
    before, tools = await stored(baby_api, identifier), make_tools()
    await read(baby_api, tools, identifier)
    [change] = await ready(baby_api, tools, {**asked, "entry_id": identifier})
    assert moved(change) == shown and change["record_id"] == identifier
    response = await save(baby_api, change)
    assert response.status_code == 200, response.text
    fresh = make_tools()
    await read(baby_api, fresh, identifier)
    if not {"add_items", "remove_items"} & {key for key, value in asked.items() if value}:
        assert "nothing to change" in await refused(baby_api, fresh, {**asked, "entry_id": identifier})  # It says what it did.
    undone = await save(baby_api, {**change, "revision": response.json()["revision"], "now": change["was"]})
    assert undone.status_code == 200, undone.text
    again = undone.json()

    def kept(row):  # A length set by hand replaces a feed's timer for good, so Undo brings back its time, side and length.
        return {key: value for key, value in row["data"].items() if value not in (None, [], False) and key not in {
            "medical_visit", "actions", "state", "end_at"}}

    assert (again["title"], again["body"], again["occurred_at"], again["child_id"]) == tuple(
        before[key] for key in ("title", "body", "occurred_at", "child_id")) and kept(again) == kept(before)


async def test_several_things_at_once_and_one_wrong_one_holds_them_all(baby_api):  # noqa: F811
    await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20")
    tools = make_tools()
    changes = await ready(baby_api, tools, form("diaper", type="wet"), form("feed", method="bottle", amount=2, unit="oz"))
    assert [change["kind"] for change in changes] == ["diaper", "feeding"] and changes[0]["record_id"] != changes[1]["record_id"]
    assert "PM" in await refused(baby_api, tools, form("diaper", type="wet"), form("diaper", type="dirty", at="2026-11-05T06:40:00+10:00"))


async def test_a_delete_says_what_goes_and_a_series_says_every_date(baby_api):  # noqa: F811
    child = await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20")
    diaper = await add(baby_api, HEADERS, kind="diaper", title="Diaper", body="", child_id=child, data={"type": "wet"}, occurred_at=DAY)
    series = await add(baby_api, HEADERS, kind="event", title="Class", body="", occurred_at=DAY,
                       data={**EVENT, "recurrence": {"frequency": "weekly", "interval": 1}})
    tools = make_tools()
    await read(baby_api, tools, diaper)
    await read(baby_api, tools, series)
    first, second = await ready(baby_api, tools, *({"kind": "delete", "entry_id": identifier} for identifier in (diaper, series)))
    assert moved(first)["Diaper"] == ("Pee", None) and "every_date" not in first and second["every_date"] is True
    assert (await save(baby_api, first)).status_code == 204


async def test_only_what_it_read_and_still_stands_and_is_theirs(baby_api):  # noqa: F811
    child = await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20")
    mine = await add(baby_api, HEADERS, kind="diaper", title="Diaper", child_id=child, data={"type": "wet"}, occurred_at=DAY)
    theirs = await add(baby_api, OTHER, kind="diaper", title="Diaper", data={"type": "wet"}, occurred_at=DAY)
    tools = make_tools()
    for identifier in (mine, theirs, "not-an-id", str(uuid4())):
        said = await refused(baby_api, tools, form("diaper", type="dirty", entry_id=identifier))
        assert "Read the entry first" in said or "isn't an id" in said
    await read(baby_api, tools, mine)
    tools.citable[theirs] = {"id": theirs, "revision": 1}  # Even named, another family's entry isn't there.
    assert "isn't there" in await refused(baby_api, tools, form("diaper", type="dirty", entry_id=theirs))
    assert "is a diaper" in await refused(baby_api, tools, form("sleep", entry_id=mine))
    await baby_api.client.patch(f"/api/v1/baby/records/{mine}", headers=HEADERS, json={"revision": 1, "body": "Changed"})
    assert "just changed" in await refused(baby_api, tools, form("diaper", type="dirty", entry_id=mine))


async def test_a_timed_feed_is_not_moved_past_its_own_end(baby_api):  # noqa: F811
    child = await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20")
    identifier = await add(baby_api, HEADERS, kind="feeding", title="Feeding", child_id=child, occurred_at=DAY, data=TIMED)
    tools = make_tools()
    await read(baby_api, tools, identifier)
    assert "ended at 8:20 AM" in await refused(baby_api, tools, form("feed", at="2026-11-04T09:00:00+10:00", entry_id=identifier))


@pytest.mark.parametrize(("asked", "shown"), [
    (form("feed", at="2026-11-04T07:50:00+10:00"), {"When", "How long"}),
    (form("feed", minutes=15, note="Sleepy"), {"Note"}),  # The length read back with a note is no correction.
])
async def test_a_timed_feed_keeps_its_taps_and_its_end(baby_api, asked, shown):  # noqa: F811
    child = await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20")
    identifier = await add(baby_api, HEADERS, kind="feeding", title="Feeding", body="", child_id=child, occurred_at=DAY, data=TIMED)
    before, tools = (await stored(baby_api, identifier))["data"], make_tools()
    await read(baby_api, tools, identifier)
    [change] = await ready(baby_api, tools, {**asked, "entry_id": identifier})
    assert set(lines(change)) == shown
    saved = (await save(baby_api, change)).json()
    assert len(saved["data"]["actions"]) == 4 and saved["data"]["end_at"] == before["end_at"]
    assert saved["data"]["duration_minutes"] == (25 if asked["at"] else 15)
    undone = (await save(baby_api, {**change, "revision": saved["revision"], "now": change["was"]})).json()
    taps = [[(tap["id"], tap["action"], datetime.fromisoformat(tap["at"])) for tap in data.pop("actions")] for data in (undone["data"], before)]
    assert taps[0] == taps[1] and undone["data"] == before


async def test_in_a_family_each_entry_can_be_saved_where_the_phone_puts_it(baby_api, family):  # noqa: F811
    mine, _ = await family_setup(baby_api)
    ours, own = {**HEADERS, **records.headers(family)}, {**HEADERS, **records.headers(mine, "owner", 1)}
    child = await add_child(baby_api, ours, name="Juniper", birth_date="2026-10-20")
    visit = await add(baby_api, ours, kind="event", title="Checkup", body="", child_id=child, occurred_at=DAY, data={**EVENT, "category": "appointment"})
    tools = make_tools(personal=mine, family_on=True)
    await read(baby_api, tools, visit)

    async def post(change, headers, **over):
        return await baby_api.client.post("/api/v1/baby/records", headers=headers, json={
            "id": change["record_id"], **{key: change[key] for key in ("kind", "title", "child_id", "occurred_at")}, **change["entry"], **over})

    diaper, question, private = await ready(baby_api, tools, form("diaper", type="wet"), form("question", title="Is it normal?", visit_id=visit),
                                            form("journal", title="A hard night", just_me=True))
    for change, headers in ((diaper, ours), (question, ours), (private, own)):
        saved = await post(change, headers)
        assert saved.status_code == 200, saved.text
        assert saved.json()["space_id"] == str(mine if change is private else family)
    assert private["just_me"] is True and "just_me" not in diaper
    # Only a journal entry of hers can name the family's baby, so the phone leaves the baby off the rest, and says so.
    [alone] = await ready(baby_api, tools, form("question", title="For me", just_me=True))
    assert (await post(alone, own, child_id=None)).json()["space_id"] == str(mine)
    assert "can't be on a visit the family shares" in await refused(baby_api, tools, form("question", title="For me", just_me=True, visit_id=visit))
    # A note the family has can't go to a baby only this parent has. One of their own can.
    wren = await add_child(baby_api, own, name="Wren", birth_date="2026-10-20")
    noted, kept = [await add(baby_api, headers, kind="journal", title="Note", body="", occurred_at=DAY, data={}) for headers in (ours, own)]
    for identifier in (noted, kept):
        await read(baby_api, tools, identifier)
    assert "shared with different people" in await refused(baby_api, tools, form("journal", child_id=wren, entry_id=noted))
    await ready(baby_api, tools, form("journal", child_id=child, entry_id=kept))
    async with baby_api.sessions() as db:
        (await db.get(BabySpaceMember, (family, "owner"))).role = "caregiver"
        await db.commit()
    for asked in (form("diaper", type="wet", child_id=child), form("event", location="Clinic", entry_id=visit), {"kind": "delete", "entry_id": visit}):
        assert (await ask_for(baby_api, tools, asked))["error"] == "not_ready"


async def test_what_only_the_app_changes(baby_api):  # noqa: F811
    child = await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20")
    running = {"method": "breast", "side": "left", "state": "running",
               "actions": [{"id": str(uuid4()), "action": "start", "at": DAY, "side": "left"}]}
    tools = make_tools(question="What happened in labor and the birth?")
    for fields, asked in (
        ({"kind": "feeding", "title": "Feeding", "data": running}, "feed"),
        ({"kind": "journal", "title": "Checked in", "data": {"birth_step": "checked_in"}}, "journal"),
        ({"kind": "source", "title": "Post", "data": {"source_text": "x"}}, "journal"),
    ):
        identifier = await add(baby_api, HEADERS, child_id=child, occurred_at=DAY, **fields)
        tools.citable[identifier] = {"id": identifier, "revision": 1}
        for change in ({"kind": "delete", "entry_id": identifier}, form(asked, note="x", entry_id=identifier)):
            assert "app" in await refused(baby_api, tools, change) or "Today" in (await ask_for(baby_api, tools, change))["problems"][0]["problem"]


async def test_the_photos_and_links_on_an_entry_are_left_alone(baby_api):  # noqa: F811
    child = await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20")
    visit = await add(baby_api, HEADERS, kind="event", title="Checkup", body="", child_id=child, occurred_at=DAY, data={**EVENT, "category": "appointment"})
    identifier = await add(baby_api, HEADERS, kind="growth", title="Growth", body="", child_id=child, occurred_at=DAY,
                           data={"weight": 3.2, "weight_unit": "kg", "event_id": visit})
    tools = make_tools()
    await read(baby_api, tools, identifier)
    [change] = await ready(baby_api, tools, form("growth", kilograms=3.3, entry_id=identifier))
    assert change["now"] == {"data": {"weight": 3.3}} and change["was"] == {"data": {"weight": 3.2}}


async def test_something_already_logged_nearby_is_pointed_out(baby_api):  # noqa: F811
    child = await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20")
    there = await add(baby_api, HEADERS, kind="feeding", title="Feeding", body="", child_id=child, occurred_at="2026-11-04T18:35:00+10:00",
                      data={"method": "bottle", "amount": 40, "unit": "ml"})
    tools, asked = make_tools(), form("feed", method="bottle", amount=40, unit="ml", at="2026-11-04T18:40:00+10:00")
    [change] = await ready(baby_api, tools, asked)
    assert change["similar"] == "Feeding already logged at 6:35 PM: Bottle, 40 mL"
    await read(baby_api, tools, there)
    _, replaced = await ready(baby_api, tools, {"kind": "delete", "entry_id": there}, asked)
    assert "similar" not in replaced


async def test_what_was_not_said_is_asked_and_a_slip_is_caught(baby_api):  # noqa: F811
    await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20")
    tools = make_tools()
    for asked, said in (
        (form("feed", amount=40, unit="ml"), "breast, bottle"),
        (form("feed", method="bottle", amount=40), "unit"),
        (form("feed", method="bottle", amount=400, unit="oz"), "bottle holds"),
        (form("feed", method="breast", minutes=20), "which side"),
        (form("feed", method="breast", side="left", minutes=30), "end after now"),
        (form("temperature", value=98.6, unit="c"), "thermometer"),
        (form("diaper", type="wet", at="2026-10-01T08:00:00+10:00"), "before Juniper was born"),
        (form("diaper", type="wet", at="soon"), "usable local"),
        (form("sleep", at="2026-11-04T19:00:00+10:00", end="2026-11-04T18:00:00+10:00"), "before it starts"),
        (form("custom", title="Growth"), "its own kind"),
        (form("event", title="Visit"), "when it is"),
        (form("event", title="Visit", at="2026-11-06T10:00:00+10:00", end="2026-11-06T09:00:00+10:00"), "end after it starts"),
        (form("checklist", title="Bag", tick=["Hat"]), "isn't an item"),
        (form("parent_log", what="blood_pressure", text="high"), "two numbers"),
    ):
        assert said in await refused(baby_api, tools, asked), asked
    assert (await ask_for(baby_api, tools, {"kind": "diaper"}))["error"] == "invalid_changes"


@pytest.mark.parametrize(("asked", "when"), [
    (form("growth", pounds=8, at="2026-11-04"), "Wed, Nov 4 at 8:00 PM"),  # Today, with no time said, is now.
    (form("diaper", type="wet", at="2026-11-04"), "Wed, Nov 4 at 8:00 PM"),
    (form("growth", pounds=8, at="2026-11-02"), "Mon, Nov 2 at 12:00 PM"),
    (form("journal", title="A good day", at="2026-11-02"), "Mon, Nov 2 at 12:00 PM"),
    (form("question", title="Is this rash normal?", at="2026-11-04"), "Wed, Nov 4 at 8:00 PM"),
    (form("shot", name="Hepatitis B", at="2026-11-04"), "Wed, Nov 4"),
])
async def test_a_day_alone_is_never_midnight(baby_api, asked, when):  # noqa: F811
    await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20")
    [change] = await ready(baby_api, make_tools(), asked)
    assert lines(change)["When"] == when
    if asked["kind"] == "shot":  # A day on the card, kept at noon.
        assert change["occurred_at"] == "2026-11-04T02:00:00Z"
    assert (await save(baby_api, change)).status_code == 200


async def test_a_day_alone_moves_a_log_and_keeps_its_clock_or_asks(baby_api):  # noqa: F811
    child, tools = await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20"), make_tools()
    diaper = await add(baby_api, HEADERS, kind="diaper", title="Diaper", body="", child_id=child, occurred_at="2026-11-04T08:15:00+10:00", data={"type": "wet"})
    await read(baby_api, tools, diaper)
    [change] = await ready(baby_api, tools, form("diaper", entry_id=diaper, at="2026-11-03"))
    assert moved(change) == {"When": ("Wed, Nov 4 at 8:15 AM", "Tue, Nov 3 at 8:15 AM")}
    for asked, said in (
        (form("diaper", type="wet", at="2026-11-03"), "what time"),
        (form("medicine", name="Tylenol", dose="1 mL", at="2026-11-04"), "what time"),  # The next dose counts from it.
        (form("sleep", at="2026-11-03T21:00:00+10:00", end="2026-11-04"), "what time"),
        (form("feed_timer", do="start", side="left", at="2026-11-04"), "what time"),
        (form("event", title="Checkup", at="2026-11-06"), "what time"),
        (form("event", title="Checkup", at="2026-11-06T09:00:00+10:00", end="2026-11-06"), "what time"),
        (form("checklist", title="Vitamin D", remind_at="2026-11-05"), "what time"),
        (form("diaper", type="wet", at="2026-11-05"), "hasn't happened yet"),
        (form("medicine", name="Tylenol", dose="1 mL", at="2026-11-05"), "hasn't happened yet"),
    ):
        assert said in await refused(baby_api, tools, asked), asked


async def test_a_sleep_moved_by_its_day_takes_its_end_along(baby_api):  # noqa: F811
    child, tools = await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20"), make_tools()
    nap = await add(baby_api, HEADERS, kind="sleep", title="Sleep", body="", child_id=child, occurred_at="2026-11-04T13:00:00+10:00",
                    data={"end_at": "2026-11-04T14:30:00+10:00"})
    await read(baby_api, tools, nap)
    [change] = await ready(baby_api, tools, form("sleep", entry_id=nap, at="2026-11-03"))
    assert moved(change) == {"When": ("Wed, Nov 4 at 1:00 PM", "Tue, Nov 3 at 1:00 PM"), "Woke": ("Wed, Nov 4 at 2:30 PM", "Tue, Nov 3 at 2:30 PM")}
    [change] = await ready(baby_api, tools, form("sleep", entry_id=nap, at="2026-11-04", note="Short"))  # The day it already has.
    assert moved(change) == {"Note": (None, "Short")}
    [change] = await ready(baby_api, tools, form("sleep", entry_id=nap, at="2026-11-04T13:30:00+10:00"))  # Only when it began.
    assert moved(change) == {"When": ("Wed, Nov 4 at 1:00 PM", "Wed, Nov 4 at 1:30 PM")}
    assert (await save(baby_api, change)).status_code == 200


async def test_a_sleep_that_ended_as_it_began_still_takes_a_note(baby_api):  # noqa: F811
    child, tools, at = await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20"), make_tools(), "2026-11-04T13:00:00+10:00"
    nap = await add(baby_api, HEADERS, kind="sleep", title="Sleep", body="", child_id=child, occurred_at=at, data={"end_at": at})
    await read(baby_api, tools, nap)
    [change] = await ready(baby_api, tools, form("sleep", entry_id=nap, at="2026-11-04", note="Brief"))
    assert moved(change) == {"Note": (None, "Brief")}


async def test_a_visit_moved_by_its_day_keeps_its_hour(baby_api):  # noqa: F811
    visit, tools = await add(baby_api, HEADERS, kind="event", title="Checkup", body="", occurred_at="2026-11-06T09:30:00+10:00",
                             data={**EVENT, "end": "2026-11-06T10:00:00+10:00"}), make_tools()
    await read(baby_api, tools, visit)
    [change] = await ready(baby_api, tools, form("event", entry_id=visit, at="2026-11-09"))
    assert moved(change) == {"When": ("Fri, Nov 6 at 9:30 AM", "Mon, Nov 9 at 9:30 AM"), "Ends": ("Fri, Nov 6 at 10:00 AM", "Mon, Nov 9 at 10:00 AM")}


async def test_a_timed_feed_moves_to_another_day_whole_or_not_at_all(baby_api):  # noqa: F811
    child, tools = await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20"), make_tools()
    early = "2026-11-04T06:00:00+10:00"
    lost, timed = [await add(baby_api, HEADERS, kind="feeding", title="Feeding", body="", child_id=child, occurred_at=at, data=data) for at, data in (
        (early, {**TIMED, "state": "unknown_end", "actions": [{**TIMED["actions"][0], "id": str(uuid4()), "at": early}]}), (DAY, TIMED))]
    for feed, said in ((timed, "it was 15"), (lost, "ask how long")):
        await read(baby_api, tools, feed)
        assert said in await refused(baby_api, tools, form("feed", entry_id=feed, at="2026-11-03"))
    [change] = await ready(baby_api, tools, form("feed", entry_id=timed, at="2026-11-03", minutes=15))
    assert lines(change)["When"] == "Tue, Nov 3 at 8:00 AM"
    saved = (await save(baby_api, change)).json()
    assert datetime.fromisoformat(saved["data"]["end_at"]) == datetime.fromisoformat("2026-11-03T08:15:00+10:00") and saved["data"]["duration_minutes"] == 15


@pytest.mark.parametrize(("zone", "now", "today"), [
    ("Pacific/Guam", datetime(2026, 11, 3, 22, 0, tzinfo=UTC), "2026-11-04"),  # 8 AM, while it's still yesterday in UTC.
    ("America/Los_Angeles", datetime(2026, 11, 5, 3, 0, tzinfo=UTC), "2026-11-04"),  # 7 PM, and already tomorrow there.
])
def test_today_is_the_parents_own(zone, now, today):
    assert happened(SimpleNamespace(kind="diaper", at=today), None, Place(ZoneInfo(zone), now, "owner")) == now


def test_a_day_alone_never_lands_in_an_hour_the_clocks_skip():
    place = Place(ZoneInfo("America/New_York"), datetime(2026, 3, 9, 12, tzinfo=UTC), "owner")
    was = {"at": datetime(2026, 3, 7, 7, 30, tzinfo=UTC)}  # 2:30 AM, which March 8 doesn't have.
    assert happened(SimpleNamespace(kind="diaper", at="2026-03-06"), was, place) == datetime(2026, 3, 6, 7, 30, tzinfo=UTC)
    with pytest.raises(Problem, match="usable local"):
        happened(SimpleNamespace(kind="diaper", at="2026-03-08"), was, place)
    assert happened(SimpleNamespace(kind="shot", at="2026-03-08"), was, place) == datetime(2026, 3, 8, 16, tzinfo=UTC)  # Noon: a day has no clock.


async def test_which_child_is_asked_when_there_are_two(baby_api):  # noqa: F811
    first = await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20")
    await add_child(baby_api, HEADERS, name="Hana", due_date="2027-02-01")
    tools = make_tools()
    result = await ask_for(baby_api, tools, form("diaper", type="wet"))
    assert result["problems"][0]["problem"] == "Ask which child" and len(result["problems"][0]["children"]) == 2
    [change] = await ready(baby_api, tools, form("diaper", type="wet", child_id=first))
    assert change["child_id"] == first and lines(change)["For"] == "Juniper"
    [mine] = await ready(baby_api, tools, form("parent_log", what="feeling", text="Tired"))
    assert mine["child_id"] is None and "For" not in lines(mine)


async def test_a_sleep_already_running_is_not_started_twice(baby_api):  # noqa: F811
    child = await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20")
    await add(baby_api, HEADERS, kind="sleep", title="Sleep", child_id=child, occurred_at=DAY, data={})
    assert "already running" in await refused(baby_api, make_tools(), form("sleep"))


async def test_a_repeating_event_is_not_moved_by_mistake(baby_api):  # noqa: F811
    identifier = await add(baby_api, HEADERS, kind="event", title="Class", body="", occurred_at=DAY,
                           data={**EVENT, "recurrence": {"frequency": "weekly", "interval": 1}})
    tools = make_tools()
    await read(baby_api, tools, identifier)
    assert "only_on" in await refused(baby_api, tools, form("event", at="2026-11-12T08:00:00+10:00", entry_id=identifier))
    assert "isn't one of" in await refused(baby_api, tools, form("event", only_on="2026-11-12T08:00:00+10:00", cancel=True, entry_id=identifier))


async def test_moved_to_another_child_it_leaves_its_links_and_says_so(baby_api):  # noqa: F811
    juniper = await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20")
    hana = await add_child(baby_api, HEADERS, name="Hana", birth_date="2026-10-20")
    bottle = {"method": "bottle", "amount": 1, "unit": "oz", "contents": "formula"}
    first = await add(baby_api, HEADERS, kind="feeding", title="Feeding", child_id=juniper, occurred_at=DAY, data=bottle)
    rest = await add(baby_api, HEADERS, kind="feeding", title="Feeding", child_id=juniper, occurred_at="2026-11-04T08:30:00+10:00", data={**bottle, "from_bottle": first})
    visit = await add(baby_api, HEADERS, kind="event", title="Checkup", child_id=juniper, occurred_at=DAY, data={**EVENT, "category": "appointment"})
    weighed = await add(baby_api, HEADERS, kind="growth", title="Growth", child_id=juniper, occurred_at=DAY, data={"weight": 3.2, "weight_unit": "kg", "event_id": visit})
    tools = make_tools()
    for identifier in (first, rest, weighed):
        await read(baby_api, tools, identifier)
    noted = await add(baby_api, HEADERS, kind="journal", title="Asked about sleep", child_id=juniper, occurred_at=DAY, data={"event_id": visit})
    await read(baby_api, tools, noted)
    [note] = await ready(baby_api, tools, form("journal", child_id=hana, entry_id=noted))
    assert moved(note) == {"For": ("Juniper", "Hana"), "Visit": ("A visit", None)}
    leftover, growth = await ready(baby_api, tools, form("feed", child_id=hana, entry_id=rest), form("growth", child_id=hana, entry_id=weighed))
    assert moved(leftover) == {"For": ("Juniper", "Hana"), "Same bottle as": ("From an earlier bottle", None)} and leftover["was"]["data"] == {"from_bottle": first}
    assert moved(growth) == {"For": ("Juniper", "Hana"), "Visit": ("A visit", None)}
    for change in (leftover, growth, note):
        saved = await save(baby_api, change)
        assert saved.status_code == 200, saved.text
    assert "linked to itself" in await refused(baby_api, make_tools_with(tools, first), form("feed", leftover_of=first, entry_id=first))


@needs_database
async def test_a_feed_logged_as_a_new_bottle_becomes_the_rest_of_an_earlier_one(baby_api):  # noqa: F811
    child = await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20")
    bottle = {"method": "bottle", "amount": 30, "unit": "ml", "contents": "formula", "made": {"amount": 60, "unit": "ml"}}
    first, wrong, last = [await add(baby_api, HEADERS, kind="feeding", title="Feeding", child_id=child, data=bottle,
                                    occurred_at=f"2026-11-04T{at}:00+10:00") for at in ("08:00", "10:30", "10:50")]
    tools = make_tools()
    for identifier in (first, wrong, last):
        await read(baby_api, tools, identifier)
    # On one card, the third is from the first too: the second won't be a bottle of its own by then.
    both = make_tools_with(tools, first, wrong, last)
    assert first in await refused(baby_api, both, form("feed", entry_id=wrong, leftover_of=first), form("feed", entry_id=last, leftover_of=wrong))
    assert "formula bottle" in await refused(baby_api, make_tools_with(tools, first, last), form("feed", entry_id=first, contents="breast_milk", clear=["made_amount"]),
                                             form("feed", entry_id=last, leftover_of=first))
    # Hours later is still the same bottle, and it stops being a new one without being told to.
    [change] = await ready(baby_api, tools, form("feed", entry_id=wrong, leftover_of=first))
    assert moved(change) == {"Made": ("60 mL", None), "Same bottle as": (None, moved(change)["Same bottle as"][1])}
    saved = await save(baby_api, change)
    assert saved.status_code == 200 and saved.json()["data"]["from_bottle"] == first and "made" not in saved.json()["data"]
    await read(baby_api, tools, wrong)
    assert first in await refused(baby_api, tools, form("feed", entry_id=last, leftover_of=wrong))
    # Said to be a new bottle after all, it lets go of the earlier one.
    [change] = await ready(baby_api, tools, form("feed", entry_id=wrong, made_amount=90, unit="ml"))
    saved = await save(baby_api, change)
    assert saved.json()["data"]["made"]["amount"] == 90 and "from_bottle" not in saved.json()["data"]


def make_tools_with(tools, *identifiers):
    fresh = make_tools()
    fresh.citable.update({identifier: tools.citable[identifier] for identifier in identifiers})
    return fresh


async def test_what_one_card_holds_has_to_fit_together(baby_api):  # noqa: F811
    child = await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20")
    asleep = await add(baby_api, HEADERS, kind="sleep", title="Sleep", child_id=child, occurred_at=DAY, data={})
    tools = make_tools()
    assert "already running" in await refused(baby_api, tools, {"kind": "delete", "entry_id": asleep}, form("sleep"))  # Unread, it says nothing of it.
    await read(baby_api, tools, asleep)
    ended, _ = await ready(baby_api, tools, form("sleep", entry_id=asleep, end="2026-11-04T09:00:00+10:00"), form("sleep"))
    assert ended["action"] == "edit"
    assert "already running" in await refused(baby_api, tools, {"kind": "delete", "entry_id": asleep}, form("sleep"), form("sleep"))
    for again in (asleep.upper(), asleep.replace("-", "")):
        assert "one form" in str(await ask_for(baby_api, tools, form("sleep", entry_id=asleep, note="x"), {"kind": "delete", "entry_id": again}))
    spit = form("spit_up", type="spit_up", size="small", after_feed=(fed := await add(
        baby_api, HEADERS, kind="feeding", title="Feeding", child_id=child, occurred_at=DAY, data={"method": "bottle"})))
    await read(baby_api, tools, fed)
    assert "this deletes" in await refused(baby_api, tools, {"kind": "delete", "entry_id": fed}, spit)


async def test_a_new_feed_never_ends_the_one_on_the_timer(baby_api):  # noqa: F811
    child = await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20")
    at = "2026-11-04T19:30:00+10:00"
    await add(baby_api, HEADERS, kind="feeding", title="Feeding", child_id=child, occurred_at=at, data={
        "method": "breast", "side": "left", "state": "running", "actions": [{"id": str(uuid4()), "action": "start", "at": at, "side": "left"}]})
    tools = make_tools()
    assert "since 7:30 PM" in await refused(baby_api, tools, form("feed", method="breast", side="right", minutes=5, at="2026-11-04T19:40:00+10:00"))
    await ready(baby_api, tools, form("feed", method="breast", side="right", minutes=5, at="2026-11-04T18:00:00+10:00"))
    bottle = await add(baby_api, HEADERS, kind="feeding", title="Feeding", child_id=child, occurred_at="2026-11-04T19:40:00+10:00", data={"method": "bottle"})
    nursed = await add(baby_api, HEADERS, kind="feeding", title="Feeding", child_id=child, occurred_at=DAY, data={"method": "breast", "side": "left"})
    for identifier, asked in ((bottle, form("feed", method="breast", side="left")), (nursed, form("feed", at="2026-11-04T19:45:00+10:00"))):
        await read(baby_api, tools, identifier)
        assert "since 7:30 PM" in await refused(baby_api, tools, {**asked, "entry_id": identifier})
    await ready(baby_api, tools, form("feed", side="right", entry_id=nursed))


async def test_a_feeds_timer_runs_from_its_cards(baby_api, monkeypatch):  # noqa: F811
    await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20")
    tools = make_tools()
    [start] = await ready(baby_api, tools, form("feed_timer", do="start", side="left", at="2026-11-04T19:40:00+10:00"))
    assert lines(start) == {"When": "Wed, Nov 4 at 7:40 PM", "For": "Juniper", "Side": "Left", "Timer": "Running"}
    assert (await save(baby_api, start)).status_code == 200
    feed = start["record_id"]
    for minutes, asked, was, shown in (
        (0, form("feed_timer", do="switch"), "Left side", "Right side from 8:00 PM"),
        (5, form("feed_timer", do="pause", at="2026-11-04T20:04:00+10:00"), "Right side", "Paused at 8:04 PM"),
        (10, form("feed_timer", do="resume", side="right"), "Paused", "Right side again from 8:10 PM"),
        (15, form("feed_timer", do="end"), "Right side", "Ended at 8:15 PM, 29 min"),
    ):
        monkeypatch.setattr(ask_changes, "now", lambda minutes=minutes: NOW + timedelta(minutes=minutes))
        tools = make_tools()
        await read(baby_api, tools, feed)
        [tap] = await ready(baby_api, tools, {**asked, "entry_id": feed})
        assert tap["action"] == "tap" and moved(tap) == {"Timer": (was, shown)}
        async with baby_api.sessions() as db:
            assert ask_changes.became(tap, await db.get(BabyRecord, UUID(feed))) == "not saved"
        for _ in range(2):  # Sent again, it's still the one tap.
            assert (await save(baby_api, tap)).status_code == 200
        async with baby_api.sessions() as db:
            assert ask_changes.became(tap, await db.get(BabyRecord, UUID(feed))) == "saved"
    done = (await stored(baby_api, feed))["data"]
    assert (done["state"], done["side"], done["duration_minutes"], len(done["actions"])) == ("finished", "both", 29, 5)
    await read(baby_api, tools, feed)
    assert "isn't running" in await refused(baby_api, tools, form("feed_timer", do="end", entry_id=feed))


async def test_a_feed_ended_at_once_says_so_in_words(baby_api, monkeypatch):  # noqa: F811
    await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20")
    tools = make_tools()
    [start] = await ready(baby_api, tools, form("feed_timer", do="start", side="left"))
    assert (await save(baby_api, start)).status_code == 200
    monkeypatch.setattr(ask_changes, "now", lambda: NOW + timedelta(seconds=13))
    await read(baby_api, tools, start["record_id"])
    [end] = await ready(baby_api, tools, form("feed_timer", do="end", entry_id=start["record_id"]))
    assert end["lines"][0]["after"] == "Ended at 8:00 PM, under 1 min"


async def test_a_feeds_timer_refuses_what_it_cant_do(baby_api):  # noqa: F811
    child = await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20")
    tools, tap = make_tools(), lambda do, **fields: form("feed_timer", do=do, **fields)
    assert "which side" in await refused(baby_api, tools, tap("start"))
    assert "hasn't happened" in await refused(baby_api, tools, tap("start", side="left", at="2026-11-04T21:00:00+10:00"))
    assert "already running" in await refused(baby_api, tools, tap("start", side="left"), tap("start", side="right"))
    nursed = await add(baby_api, HEADERS, kind="feeding", title="Feeding", child_id=child, occurred_at="2026-11-04T19:20:00+10:00", data={"method": "breast", "side": "left"})
    assert "at 7:20 PM" in await refused(baby_api, tools, tap("start", side="left", at="2026-11-04T19:10:00+10:00"))
    at = "2026-11-04T19:30:00+10:00"
    feed = await add(baby_api, HEADERS, kind="feeding", title="Feeding", child_id=child, occurred_at=at, data={
        "method": "breast", "side": "left", "state": "running", "actions": [{"id": str(uuid4()), "action": "start", "at": at, "side": "left"}]})
    assert "already running" in await refused(baby_api, tools, tap("start", side="right"))
    assert "Read latest_care" in await refused(baby_api, tools, tap("end"))
    for identifier in (feed, nursed):
        await read(baby_api, tools, identifier)
    assert "isn't running" in await refused(baby_api, tools, tap("switch", entry_id=nursed))
    assert "7:30 PM" in await refused(baby_api, tools, tap("switch", entry_id=feed, at="2026-11-04T19:29:00+10:00"))
    assert "no length" in await refused(baby_api, tools, tap("end", entry_id=feed, at=at))
    assert "already running" in await refused(baby_api, tools, tap("resume", entry_id=feed))
    assert "on the left side" in await refused(baby_api, tools, tap("switch", side="left", entry_id=feed))
    assert await refused(baby_api, tools, tap("switch", entry_id=feed), tap("end", entry_id=feed))  # One tap a card.
    async with baby_api.sessions() as db:
        row = await db.get(BabyRecord, UUID(feed))
        first = row.data["actions"][0]
        row.data = {**row.data, "actions": [first, *({"id": str(uuid4()), "action": "switch", "at": first["at"], "side": "left"} for _ in range(99))]}
        await db.commit()
    assert "as many taps" in await refused(baby_api, tools, tap("end", entry_id=feed))


async def test_a_feeds_timer_and_another_breastfeed_on_one_card(baby_api):  # noqa: F811
    await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20")
    start = form("feed_timer", do="start", side="left", at="2026-11-04T19:40:00+10:00")
    fed = lambda at: form("feed", method="breast", side="right", minutes=5, at=f"2026-11-04T{at}:00+10:00")  # noqa: E731
    for card in ((start, fed("19:40")), (fed("19:45"), start)):
        assert "Only the newest" in await refused(baby_api, make_tools(), *card)
    await ready(baby_api, make_tools(), start, fed("18:00"))


async def test_a_tap_never_lands_before_the_last_one(baby_api):  # noqa: F811
    child = await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20")
    taps = [{"id": str(uuid4()), "action": action, "at": at, **side} for action, at, side in (
        ("start", "2026-11-04T09:30:00Z", {"side": "left"}), ("switch", "2026-11-04T10:00:00.456789Z", {"side": "right"}))]
    feed = await add(baby_api, HEADERS, kind="feeding", title="Feeding", child_id=child, occurred_at=taps[0]["at"], data={
        "method": "breast", "side": "left", "state": "running", "actions": taps})
    tools = make_tools()
    await read(baby_api, tools, feed)
    for do in ("end", "pause"):
        [tap] = await ready(baby_api, tools, form("feed_timer", do=do, entry_id=feed))
        assert datetime.fromisoformat(tap["tap"]["at"]) > datetime.fromisoformat(taps[1]["at"])
    assert "already running" in await refused(baby_api, tools, form("feed_timer", do="resume", entry_id=feed))


async def test_a_feed_on_a_phone_running_ahead_is_still_the_one_running(baby_api):  # noqa: F811
    child = await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20")
    at = "2026-11-04T20:02:00+10:00"
    await add(baby_api, HEADERS, kind="feeding", title="Feeding", child_id=child, occurred_at=at, data={
        "method": "breast", "side": "left", "state": "running", "actions": [{"id": str(uuid4()), "action": "start", "at": at, "side": "left"}]})
    assert "already running" in await refused(baby_api, make_tools(), form("feed_timer", do="start", side="right"))


async def test_a_card_too_long_to_keep_is_not_made_and_the_model_gets_a_short_one(baby_api):  # noqa: F811
    await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20")
    tools, long = make_tools(), "Slept well. " * 1_500
    result = await ask_for(baby_api, tools, form("journal", title="Night", note=long))
    assert len(json.dumps(result)) < 1_500 and lines(tools.changes[0])["Note"] == long.strip()
    assert "too much for one card" in await refused(baby_api, tools, *[form("journal", title=f"Night {index}", note=long) for index in range(8)])


async def test_an_entry_from_before_todays_rules_is_left_to_the_app(baby_api):  # noqa: F811
    child = await add_child(baby_api, HEADERS, name="Juniper", birth_date="2026-10-20")
    old = await add(baby_api, HEADERS, kind="feeding", title="Feeding", child_id=child, occurred_at=DAY, data={"method": "bottle", "amount": 40, "unit": "ml"})
    async with baby_api.sessions() as db:
        row = await db.get(BabyRecord, UUID(old))
        row.data = {"method": "bottle", "amount": 40}
        await db.commit()
    tools = make_tools()
    await read(baby_api, tools, old)
    assert "older version" in await refused(baby_api, tools, form("feed", amount=60, unit="ml", entry_id=old))
    await ready(baby_api, tools, form("feed", method="bottle", amount=1, unit="oz", at=DAY))  # Pointing it out still works.
    class_ = await add(baby_api, HEADERS, kind="event", title="Baby class", child_id=child, occurred_at=DAY, data={"timezone": "Pacific/Guam"})
    async with baby_api.sessions() as db:
        row = await db.get(BabyRecord, UUID(class_))
        row.data = {**row.data, "recurrence": "weekly"}
        await db.commit()
    await read(baby_api, tools, class_)
    assert "older version" in await refused(baby_api, tools, form("event", entry_id=class_, only_on=DAY, at="2026-11-06T10:00"))


async def test_a_visit_in_another_time_zone_reads_on_the_parents_clock(baby_api):  # noqa: F811
    identifier = await add(baby_api, HEADERS, kind="event", title="Call", body="", occurred_at="2026-11-06T09:00:00+10:00",
                           data={"timezone": "America/Los_Angeles", "all_day": False})
    tools = make_tools()
    await read(baby_api, tools, identifier)
    [change] = await ready(baby_api, tools, form("event", at="2026-11-06T10:00:00+10:00", entry_id=identifier))
    assert moved(change) == {"When": ("Fri, Nov 6 at 9:00 AM", "Fri, Nov 6 at 10:00 AM")}
    [mine] = await ready(baby_api, tools, form("event", title="My checkup", at="2026-11-06", all_day=True, for_me=True, reminder_minutes=[0, 1440]))
    assert lines(mine) == {"Title": "My checkup", "When": "Fri, Nov 6", "All day": "Yes", "Type": "Appointment", "Visit for": "You",
                           "Reminder": "That morning, The day before"}


@pytest.mark.parametrize(("whole", "zone", "only_on", "asked", "said"), [
    (False, "Pacific/Guam", "2026-11-11T08:00:00+10:00", {"at": "2026-11-12", "all_day": True}, "Tue, Nov 10 at 2:00 PM: moved to Thu, Nov 12"),
    (True, "America/Los_Angeles", "2026-11-11T00:00:00-08:00", {"at": "2026-11-12T10:00:00+10:00", "all_day": False}, "Wed, Nov 11: moved to Thu, Nov 12 at 10:00 AM"),
])
async def test_one_date_made_all_day_or_timed_is_said_on_the_right_clock(baby_api, whole, zone, only_on, asked, said):  # noqa: F811
    start = "2026-11-04T00:00:00-08:00" if whole else DAY
    identifier = await add(baby_api, HEADERS, kind="event", title="Class", body="", occurred_at=start,
                           data={"timezone": zone, "all_day": whole, "recurrence": {"frequency": "weekly", "interval": 1}})
    tools = make_tools()
    if not whole:
        tools.zone = ZoneInfo("America/Los_Angeles")
    await read(baby_api, tools, identifier)
    [change] = await ready(baby_api, tools, form("event", only_on=only_on, entry_id=identifier, **asked))
    assert moved(change) == {"Single dates": (None, said)}
