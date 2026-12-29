"""#1212: Ask finds one child's shots, growth, appointments and checklists, dated, in their units and cited."""

import json
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest

from app.domains.baby import ask_records, events
from app.domains.baby.ask_care import LOGGED, NONE_LOGGED
from app.domains.baby.ask_child import needs_child
from app.domains.baby.ask_tools import (
    NOT_AVAILABLE,
    NOT_THIS_CHILD,
    TOOL_GUIDE,
    cited,
    permissions_for,
)
from app.domains.baby.events import window_for
from tests import test_baby_access as foundation
from tests import test_baby_family_records as records
from tests.test_baby_ask_care import chosen, siblings
from tests.test_baby_ask_child import a_family, ask, provider_saw, tool_outputs
from tests.test_baby_ask_tools import GUAM, add, make_tools, run
from tests.test_baby_ask_v2 import answered, stub, tool_call  # noqa: F401

baby_api, family, needs_database = foundation.baby_api, foundation.family, foundation.pytestmark
API = "/api/v1/baby"
RECORD_TOOLS = {"shots", "growth", "appointments", "lists"}
QUESTION = "What shots has she had, how much does she weigh, when is her next doctor visit and what's left on her list?"
NO_DATES = {"from_date": None, "to_date": None}


def offered(question):
    return {tool["name"] for tool in make_tools(question=question).request_fields(True)["tools"]}


@pytest.mark.parametrize(("question", "records", "logs"), [
    ("When did Ana get her MMR?", "shots", False),
    ("Which vaccines has she had?", "shots", False),
    ("How tall is she now?", "growth", False),
    ("What was her head measurement?", "growth", False),
    ("When is her next checkup?", "appointments", False),
    ("Did her lab results come back?", "appointments", False),
    ("What's left on her checklist?", "lists", False),
    ("How much did she drink today?", None, True),
    ("How long did she nap?", None, True),
    ("Her first smile?", None, False),
    ("Summarize my tea post", None, False),
])
def test_only_record_words_offer_the_child_record_reads(question, records, logs):
    # Growth comes with any other question about her baby, to compare against.
    expected = {records} if records else {"growth"} if logs and "she" in question else set()
    assert ("logs" in permissions_for(question)) is logs
    assert (RECORD_TOOLS & offered(question)) == expected
    if records:
        assert needs_child(question, [])


@pytest.mark.parametrize(("name", "arguments"), [
    ("shots", NO_DATES), ("growth", NO_DATES), ("lists", {}),
    ("appointments", {"from_date": "2026-12-01", "to_date": "2026-12-31"}),
])
async def test_record_reads_are_refused_for_another_question_and_never_read_unassigned(name, arguments):
    # Refused before anything is read: no database is touched.
    other = make_tools(question="When did she get MMR?" if name != "shots" else "How tall is she?")
    assert await other.call(None, "owner", {"name": name, "arguments": json.dumps({"child_id": None, **arguments})}) == {
        "error": NOT_AVAILABLE}
    tools = make_tools(question=QUESTION)
    assert await tools.call(None, "owner", {"name": name, "arguments": json.dumps({"child_id": "none", **arguments})}) == {
        "error": NOT_THIS_CHILD}


def test_the_guide_forbids_calling_a_shot_due_or_making_up_findings():
    for words in ("never say a shot is due, late or missing", "never guess a percentile",
                  "never say what a visit or test found", "pending means the result hasn't come back"):
        assert words in TOOL_GUIDE


class Rows:
    """A database that answers each query with the rows given, newest first as the query asks."""

    def __init__(self, *batches):
        self.batches = list(batches)

    async def scalars(self, _):
        return self.batches.pop(0)


def saved(kind, title, at, child, **data):
    return SimpleNamespace(id=uuid4(), kind=kind, title=title, occurred_at=at, child_id=child, data=data,
                           space_id=uuid4(), generation=1, revision=1, app_user_id="owner", body=None)


async def cite_all(rows):
    return [{"id": str(row.id), "title": row.title, "occurred_at": row.occurred_at.astimezone(GUAM).isoformat()}
            for row in rows]


async def test_shots_are_dated_on_the_parents_day_once_each_and_never_a_schedule():
    child = uuid4()
    late = datetime(2026, 10, 2, 14, 30, tzinfo=UTC)  # Past midnight in Guam: the 3rd there.
    rows = [saved("custom", "MMR", late, child, label="Shot"), saved("custom", " mmr ", late, child, label="Shot"),
            saved("custom", "Hep B", datetime(2026, 8, 1, 2, tzinfo=UTC), child, label="Shot"),
            saved("custom", "Hepatitis   B", datetime(2026, 8, 1, 1, tzinfo=UTC), child, label="Shot")]
    result = await ask_records.shots(make_tools(), Rows(rows), "owner", child, None, None, cite_all)
    assert [(item["name"], item["date"]) for item in result["shots"]] == [("MMR", "2026-10-03"), ("Hep B", "2026-08-01")]
    assert result["status"] == LOGGED and result["all_shown"] is True and result["time_zone"] == "Pacific/Guam"
    assert "one not saved may still have been given" in result["coverage"]
    empty = await ask_records.shots(make_tools(), Rows([]), "owner", child, None, None, cite_all)
    assert empty["status"] == NONE_LOGGED and empty["shots"] == []


async def test_a_record_ask_cannot_show_is_not_counted_as_shown():
    child = uuid4()
    rows = [saved("custom", f"Shot {n}", datetime(2026, 9, 1, tzinfo=UTC), child, label="Shot")
            for n in range(ask_records.RECORD_LIMIT + 1)]
    result = await ask_records.shots(make_tools(), Rows(rows), "owner", child, None, None, cite_all)
    assert len(result["shots"]) == ask_records.RECORD_LIMIT and result["all_shown"] is False

    async def cite_none(_):
        return []  # A labor or private recovery row is never cited.

    hidden = await ask_records.shots(make_tools(), Rows(rows[:1]), "owner", child, None, None, cite_none)
    assert hidden["status"] == NONE_LOGGED and hidden["all_shown"] is False


async def test_growth_keeps_each_measurement_in_its_own_unit_and_says_what_wasnt_measured():
    child = uuid4()
    rows = [saved("growth", "Growth", datetime(2026, 12, 1, 1, tzinfo=UTC), child, weight=14.5, weight_unit="lb",
                  length=62, length_unit="cm"),
            saved("growth", "Growth", datetime(2026, 11, 1, 1, tzinfo=UTC), child, weight=5.9, weight_unit="kg",
                  head=True, head_unit="cm")]
    result = await ask_records.growth(make_tools(), Rows(rows), "owner", child, None, None, cite_all)
    first, second = result["measurements"]
    assert (first["weight"], first["length"], first["head"]) == (
        {"value": 14.5, "unit": "lb"}, {"value": 62, "unit": "cm"}, "not_measured")
    assert first["date"] == "2026-12-01" and first["at"].endswith("+10:00")
    assert (second["weight"], second["length"], second["head"]) == ({"value": 5.9, "unit": "kg"}, "not_measured", "not_measured")
    assert "never converted" in result["coverage"] and "percentile" in result["coverage"]


async def test_checklists_count_ticked_items_and_say_when_items_were_cut():
    child = uuid4()
    many = [{"id": str(n), "label": f"Item {n}", "done": n < 3} for n in range(ask_records.ITEM_LIMIT + 5)]
    rows = [saved("routine", "Daycare bag", datetime(2026, 12, 10, tzinfo=UTC), child, routine_type="checklist",
                  items=[{"id": "a", "label": "Diapers", "done": True}, {"id": "b", "label": "Bottle", "done": False}]),
            saved("routine", "Long list", datetime(2026, 12, 1, tzinfo=UTC), child, routine_type="checklist", items=many)]
    result = await ask_records.checklists(make_tools(), Rows(rows), "owner", child, cite_all)
    bag, long = result["lists"]
    assert (bag["done"], bag["total"], bag["items"], bag["all_items_shown"]) == (
        1, 2, [{"label": "Diapers", "done": True}, {"label": "Bottle", "done": False}], True)
    assert (long["done"], long["total"], len(long["items"]), long["all_items_shown"]) == (3, 65, 60, False)
    assert "Family-wide lists are not included" in result["coverage"]


def occurrence(row, start, changes=None):
    data = {"timezone": "Pacific/Guam", "all_day": False, **row.data}
    event = events.EventData.model_validate({key: value for key, value in data.items() if key != "label"})
    return events.Occurrence(row, event, GUAM, start, start, None, False, changes or {})


async def test_appointments_are_this_childs_visits_on_their_actual_dates(monkeypatch):
    ana, bea = uuid4(), uuid4()
    soon, past = datetime(2026, 12, 20, 0, tzinfo=UTC), datetime(2026, 12, 2, 0, tzinfo=UTC)
    visit = saved("event", "Two-month checkup", past, ana, category="appointment")
    test = saved("event", "Hearing recheck", past + timedelta(hours=2), ana, completed_test=True, result_status="pending")
    plain = saved("event", "Lab", past + timedelta(hours=3), ana, completed_test=True)
    moved = saved("event", "Weekly visit", soon, ana, category="reminder")
    party = saved("event", "Birthday", soon, ana, category="celebration")
    sibling = saved("event", "Bea visit", soon, bea, category="appointment")
    family_wide = saved("event", "Family visit", soon, None, category="appointment")
    found = [occurrence(visit, past), occurrence(test, test.occurred_at), occurrence(plain, plain.occurred_at),
             occurrence(moved, soon + timedelta(days=1), {"category": "appointment"}), occurrence(party, soon),
             occurrence(sibling, soon), occurrence(family_wide, soon)]

    async def fake_occurrences(*_):
        return found, True

    monkeypatch.setattr(events, "occurrences", fake_occurrences)
    monkeypatch.setattr(ask_records, "now", lambda: datetime(2026, 12, 16, 2, tzinfo=UTC))
    window = window_for(date(2026, 12, 1), date(2026, 12, 31), GUAM)
    mine = [visit, test, plain, moved]
    result = await ask_records.appointments(make_tools(), Rows(mine), "owner", ana, window, cite_all)
    assert [(item["title"], item["status"], item["start"][:10]) for item in result["appointments"]] == [
        ("Two-month checkup", "date_passed", "2026-12-02"), ("Hearing recheck", "date_passed", "2026-12-02"),
        ("Lab", "date_passed", "2026-12-02"), ("Weekly visit", "upcoming", "2026-12-21")]
    by_title = {item["title"]: item for item in result["appointments"]}
    # Pending is not received, and a result nobody recorded is neither.
    assert by_title["Hearing recheck"]["result_status"] == "pending" and by_title["Lab"]["result_status"] == "not_recorded"
    assert "result_status" not in by_title["Two-month checkup"] and by_title["Weekly visit"]["moved"] is True
    assert result["time_zone"] == "Pacific/Guam" and result["all_shown"] is True
    assert (result["from_date"], result["to_date"]) == ("2026-12-01", "2026-12-31")
    shown = json.dumps(result, default=str)
    assert not any(str(row.id) in shown for row in (party, sibling, family_wide))

    # Changed on the other phone between the occurrence read and the citation read: not citable as shown.
    edited = [SimpleNamespace(**{**row.__dict__, "revision": 2}) if row is moved else row for row in mine]
    assert await ask_records.appointments(make_tools(), Rows(edited), "owner", ana, window, cite_all) is None


@needs_database
async def test_each_record_read_is_the_chosen_childs_and_refuses_a_sibling(baby_api, family):
    mine, shared, ana, bea = await siblings(baby_api, family)
    baby_api.settings.baby_new_kinds_enabled = True
    zone = {"timezone": "Pacific/Guam", "all_day": False}
    ids = {
        "shot": await add(baby_api, shared, kind="custom", title="MMR", child_id=ana,
                          occurred_at="2026-10-02T12:00:00+10:00", data={"label": "Shot"}),
        "growth": await add(baby_api, shared, kind="growth", title="Growth", child_id=ana,
                            occurred_at="2026-10-02T12:00:00+10:00", data={"weight": 13.2, "weight_unit": "lb"}),
        "visit": await add(baby_api, shared, kind="event", title="ANA_VISIT", child_id=ana,
                           occurred_at="2026-10-02T09:00:00+10:00", data={"category": "appointment", **zone}),
        "list": await add(baby_api, shared, kind="routine", title="ANA_LIST", child_id=ana, data={
            "routine_type": "checklist", "items": [{"id": "a", "label": "Socks", "done": True}]}),
    }
    others = [
        await add(baby_api, shared, kind="custom", title="BEA_SHOT", child_id=bea,
                  occurred_at="2026-10-02T12:00:00+10:00", data={"label": "Shot"}),
        await add(baby_api, shared, kind="custom", title="LOOSE_SHOT", occurred_at="2026-10-02T12:00:00+10:00",
                  data={"label": "Shot"}),
        await add(baby_api, shared, kind="growth", title="Growth", child_id=bea,
                  occurred_at="2026-10-02T12:00:00+10:00", data={"weight": 30, "weight_unit": "lb"}),
        await add(baby_api, shared, kind="event", title="FAMILY_VISIT", occurred_at="2026-10-02T09:00:00+10:00",
                  data={"category": "appointment", **zone}),
        await add(baby_api, shared, kind="routine", title="FAMILY_LIST", data={"routine_type": "checklist", "items": []}),
    ]
    tools = chosen(make_tools(personal=mine, family_on=True, question=QUESTION), ana, mine)
    october = {"from_date": "2026-10-01", "to_date": "2026-10-31"}
    results = {
        "shot": await run(baby_api, tools, "shots", child_id=None, **NO_DATES),
        "growth": await run(baby_api, tools, "growth", child_id=None, **NO_DATES),
        "visit": await run(baby_api, tools, "appointments", child_id=None, **october),
        "list": await run(baby_api, tools, "lists", child_id=None),
    }
    assert [item["record_id"] for item in results["shot"]["shots"]] == [ids["shot"]]
    assert results["shot"]["shots"][0]["date"] == "2026-10-02"
    assert results["growth"]["measurements"][0]["weight"] == {"value": 13.2, "unit": "lb"}
    assert [item["record_id"] for item in results["visit"]["appointments"]] == [ids["visit"]]
    assert results["visit"]["appointments"][0]["status"] == "date_passed"
    assert [(item["record_id"], item["done"], item["total"]) for item in results["list"]["lists"]] == [(ids["list"], 1, 1)]
    assert set(ids.values()) <= set(tools.citable)
    seen = json.dumps(results) + json.dumps(tools.citable)
    assert not any(other in seen for other in others) and "FAMILY_" not in seen and "BEA_" not in seen
    for name, arguments in (("shots", NO_DATES), ("growth", NO_DATES), ("lists", {}), ("appointments", october)):
        assert await run(baby_api, tools, name, child_id=bea, **arguments) == {"error": NOT_THIS_CHILD}
    # With no child chosen, a family with two children is asked which one.
    unscoped = make_tools(personal=mine, family_on=True, question=QUESTION)
    assert (await run(baby_api, unscoped, "shots", child_id=None, **NO_DATES))["error"] == "choose_child"


@needs_database
async def test_a_shot_corrected_or_deleted_after_reading_keeps_the_revision_first_read(baby_api, family):
    mine, shared, ana, _ = await siblings(baby_api, family)
    baby_api.settings.baby_new_kinds_enabled = True
    shot = await add(baby_api, shared, kind="custom", title="DTaP", child_id=ana,
                     occurred_at="2026-10-02T12:00:00+10:00", data={"label": "Shot"})
    tools = chosen(make_tools(personal=mine, family_on=True, question=QUESTION), ana, mine)
    await run(baby_api, tools, "shots", child_id=None, **NO_DATES)
    corrected = await baby_api.client.patch(f"{API}/records/{shot}", headers=shared, json={
        "revision": 1, "occurred_at": "2026-10-03T12:00:00+10:00"})
    assert corrected.status_code == 200, corrected.text
    again = await run(baby_api, tools, "shots", child_id=None, **NO_DATES)
    assert again["shots"][0]["date"] == "2026-10-03"
    # The answer may have used the 2nd, so the save-time check still compares with revision 1 and refuses.
    assert tools.tracked["records"][UUID(shot)][2] == 1
    removed = await baby_api.client.delete(f"{API}/records/{shot}?revision=2", headers=shared)
    assert removed.status_code == 204, removed.text
    gone = await run(baby_api, tools, "shots", child_id=None, **NO_DATES)
    assert gone["status"] == NONE_LOGGED and gone["shots"] == []


@needs_database
async def test_record_reads_through_ask_send_only_the_chosen_childs_records(baby_api, family, stub):  # noqa: F811
    home, c = await a_family(baby_api, family), baby_api.client
    shared = records.headers(family)
    baby_api.settings.baby_new_kinds_enabled = True
    await add(baby_api, shared, kind="growth", title="ANA_GROWTH", child_id=home.ana, data={"length": 61, "length_unit": "cm"})
    await add(baby_api, shared, kind="growth", title="BEA_SECRET", child_id=home.bea, data={"length": 90, "length_unit": "cm"})
    await add(baby_api, shared, kind="routine", title="ANA_LIST", child_id=home.ana,
              data={"routine_type": "checklist", "items": [{"id": "a", "label": "Hat", "done": False}]})
    await add(baby_api, shared, kind="routine", title="BEA_SECRET", child_id=home.bea,
              data={"routine_type": "checklist", "items": [{"id": "a", "label": "BEA_SECRET", "done": False}]})
    stub.replies = [tool_call("growth", json.dumps({"child_id": None, **NO_DATES})),
                    tool_call("lists", json.dumps({"child_id": None}), call_id="call_2"),
                    answered()]
    response = await ask(c, home.headers, "How long is she now, and what's left on her checklist?", ask_v2=True,
                         child_id=home.ana)
    assert response.status_code == 200, response.text
    seen = provider_saw(stub)
    assert "ANA_LIST" in seen and "Hat" in seen
    assert not any(word in seen for word in ("BEA_SECRET", "UNASSIGNED_SECRET", "LABOR_SECRET"))
    growth, lists = tool_outputs(stub)[-2:]
    assert growth["measurements"][0]["length"] == {"value": 61, "unit": "cm"} and growth["child_id"] == home.ana
    assert [item["title"] for item in lists["lists"]] == ["ANA_LIST"]


@needs_database
async def test_shot_and_growth_match_the_clinic_day_until_their_time_is_edited(baby_api, family):
    mine, shared, ana, _ = await siblings(baby_api, family)
    baby_api.settings.baby_new_kinds_enabled = True
    at = "2026-10-02T09:00:00-10:00"
    visit = await add(baby_api, shared, kind="event", title="Clinic", child_id=ana, occurred_at=at,
                      data={"category": "appointment", "timezone": "Pacific/Honolulu", "completed_test": True, "all_day": False})
    for edited in (False, True):
        await add(baby_api, shared, kind="custom", title="MMR", child_id=ana, occurred_at=at,
                  data={"label": "Shot", "event_id": visit, "visit_time_edited": edited})
        await add(baby_api, shared, kind="growth", title="Growth", child_id=ana, occurred_at=at,
                  data={"length": 60, "length_unit": "cm", "event_id": visit, "visit_time_edited": edited})
    tools = chosen(make_tools(personal=mine, family_on=True, question="When did she get MMR and have growth measured?"), ana, mine)
    for day, zone in (("2026-10-02", "Pacific/Honolulu"), ("2026-10-03", "Pacific/Guam")):
        result = await run(baby_api, tools, "shots", child_id=None, from_date=day, to_date=day)
        assert [(item["date"], item["time_zone"]) for item in result["shots"]] == [(day, zone)]
        assert result["all_shown"]
        growth = await run(baby_api, tools, "growth", child_id=None, from_date=day, to_date=day)
        assert [(item["date"], item["time_zone"], item["at"][:10]) for item in growth["measurements"]] == [(day, zone, day)]
    assert UUID(visit) in tools.tracked["records"]


@pytest.mark.parametrize("question", [
    "When is my postpartum visit?", "When is my 36-week appointment?", "When is my follow-up appointment?",
    "When is my ultrasound visit?", "When do I see my doctor?", "When is my next doctor’s appointment?",
    "What was my weight today?", "When is my next doctor appointment?", "When are my appointments?",
    "When was my OB visit?", "My last check-up?", "What did I weigh this morning?", "How much do I weigh now?",
    "Did my glucose test results come back today?", "What did the doctor say at my 36 week visit?",
    "Was my 20 week test normal?", "Did I get my blood test results?", "When is my next prenatal visit?",
])
def test_personal_weight_and_calendar_keep_the_existing_log_tools(question):
    assert permissions_for(question) == {"saved", "logs"}


async def test_full_calendar_cannot_prove_there_were_no_visits(monkeypatch):
    start = datetime(2026, 12, 15, 14, tzinfo=UTC)
    reminder = occurrence(saved("event", "Reminder", start, None, category="reminder"), start)

    async def crowded(*_):
        return [reminder] * (events.MAX_OCCURRENCES + 1), True

    monkeypatch.setattr(events, "occurrences", crowded)
    window = window_for(date(2026, 12, 1), date(2026, 12, 31), GUAM)
    result = await ask_records.appointments(make_tools(), Rows([]), "owner", uuid4(), window, cite_all)
    assert result["status"] == "incomplete" and not result["all_shown"]


async def test_all_day_visit_is_today_until_clinic_midnight_and_can_have_pending_results(monkeypatch):
    start, child = datetime(2026, 12, 15, 14, tzinfo=UTC), uuid4()
    row = saved("event", "Visit", start, child, category="appointment", result_status="pending", all_day=True)
    end = start + timedelta(days=1)

    async def visits(*_):
        return [occurrence(row, start)._replace(all_day=True, end=end)], True

    monkeypatch.setattr(events, "occurrences", visits)
    window = window_for(date(2026, 12, 1), date(2026, 12, 31), GUAM)
    for at, expected in ((start - timedelta(seconds=1), "upcoming"), (start + timedelta(hours=9), "today"), (end, "date_passed")):
        monkeypatch.setattr(ask_records, "now", lambda at=at: at)
        result = await ask_records.appointments(make_tools(), Rows([row]), "owner", child, window, cite_all)
        assert result["appointments"][0]["status"] == expected
        assert result["appointments"][0]["result_status"] == "pending"


async def test_excerpt_omission_markers_never_consume_another_lists_citation():
    child, tools = uuid4(), make_tools()
    rows = [saved("routine", f"List {i}", datetime(2026, 10, 1, tzinfo=UTC), child,
                  routine_type="checklist", items=[{"label": "x" * 100}] * 6) for i in range(40)]
    result = await cited(tools, None, "owner", rows)
    assert [entry["id"] for entry in result] == [str(row.id) for row in rows]
    assert all(entry["id"] in tools.citable for entry in result)


def test_parent_calendar_and_child_checklist_can_be_requested_together():
    assert permissions_for("When is my next appointment and what's on her checklist?") == {"saved", "logs", "lists"}


@pytest.mark.parametrize(("field", "value"), [("to_date", "9999-12-31"), ("from_date", "0001-01-01")])
async def test_calendar_limits_are_rejected_before_any_read(field, value):
    tools = make_tools(question="Which shots did she get?")
    call = {"name": "shots", "arguments": json.dumps({**NO_DATES, field: value, "child_id": None})}
    assert await tools.call(None, "owner", call) == {"error": "invalid_arguments"}


async def test_unknown_clinic_zone_uses_the_profile_day():
    at, child = datetime(2026, 10, 2, 15, tzinfo=UTC), uuid4()
    visit = saved("event", "Visit", at, child, completed_test=True, timezone="Unknown/Clinic")
    shot = saved("custom", "MMR", at, child, label="Shot", event_id=str(visit.id))
    shot.space_id = visit.space_id
    result = await ask_records.shots(make_tools(), Rows([shot], [visit]), "owner", child, None, None, cite_all)
    assert result["shots"][0]["date"] == "2026-10-03"
    assert result["shots"][0]["time_zone"] == "Pacific/Guam"


def test_child_and_parent_topics_are_resolved_independently():
    assert permissions_for("What was my weight and Ana's weight?") == {"saved", "logs", "growth"}
    assert permissions_for("When is my next appointment and Ana's next checkup?") == {"saved", "logs", "appointments"}
    assert permissions_for("Compare my weight and her weight") == {"saved", "logs", "growth"}
    assert permissions_for("When are my appointment and her next appointment?") == {"saved", "logs", "appointments"}
    assert permissions_for("When is my baby's next appointment?") == {"saved", "appointments"}
    assert permissions_for("What should I pack for the hospital?") == {"saved"}
    assert permissions_for("List her shots") == {"saved", "shots"}


@pytest.mark.parametrize(("question", "topic"), [
    ("When is my daughters next appointment?", "appointments"),
    ("When is my sons next checkup?", "appointments"),
    ("What did my babys checkup show?", "appointments"),
    ("When are my kids appointments?", "appointments"),
    ("my newborns weight", "growth"),
    ("my 2 month olds weight", "growth"),
    ("my 2-month-olds weight", "growth"),
    ("my twins measurements", "growth"),
    ("my grandsons 36-week visit", "appointments"),
    ("my little girls glucose test results", "appointments"),
])
def test_child_references_without_apostrophes_keep_the_child_lookup(question, topic):
    assert permissions_for(question) == {"saved", topic}


@pytest.mark.parametrize("question", [
    "When is my appointment and when does Ana see the doctor?",
    "When is my checkup and when does she see the doctor?",
    "When does she see the doctor and when is my checkup?",
])
def test_parent_visit_does_not_remove_the_childs_doctor_question(question):
    assert permissions_for(question) == {"saved", "logs", "appointments"}


@pytest.mark.parametrize("question", [
    "Did my glucose labs come back today?", "When is my follow-up with the doctor?",
    "When is my postpartum follow-up with the doctor?", "When is my OB's appointment?",
    "When is my OB/GYN visit?", "When is my clinic visit?", "Did my ultrasound results come back?",
    "Are my lab results available?", "When is my OB/GYN’s follow-up?",
])
def test_parent_labs_and_follow_ups_use_only_the_personal_log_tools(question):
    assert permissions_for(question) == {"saved", "logs"}


@pytest.mark.parametrize(("question", "topic"), [
    ("What was my weight and when does Ana see the doctor?", "appointments"),
    ("What did I weigh today, and when is Ana seeing the doctor?", "appointments"),
    ("When is my 36-week follow-up and Ana's next checkup?", "appointments"),
    ("When is my next postpartum follow-up and what's on her checklist?", "lists"),
    ("When is my OB's appointment and what's on her checklist?", "lists"),
    ("When is my follow-up with the doctor and when does she see the doctor?", "appointments"),
])
def test_personal_phrases_preserve_the_other_subjects_lookup(question, topic):
    assert permissions_for(question) == {"saved", "logs", topic}


@pytest.mark.parametrize("description", [
    "dentist appointment", "dental appointment", "therapy appointment", "eye doctor appointment",
    "six-week checkup", "six week postpartum visit", "20 week anatomy scan appointment",
    "NST appointment", "lactation visit", "physical therapy visit", "GD test", "annual checkup",
    "next appointment with the doctor", "first specialist appointment", "occupational therapy follow-up",
])
def test_parent_calendar_does_not_require_a_known_specialty(description):
    assert permissions_for(f"When is my {description}?") == {"saved", "logs"}


@pytest.mark.parametrize("question", [
    "What did the doctor tell me at my checkup?",
    "When do I see the doctor for my postpartum checkup?",
    "Did the doctor call about my glucose test results?",
])
def test_the_doctor_refers_to_the_parent_in_the_same_question(question):
    assert permissions_for(question) == {"saved", "logs"}


@pytest.mark.parametrize("question", [
    "When is Grandma's visit?", "When is our next family visit?", "When is the vet appointment?",
    "When is the car seat check appointment?", "Any appointments this week?",
])
def test_family_calendar_remains_available_without_child_care(question):
    names = offered(question)
    assert {"events", "appointments"} <= names
    assert not {"day_log", "latest_care", "care_stats"} & names


@pytest.mark.parametrize("description", ["dentist's appointment", "therapist’s appointment", "husband's doctor appointment"])
def test_possessive_provider_is_still_a_personal_visit(description):
    assert permissions_for(f"When is my {description}?") == {"saved", "logs"}


@pytest.mark.parametrize("question", ["What was Sam's weight this morning?", "How much does Sam weigh?",
                                      "What's mom's weight this week?", "What was my wife's weight today?"])
def test_parent_weight_is_reachable(question):
    assert "day_log" in offered(question)


@needs_database
async def test_general_reads_do_not_include_child_care_or_unrelated_parent_logs(baby_api, family):
    mine, shared, ana, _ = await siblings(baby_api, family)
    baby_api.settings.baby_new_kinds_enabled = True
    at = "2026-10-02T12:00:00+10:00"
    weight = await add(baby_api, shared, kind="custom", title="Weight", occurred_at=at,
                       data={"label": "My weight", "value": 61, "unit": "kg"})
    await add(baby_api, shared, kind="custom", title="OTHER_LOG", occurred_at=at, data={"label": "Blood pressure"})
    await add(baby_api, shared, kind="feeding", child_id=ana, title="FEED", occurred_at=at, data={"method": "breast"})
    for child, title, category in [(None, "FAMILY", "other"), (ana, "CHILD_VISIT", "appointment")]:
        await add(baby_api, shared, kind="event", title=title, occurred_at=at, child_id=child,
                  data={"category": category, "timezone": "Pacific/Guam", "all_day": False})
    tools = chosen(make_tools(personal=mine, family_on=True, question="What was Sam's weight?"), ana, mine)
    day = await run(baby_api, tools, "day_log", child_id="none", date="2026-10-02")
    assert day["totals"] is None
    assert [item["id"] for item in day["entries"]] == [weight]
    assert (await run(baby_api, tools, "day_log", child_id=ana, date="2026-10-02"))["error"] == NOT_AVAILABLE
    tools = chosen(make_tools(personal=mine, family_on=True, question="When is Grandma's visit?"), ana, mine)
    result = await run(baby_api, tools, "events", child_id=None, from_date="2026-10-01", to_date="2026-10-03")
    assert "FAMILY" in json.dumps(result) and "CHILD_VISIT" not in json.dumps(result)


@pytest.mark.parametrize("question", ["When is her visit?", "What was my babys weight?", "When is my son's appointment?"])
def test_explicit_child_reads_do_not_offer_general_calendar_or_weight(question):
    assert not {"events", "day_log", "latest_care", "care_stats"} & offered(question)


def test_general_tool_descriptions_match_the_limited_reads():
    tools = make_tools(question="What was Sam's weight and when is Grandma's visit?")
    descriptions = {item["name"]: item["description"] for item in tools.request_fields(True)["tools"]}
    assert "Only parent weight" in descriptions["day_log"]
    assert "General calendar events only" in descriptions["events"]
    assert "latest_care" not in descriptions


def test_named_child_does_not_trigger_a_parent_read():
    from app.domains.baby.ask_tools import general_reads

    question = "What was Ana’s weight at the last visit?"
    assert not general_reads(question, ["Ana"], permissions_for(question))
