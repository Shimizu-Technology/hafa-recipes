"""The forms Ask fills in, as a strict tool takes them, and what each one makes."""

import json
from datetime import UTC, datetime
from zoneinfo import ZoneInfo

import pytest

from app.domains.baby.ask_change_forms import (
    FORMS,
    PARENT_LABELS,
    Changes,
    Place,
    Problem,
    form_for,
    moment,
    strict_schema,
)
from app.domains.baby.schemas import DATA_MODELS

SCHEMA = strict_schema(Changes)
SHAPES = {item["properties"]["kind"]["enum"][0]: item for item in SCHEMA["properties"]["changes"]["items"]["anyOf"]}
GUAM = ZoneInfo("Pacific/Guam")
PLACE = Place(GUAM, datetime(2026, 11, 4, 10, 0, tzinfo=UTC), "owner")  # 8 PM in Guam.


def form(kind, **fields):
    """As the model sends it: every field of the kind's form, null where it said nothing."""
    blank = {name: [] if name == "clear" else None for name in SHAPES[kind]["properties"]}
    assert fields.keys() <= blank.keys(), fields.keys() - blank.keys()
    return {**blank, "kind": kind, **fields}


def filled(asked, **was):
    """The entry a form makes, new or from one that was saved."""
    [read] = Changes.model_validate({"changes": [asked]}).changes
    kind, fill = FORMS[read.kind]
    old = {"title": "Saved", "body": "", "child_id": None, "at": PLACE.now, "data": {}, **was} if was else None
    entry = {"title": "", "body": "", "child_id": None, "at": PLACE.now, "data": {}, **(json.loads(json.dumps(old, default=str)) if old else {}),
             "was": old, "new": old is None}
    entry["at"] = moment(read.at, PLACE) if read.at else PLACE.now if old is None else old["at"]
    fill(read, entry, PLACE)
    return entry


def test_the_schema_is_strict_and_every_form_is_offered():
    def check(node):
        if isinstance(node, dict):
            if "properties" in node:
                assert node["additionalProperties"] is False and node["required"] == list(node["properties"])
            assert not {"$ref", "default", "maxLength", "oneOf", "const", "discriminator"} & node.keys()
            assert "items" not in node or node["type"] == "array"  # A nullable list is two options, never one type of both.
            for value in node.values():
                check(value)
        elif isinstance(node, list):
            for value in node:
                check(value)

    check(SCHEMA)
    assert SHAPES.keys() == {*FORMS, "feed_timer", "delete"}
    assert all(next(iter(shape["properties"])) == "kind" for shape in SHAPES.values())
    assert len(json.dumps(SCHEMA)) < 16_000  # It goes with every question.


def test_each_saved_entry_has_one_form_or_none():
    assert [form_for("custom", {"label": label}) for label in ("Shot", *PARENT_LABELS.values(), "Tummy time")] == ["shot", *["parent_log"] * 4, "custom"]
    for kind in DATA_MODELS.keys() - {"custom"}:
        assert (form_for(kind, {}) is None) == (kind in {"source", "collection", "contraction", "kick_session"}), kind


def test_a_weight_and_length_are_kept_as_the_app_keeps_them():
    data = filled(form("growth", pounds=7, ounces=4, length=20, length_unit="in"))["data"]
    assert data == {"weight": 3.289, "weight_unit": "kg", "length": 50.8, "length_unit": "cm"}
    assert filled(form("growth", ounces=112))["data"]["weight"] == 3.175  # All in ounces, as a scale gives it.
    assert filled(form("growth", kilograms=2.3005, head=50.05, head_unit="cm"))["data"] == {
        "weight": 2.301, "weight_unit": "kg", "head": 50.1, "head_unit": "cm"}  # Halves go up.


def test_a_time_without_an_offset_is_a_local_one():
    assert moment("2026-11-04T18:40:00", PLACE) == moment("2026-11-04T08:40:00Z", PLACE) == datetime(2026, 11, 4, 8, 40, tzinfo=UTC)
    for text in ("6:40", "tomorrow", "0001-01-01T00:00:00+14:00", "2026-13-01T00:00:00Z"):
        with pytest.raises(Problem, match="usable local"):
            moment(text, PLACE)
    new_york, cairo = PLACE._replace(zone=ZoneInfo("America/New_York")), PLACE._replace(zone=ZoneInfo("Africa/Cairo"))
    for text, zone in (("2026-03-08T02:30:00", new_york), ("2026-04-24T00:00:00", cairo)):  # The hour the clocks skipped.
        with pytest.raises(Problem, match="usable local"):
            moment(text, zone)
    assert moment("2026-03-08T02:30:00-05:00", new_york) == datetime(2026, 3, 8, 7, 30, tzinfo=UTC)
    assert moment("2026-04-24", cairo) == datetime(2026, 4, 23, 22, 0, tzinfo=UTC)  # A day still starts where midnight was skipped.


def test_a_timers_own_minutes_are_not_changed_by_being_read_back_rounded():
    saved = {"method": "breast", "side": "left", "duration_minutes": 12.43}
    assert filled(form("feed", minutes=12, note="x"), data=saved)["data"] == saved
    assert filled(form("feed", minutes=13, note="x"), data={**saved, "duration_minutes": 12.5})["data"]["duration_minutes"] == 12.5
    for given in (15, 12.2):
        assert filled(form("feed", minutes=given), data=saved)["data"]["duration_minutes"] == given


@pytest.mark.parametrize(("asked", "said"), [
    (form("feed", method="bottle", side="left"), "Only a breastfeed"),
    (form("feed", method="breast", side="left", contents="formula"), "Only a bottle"),
    (form("feed", method="breast", side="left", amount=3, unit="oz"), "not an amount"),
    (form("feed", method="bottle", contents="breast_milk", made_amount=3, unit="oz"), "Only a formula"),
    (form("feed", method="breast", side="left", minutes=0), "1 to 1440"),
    (form("diaper", type="wet", color="green"), "Only a poo"),
    (form("growth", pounds=7, kilograms=3), "one way"),
    (form("growth", pounds=7, ounces=16), "under 16"),
    (form("growth", length=20), "in or cm"),
    (form("parent_log", what="feeling", weight=150), "Only a weight"),
    (form("parent_log", what="weight", weight=150), "lb or kg"),
    (form("custom", title="Shot"), "its own kind"),
    (form("checklist", title="Vitamin D", remind_at="2026-11-04T09:00:00"), "has passed"),
    (form("checklist", title="Vitamin D", remind_repeat="daily"), "when the reminder starts"),
    (form("checklist", title="Bag", at="2026-11-04T09:00:00"), "remind_at"),
    (form("event", title="Class", at="2026-11-06T10:00:00", cancel=True), "repeating"),
    (form("event", title="Visit", at="2026-11-06T10:00:00", doctor="  "), "use clear"),
    (form("pumping", amount=3, unit="oz", minutes=0), "1 to 1440"),
    (form("growth", pounds=7, ounces=-4), "less than nothing"),
    (form("parent_log", what="blood_pressure", text="12\u00b2/80"), "two numbers"),
    (form("sleep", end=""), "usable local"),
    (form("sleep", at="2026-11-04T19:00:00", end="2026-11-04T19:00:00"), "before it starts"),
    (form("diaper", type="dirty", texture="soft", texture_note="Stringy"), "Only texture other"),
    (form("feed", method="bottle", contents="formula", made_amount=3), "ml or oz"),
    (form("medicine", name="x" * 121), "too long"),
    (form("checklist", title="Bag", add_items=["x" * 501]), "too long"),
])
def test_a_form_that_does_not_fit_says_why(asked, said):
    with pytest.raises(Problem, match=said):
        filled(asked)


def test_long_words_that_fit_the_app_are_kept_whole():
    assert filled(form("medicine", name="x" * 120))["data"]["name"] == "x" * 120
    assert filled(form("checklist", title="Bag", add_items=["x" * 500]))["data"]["items"][0]["label"] == "x" * 500
    texture = {"type": "dirty", "texture": "other"}
    assert filled(form("diaper", clear=["texture_note"]), data={**texture, "texture_note": "Stringy"})["data"] == texture


def test_a_cdc_milestone_keeps_its_name():
    with pytest.raises(Problem, match="CDC"):
        filled(form("milestone", title="Smiles"), data={"milestone_id": "2mo-smiles"})


def test_a_whole_day_and_a_time_each_drop_an_end_that_was_the_others():
    timed = {"timezone": "Pacific/Guam", "all_day": False, "end": "2026-11-06T01:00:00Z"}
    entry = filled(form("event", all_day=True), data=timed, at=datetime(2026, 11, 6, 0, 0, tzinfo=UTC))
    assert entry["data"] == {"timezone": "Pacific/Guam", "all_day": True} and entry["at"] == datetime(2026, 11, 5, 14, 0, tzinfo=UTC)


LA = {"timezone": "America/Los_Angeles", "all_day": True}


@pytest.mark.parametrize(("end", "last_midnight"), [
    ("2026-11-23", "2026-11-24T08:00:00Z"), ("2026-11-23T12:00:00+10:00", "2026-11-24T08:00:00Z"),
    ("2026-11-24T00:00:00-08:00", "2026-11-24T08:00:00Z"),  # As a tool reads the end out: the midnight after its last day.
    ("2026-11-24t00:00:00-08:00", "2026-11-24T08:00:00Z"),
    ("2026-11-24T08:00:00Z", "2026-11-24T08:00:00Z"),  # The same midnight, as it's saved.
])
def test_a_whole_day_is_the_day_that_was_written_wherever_they_are(end, last_midnight):
    entry = filled(form("event", at="2026-11-21", end=end), data=LA, at=datetime(2026, 11, 20, 8, 0, tzinfo=UTC))
    assert entry["at"] == datetime(2026, 11, 21, 8, 0, tzinfo=UTC) and entry["data"]["end"] == last_midnight


START = datetime(2026, 11, 4, 0, 0, tzinfo=UTC)  # 10 AM in Guam, every week.
SERIES = {"timezone": "Pacific/Guam", "all_day": False, "end": "2026-11-04T01:00:00Z", "recurrence": {"frequency": "weekly", "interval": 1}}


def one(was=None, **fields):
    data = {**SERIES, "exceptions": [{"original_start": "2026-11-11T00:00:00Z", "cancelled": was == "cancelled", "overrides": was}] if was else []}
    if was == "cancelled":
        data["exceptions"][0].pop("overrides")
    found = filled(form("event", only_on=fields.pop("only_on", "2026-11-11T10:00:00+10:00"), **fields), data=data, at=START)["data"]["exceptions"]
    return found[0].get("overrides") if found else None


def test_one_date_that_was_already_moved_moves_again_whole():
    was = {"start": "2026-11-12T04:00:00Z", "end": "2026-11-12T05:00:00Z", "all_day": False}
    assert one(was, at="2026-11-12T16:00:00") == {"start": "2026-11-12T06:00:00Z", "end": "2026-11-12T07:00:00Z", "all_day": False}
    assert one(was, all_day=True) == {"start": "2026-11-11T14:00:00Z", "all_day": True}  # Its own day, not the series'.
    assert one(was, only_on="2026-11-12T14:00:00+10:00", location="Gym")["location"] == "Gym"  # Found by the time it was read at.
    assert one({"category": "other", "category_label": "Swim"}, clear=["category"]) == {"category": None, "category_label": None}
    assert one("cancelled", cancel=False) is None  # Back on.


@pytest.mark.parametrize("fields", [{"clear": ["note"], "cancel": True}, {"child_id": "none", "title": "Swim"}, {"just_me": True, "title": "Swim"},
                                    {"reminder_minutes": [30], "title": "Swim"}])
def test_one_date_never_changes_the_whole_series(fields):
    with pytest.raises(Problem, match="belongs to the whole event"):
        one(**fields)


def test_whose_visit_it_is_goes_when_it_stops_being_theirs():
    mine = {"timezone": "Pacific/Guam", "all_day": False, "category": "appointment", "for_member": "owner"}
    assert "for_member" not in filled(form("event", for_me=False), data=mine)["data"]
    assert "for_member" not in filled(form("event", category="family"), data=mine)["data"]
    assert filled(form("event", for_me=True), data={**mine, "category": None, "for_member": None})["data"] == mine
    assert filled(form("event", for_me=True), data={**mine, "category": "other", "category_label": "Class", "for_member": None})["data"] == mine


def test_an_all_day_start_read_back_in_another_offset_is_its_own_day():
    guam = {"timezone": "Pacific/Guam", "all_day": True}
    for text in ("2026-11-19T14:00:00Z", "2026-11-20T00:00:00+10:00", "2026-11-20", "2026-11-20T09:00:00"):
        assert filled(form("event", at=text), data=guam, at=PLACE.now)["at"] == datetime(2026, 11, 19, 14, 0, tzinfo=UTC), text


def test_a_list_with_the_same_words_twice_and_a_reminder_left_in_the_past():
    items = [{"id": "a", "label": "Wipes", "done": True}, {"id": "b", "label": "Wipes", "done": False}]
    assert [item["done"] for item in filled(form("checklist", tick=["wipes"]), data={"items": items})["data"]["items"]] == [True, True]
    assert [item["id"] for item in filled(form("checklist", remove_items=["Wipes"]), data={"items": items})["data"]["items"]] == ["b"]
    past = {"reminder_at": "2026-11-01T09:00:00Z", "repeat": "daily", "enabled": True, "items": items}
    with pytest.raises(Problem, match="has passed"):
        filled(form("checklist", remind_repeat="none"), data=past)


def test_what_was_made_keeps_its_unit_without_an_amount_drunk():
    was = {"method": "bottle", "contents": "formula", "amount": 2, "unit": "oz", "made": {"amount": 4, "unit": "oz"}}
    assert filled(form("feed", made_amount=5, clear=["amount"]), data=was)["data"]["made"] == {"amount": 5, "unit": "oz"}


def test_a_reminder_read_back_as_it_was_keeps_its_own_clock():
    saved = {"routine_type": "schedule", "reminder_at": "2026-11-05T09:00:00Z", "timezone": "America/Los_Angeles", "repeat": "daily", "enabled": True}
    assert filled(form("checklist", title="Drops", remind_at="2026-11-05T19:00:00+10:00"), data=saved)["data"] == saved
    moved = filled(form("checklist", remind_at="2026-11-05T20:00:00+10:00"), data=saved)["data"]
    assert moved == {**saved, "reminder_at": "2026-11-05T10:00:00Z", "timezone": "Pacific/Guam"}


def taps(*steps):
    return [{"id": str(index), "action": action, "at": f"2026-11-04T{at}:00Z", **({"side": "left"} if index == 0 else {})} for index, (action, at) in enumerate(steps)]


PAUSED = {"method": "breast", "side": "left", "state": "finished", "duration_minutes": 15, "end_at": "2026-11-04T08:20:00Z",
          "actions": taps(("start", "08:00"), ("pause", "08:10"), ("resume", "08:15"), ("finish", "08:20"))}


def test_a_timed_feeds_new_start_keeps_its_end_and_its_pause():
    at = datetime(2026, 11, 4, 8, 0, tzinfo=UTC)
    moved = filled(form("feed", at="2026-11-04T17:50:00+10:00"), data=PAUSED, at=at)
    assert moved["keeps_timer"] and moved["data"]["duration_minutes"] == 25 and moved["data"]["end_at"] == PAUSED["end_at"]
    assert filled(form("feed", at="2026-11-04T17:50:00.123456+10:00"), data=PAUSED, at=at)["keeps_timer"]
    # Its minutes given too, it's the whole feed at another time, or another length.
    for fields in ({"at": "2026-11-04T19:00:00+10:00", "minutes": 15}, {"minutes": 20}):
        whole = filled(form("feed", **fields), data=PAUSED, at=at)
        assert "keeps_timer" not in whole and whole["data"]["duration_minutes"] == fields["minutes"]
    for late in ("18:12", "18:30"):
        with pytest.raises(Problem, match="ended at 6:20 PM"):
            filled(form("feed", at=f"2026-11-04T{late}:00+10:00"), data=PAUSED, at=at)


def test_an_all_day_end_that_is_no_time_says_so():
    with pytest.raises(Problem, match="usable local ISO time"):
        filled(form("event", title="Fair", category="family", at="2026-11-24", all_day=True, end="2026-11-24 noon"))


def test_part_of_a_minute_is_a_pumping_time_and_not_a_feeds():
    assert filled(form("pumping", minutes=0.5))["data"]["duration_minutes"] == 0.5
    assert filled(form("pumping", minutes=1), data={"duration_minutes": 0.5})["data"]["duration_minutes"] == 1
    for asked in (form("pumping", minutes=0), form("feed", method="breast", side="left", minutes=0.5)):
        with pytest.raises(Problem, match="from 1 to 1440"):
            filled(asked)


def test_a_question_is_never_cut_through_a_letter():
    accented = "a" * 58 + "e\u0301" + "b" * 5
    assert filled(form("question", title=accented))["title"] == "a" * 58 + "e\u0301\u2026"
    family = "\U0001f469\u200d\U0001f467 " * 30  # Sixty as they're read.
    assert filled(form("question", title=family.strip()))["title"] == family.strip()
    joined = "\u200d".join(["\U0001f468", "\U0001f469", "\U0001f467", "\U0001f466"])  # One letter, seven code points.
    assert filled(form("question", title=joined * 50))["title"] == joined * 34 + "\u2026"


def test_a_reminder_that_has_passed_can_still_be_taken_off():
    saved = {"routine_type": "schedule", "reminder_at": "2026-11-01T09:00:00Z", "timezone": "Pacific/Guam", "repeat": "daily", "enabled": True}
    off = filled(form("checklist", clear=["remind_at"], remind_repeat="none"), data=saved)["data"]
    assert (off["reminder_at"], off["enabled"], off["repeat"]) == (None, False, "none")


def test_only_what_was_made_can_be_logged_or_changed():
    made = filled(form("feed", method="bottle", contents="formula", made_amount=4, unit="oz"))["data"]
    assert made == {"method": "bottle", "contents": "formula", "made": {"amount": 4, "unit": "oz"}}
    assert filled(form("feed", made_amount=120, unit="ml"), data=made)["data"] == {**made, "made": {"amount": 120, "unit": "ml"}}
    # The app can leave a unit beside no amount: it isn't on any line, so it stays.
    assert filled(form("feed", made_amount=120, unit="ml"), data={**made, "unit": "oz"})["data"]["unit"] == "oz"


def test_a_time_read_back_without_its_seconds_is_not_a_new_time():
    data = {"end_at": "2026-11-04T04:15:32Z"}
    for saved, given, kept in ((data["end_at"], "14:15:00", True), ("2026-11-04T04:15:32.737595Z", "14:15:32", True), (data["end_at"], "14:15:50", False)):
        ended = filled(form("sleep", end=f"2026-11-04T{given}+10:00"), data={"end_at": saved}, at=datetime(2026, 11, 4, 3, 0, tzinfo=UTC))["data"]["end_at"]
        assert (ended == saved) is kept


LONG = "Is it normal that she only sleeps for forty minutes at a time during the whole day?"
CUT = "Is it normal that she only sleeps for forty minutes at a…"


@pytest.mark.parametrize(("was", "fields", "title", "body"), [
    (None, {"title": LONG}, CUT, LONG),  # The app keeps a question's words in its body, and titles it by how they open.
    ((CUT, LONG + "\nSince Monday"), {"title": "Is she sleeping enough?"}, "Is she sleeping enough?", "Is she sleeping enough?\nSince Monday"),
    (("Vitamin D", "Does she need it?"), {"title": "Vitamins"}, "Vitamins", "Does she need it?"),  # A title of their own stays apart.
])
def test_a_questions_words_are_kept_where_the_app_keeps_them(was, fields, title, body):
    entry = filled(form("question", **fields), **({"title": was[0], "body": was[1]} if was else {}))
    assert (entry["title"], entry["body"]) == (title, body)
