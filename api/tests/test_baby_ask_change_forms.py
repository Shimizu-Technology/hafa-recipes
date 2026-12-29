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
            for value in node.values():
                check(value)
        elif isinstance(node, list):
            for value in node:
                check(value)

    check(SCHEMA)
    assert SHAPES.keys() == {*FORMS, "delete"}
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


def test_a_time_without_an_offset_is_a_local_one():
    assert moment("2026-11-04T18:40:00", PLACE) == moment("2026-11-04T08:40:00Z", PLACE) == datetime(2026, 11, 4, 8, 40, tzinfo=UTC)
    for text in ("6:40", "tomorrow", "0001-01-01T00:00:00+14:00", "2026-13-01T00:00:00Z"):
        with pytest.raises(Problem, match="usable local"):
            moment(text, PLACE)


def test_a_timers_own_minutes_are_not_changed_by_being_read_back_rounded():
    saved = {"method": "breast", "side": "left", "duration_minutes": 12.43}
    assert filled(form("feed", minutes=12, note="x"), data=saved)["data"] == saved
    assert filled(form("feed", minutes=15), data=saved)["data"]["duration_minutes"] == 15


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
    (form("event", title="Class", at="2026-11-06T10:00:00", cancel=True), "repeating"),
])
def test_a_form_that_does_not_fit_says_why(asked, said):
    with pytest.raises(Problem, match=said):
        filled(asked)


def test_a_cdc_milestone_keeps_its_name():
    with pytest.raises(Problem, match="CDC"):
        filled(form("milestone", title="Smiles"), data={"milestone_id": "2mo-smiles"})


def test_a_whole_day_and_a_time_each_drop_an_end_that_was_the_others():
    timed = {"timezone": "Pacific/Guam", "all_day": False, "end": "2026-11-06T01:00:00Z"}
    entry = filled(form("event", all_day=True), data=timed, at=datetime(2026, 11, 6, 0, 0, tzinfo=UTC))
    assert entry["data"] == {"timezone": "Pacific/Guam", "all_day": True} and entry["at"] == datetime(2026, 11, 5, 14, 0, tzinfo=UTC)
